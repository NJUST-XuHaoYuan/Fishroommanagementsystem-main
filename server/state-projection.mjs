import { detachedHistory, historyRead, splitHistory } from "./bio-storage.mjs";
import { writeLockedPatch } from "./locked-state-patch.mjs";

// app_state is one large TOASTed JSONB value. Repeating data -> 'key'
// decompresses the whole row once per key. Extract sibling fields together.
export function stateProjection(keys) {
  if (!keys.length || keys.some(key => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key))) {
    throw new Error("Invalid state projection");
  }
  const columns = keys.map(key => `"${key}" jsonb`).join(", ");
  const sql = `FROM app_state CROSS JOIN LATERAL jsonb_to_record(data) AS fields(${columns}) WHERE id = $1`;
  return keys.includes("bioRecords") ? historyRead(sql) : sql;
}

// Only application connections opt in. Existing rows keep their format until
// normally updated. Older servers or builds without LZ4 keep their default.
export async function configureStateConnection(client) {
  await client.query(`SELECT set_config(name, 'lz4', false) FROM pg_settings
    WHERE name = 'default_toast_compression' AND setting = 'pglz' AND 'lz4' = ANY(enumvals)`);
}

// A sidebar poll needs the current role, recipient and order sites, never the
// invoice, payment attachments or the customer's history. Keep recipient order
// so ties are resolved by the same notification sorter as on the full page.
export async function readInboxCounts(client, stateId, username) {
  const { rows } = await client.query(
    `SELECT personnel, sites,
       COALESCE((SELECT jsonb_agg(n ORDER BY pos) FROM jsonb_array_elements(notifications)
         WITH ORDINALITY AS notice(n,pos) WHERE btrim(n->>'recipientUsername',$3)=$2),'[]'::jsonb) AS notifications,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',o->'id','siteId',o->'siteId'))
         FROM jsonb_array_elements(orders) AS items(o)),'[]'::jsonb) AS orders
     ${stateProjection(["personnel","sites","orders","notifications"])}`,
    [stateId, String(username ?? "").trim(), trimChars]);
  return rows[0] ?? {};
}

// One consistent snapshot for the personal home. Narrow the working set in
// PostgreSQL, then re-check identity, legacy name ambiguity and site visibility
// against the personnel and sites from this same snapshot before returning rows.
export async function readPersonalOrderTasks(client, stateId, personnelId) {
  const { rows } = await client.query(
    `WITH snapshot AS MATERIALIZED (
       SELECT fields.* ${stateProjection(["personnel", "sites", "orders", "shipments", "customers"])}
     ), actor_names AS (
       SELECT btrim(label, $3) AS name
       FROM snapshot, jsonb_array_elements(personnel) AS people(p),
            LATERAL (VALUES (p->>'username'), (p->>'name')) AS names(label)
       WHERE btrim(p->>'id', $3) = $2 AND btrim(label, $3) <> ''
     ), candidates AS MATERIALIZED (
       SELECT o FROM snapshot, jsonb_array_elements(orders) AS items(o)
       WHERE COALESCE(o->>'status', '') NOT IN ('cancelled', 'completed')
         AND (btrim(o->>'contactPersonnelId', $3) = $2 OR (
           btrim(COALESCE(o->>'contactPersonnelId', ''), $3) = ''
           AND btrim(o->>'contactPerson', $3) IN (SELECT name FROM actor_names)))
     )
     SELECT personnel, sites,
       COALESCE((SELECT jsonb_agg(o) FROM candidates), '[]'::jsonb) AS orders,
       COALESCE((SELECT jsonb_agg(s - 'pickingSlip' - 'packingProof' - 'packingVideos' - 'damageProof')
         FROM jsonb_array_elements(shipments) AS dispatch(s)
         WHERE s->>'orderId' IN (SELECT o->>'id' FROM candidates)), '[]'::jsonb) AS shipments,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c->'id', 'name', c->'name'))
         FROM jsonb_array_elements(customers) AS account(c)
         WHERE c->>'id' IN (SELECT o->>'customerId' FROM candidates)), '[]'::jsonb) AS customers
     FROM snapshot`,
    [stateId, String(personnelId ?? "").trim(), trimChars]);
  return rows[0] ?? {};
}

// Changing credentials or permissions and recording an audit entry do not
// require loading inventory, customer data, other attachments or orders.
export async function lockPersonnelEdit(client, stateId, { audit = true } = {}) {
  const columns = audit ? ["personnel", "operationLogs"] : ["personnel"];
  if (!detachedHistory) {
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    return {
      state: rows[0]?.data ?? {},
      save: next => client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
        [stateId, JSON.stringify(next)]),
    };
  }
  const { rows: [parent] } = await client.query(
    "SELECT revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
  const state = parent ? (await client.query(`SELECT fields.* ${stateProjection(columns)}`, [stateId])).rows[0] : {};
  return { state, save: next => writeLockedPatch(client, stateId, state, next, new Set(columns), parent?.version) };
}

// Read-only order panels. Never use this projection as a replacement state.
export async function readOrderPanel(client, stateId, { forShare = false, orderId } = {}) {
  if (detachedHistory && orderId && !forShare) return readEvidenceTarget(client, stateId, orderId, true);
  const fields = ["personnel", "sites", "systemSettings", "orders", "shipments", "customers", "paymentEvidenceAttachments"];
  const { rows } = await client.query(
    `SELECT fields.* ${stateProjection(fields)}${forShare ? " FOR SHARE OF app_state" : ""}`, [stateId]
  );
  return rows[0] ?? {};
}

const sharedOrderKeys = ["personnel", "sites", "systemSettings", "orders", "shipments", "customers",
  "operationLogs", "notifications", "commissionLedgerV1"];
const orderKeys = [...sharedOrderKeys, "tankGroups", "stock", "products", "stockStatusHistory"];
const proofKeys = [...sharedOrderKeys, "paymentEvidenceAttachments", "paymentEvidenceAudits"];
const fulfillmentKeys = [...sharedOrderKeys, "tankGroups", "stock", "products"];
const packingKeys = ["personnel", "sites", "systemSettings", "orders", "shipments", "operationLogs"];
const editable = {
  fulfillment: new Set(["orders", "shipments", "stock", "notifications", "operationLogs", "commissionLedgerV1"]),
  packing: new Set(["shipments", "operationLogs"]),
  order: new Set(["orders", "stock", "stockStatusHistory", "notifications", "operationLogs", "commissionLedgerV1"]),
  proof: new Set(["orders", "notifications", "operationLogs", "commissionLedgerV1", "paymentEvidenceAttachments", "paymentEvidenceAudits"]),
  evidence: new Set(["paymentEvidenceAttachments"]),
};
const lockedOrders = new WeakMap();

// Match resolveExactlyOne's String.trim, preserving ALL duplicate candidates.
// An evidence draft cannot change an order. Submission and review still need
// every order for duplicate receipts, allocation, ownership and commission.
export const trimChars = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

// Preview only. Use one repeatable-read snapshot for ownership, stock and
// detached history. Never persist this partial state or use it for a POST.
export async function readCancellationPanel(client, stateId) {
  if (!detachedHistory) {
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
    return rows[0]?.data ?? {};
  }
  const fields = ["personnel", "sites", "systemSettings", "orders", "shipments", "stock",
    "products", "batches", "tankGroups", "inventoryProjection", "lossRecords", "stockStatusHistory",
    "approvalRequests", "inventoryAdjustmentDrafts", "publicCatalogPolicy"];
  const { rows } = await client.query(`SELECT fields.* ${stateProjection(fields)}`, [stateId]);
  return rows[0] ?? {};
}

// Return a superset of the final review dependencies, including transfer
// history that can disqualify an otherwise eligible stocktake candidate.
export async function readCancellationHistory(client, stateId, state, shipment) {
  if (!detachedHistory) return state.bioRecords;
  const text = value => String(value ?? "").trim();
  const group = fish => JSON.stringify([text(fish.productId), text(fish.batchId)]);
  const ids = new Set((Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds : []).map(text));
  const stock = Array.isArray(state.stock) ? state.stock : [];
  const groups = new Set(stock.filter(fish => ids.has(text(fish.id))).map(group));
  for (const fish of stock) if (groups.has(group(fish))) ids.add(text(fish.id));
  const { rows } = await client.query(
    `SELECT h.record FROM app_bio_records h
     JOIN unnest($2::text[]) AS fish(id) ON btrim(h.record->>'stockItemId', $3) = fish.id
     WHERE h.state_id = $1 ORDER BY h.position`, [stateId, [...ids], trimChars]);
  return rows.map(row => row.record);
}

// Picking slips include maintenance evidence only for their own fish. Both
// the saved snapshot and legacy itemStockIds count. Read hidden records too:
// PDF grouping must distinguish incomplete or restricted histories. The
// existing renderer still applies its site and operator visibility rules.
export async function readShippingPanel(pool, stateId, shipmentId, pdf, pendingOrderId = null) {
  if (!detachedHistory) {
    const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
    return rows[0]?.data ?? {};
  }
  const fields = ["personnel", "sites", "systemSettings", "orders", "shipments", "customers", "stock", "products", "tankGroups"];
  if (pdf) fields.push("logs");
  // Read the order and all its pending fish in the same database snapshot.
  // Never let the printed list (or a list of IDs from the client) drive a
  // series of independent per-shipment reads.
  const match = pendingOrderId == null
    ? "btrim(shipment->>'id',$3)=$2"
    : "btrim(shipment->>'orderId',$3)=$2 AND shipment->>'status'='outbound'";
  const { rows } = await pool.query(`SELECT fields.* ${pdf ? `,
    COALESCE((SELECT json_agg(record ORDER BY position) FROM app_bio_records
      WHERE state_id=$1 AND btrim(record->>'stockItemId',$3) = ANY(ARRAY(
        SELECT btrim(id,$3) FROM jsonb_array_elements(fields.shipments) AS s(shipment)
        CROSS JOIN LATERAL (
          SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(shipment->'itemStockIds')='array'
            THEN shipment->'itemStockIds' ELSE '[]'::jsonb END) AS id
          UNION ALL
          SELECT item->>'stockItemId' AS id FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(shipment#>'{pickingSlip,items}')='array' THEN shipment#>'{pickingSlip,items}' ELSE '[]'::jsonb END
          ) AS i(item)
        ) AS ids WHERE ${match}
      )::text[])), '[]'::json) AS "bioRecords"` : ""}
    ${stateProjection(fields)}`, pdf ? [stateId, String(pendingOrderId ?? shipmentId ?? "").trim(), trimChars] : [stateId]);
  return rows[0] ?? {};
}
async function readEvidenceTarget(client, stateId, orderId, detail = false) {
  const fields = ["personnel", "sites", "orders", "paymentEvidenceAttachments"];
  if (detail) fields.push("systemSettings", "shipments");
  const { rows } = await client.query(
    `SELECT personnel, sites, "paymentEvidenceAttachments", ${detail ? '"systemSettings", shipments,' : ""}
       COALESCE((SELECT jsonb_agg(item) FROM jsonb_array_elements(orders) AS o(item)
          WHERE btrim(item->>'id',$3)=$2), '[]'::jsonb) AS orders
     ${stateProjection(fields)}`, [stateId, String(orderId).trim(), trimChars]);
  return rows[0] ?? {};
}

// A separate lock statement ensures a waiter re-reads the winning transaction's
// snapshot before authorization, uniqueness checks or positional writes.
async function lockProjectedOrder(client, stateId, mode, orderId) {
  const result = await client.query("SELECT revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
  const row = result.rows[0];
  if (!row || !Object.hasOwn(editable, mode)) throw new Error("订单事务状态不可用");
  if (mode === "evidence" && orderId) row.data = await readEvidenceTarget(client, stateId, orderId);
  else if (mode === "evidence") row.data = await readOrderPanel(client, stateId);
  else {
    const fields = { order: orderKeys, proof: proofKeys, fulfillment: fulfillmentKeys, packing: packingKeys }[mode];
    const snapshot = await client.query(`SELECT fields.* ${stateProjection(fields)}`, [stateId]);
    row.data = snapshot.rows[0];
  }
  lockedOrders.set(row.data, { client, stateId, version: row.version, columns: editable[mode] });
  return result;
}

// Cancellation can rewrite history and must still use its full-state path.
export function lockOrderEdit(client, stateId, mode = "order", orderId) {
  if (detachedHistory) return lockProjectedOrder(client, stateId, mode, orderId);
  if (mode === "fulfillment") return client.query(
    "SELECT data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
  return client.query(
    "SELECT data - 'bioRecords' AS data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE",
    [stateId]
  );
}

export async function saveFulfillmentEdit(client, stateId, next, raw) {
  // Do not drop treatment/transfer records on outbound. Appending them
  // and changing the shipment share the same transaction and parent lock.
  if (detachedHistory) {
    const core = await splitHistory(client, stateId, raw, next);
    return saveOrderEdit(client, stateId, core, raw);
  }
  return client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version",
    [stateId, JSON.stringify(next)]);
}

export function saveOrderEdit(client, stateId, state, before) {
  if (Object.hasOwn(state, "bioRecords")) throw new Error("订单编辑不能覆盖鱼只维护记录");
  if (detachedHistory) {
    const lock = lockedOrders.get(before);
    if (!lock || lock.client !== client || lock.stateId !== stateId) throw new Error("缺少订单事务锁");
    lockedOrders.delete(before);
    return writeLockedPatch(client, stateId, before, state, lock.columns, lock.version);
  }
  return client.query(
    "UPDATE app_state SET data = data || $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version",
    [stateId, JSON.stringify(state)]
  );
}
