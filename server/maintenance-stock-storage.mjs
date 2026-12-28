import { planLockedPatch } from "./locked-state-patch.mjs";
import { stateProjection, trimChars } from "./state-projection.mjs";

// The inventory rules only consume shipment status and the list of fish.
// No tracking numbers, package media, contact details or freight ledgers.
const shipmentSelection = `(SELECT json_agg(json_build_object('status', s->'status', 'itemStockIds', s->'itemStockIds'))
  FROM jsonb_array_elements(shipments) AS r(s)) AS shipments`;

// Loss checks only concern the requested stock. Preserve all matching
// orders in their original order, including completed, cancelled and
// removed lines, for the existing shipment, owner and notification rules.
// Unknown ID representations are passed through for legacy JS coercion.
export async function readLossTargets(client, stateId, operator, clientMutationId, itemIds) {
  const columns = ["sites","personnel","tankGroups","stock","batches","products","orders","shipments",
    "operationLogs","lossRecords"];
  const result = await client.query(`SELECT revision::text AS version, sites, personnel, "tankGroups",
    stock, batches, products, ${shipmentSelection},
    (SELECT json_agg(o ORDER BY pos) FROM jsonb_array_elements(orders) WITH ORDINALITY AS sales(o,pos)
      WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END) AS lines(line)
        WHERE btrim(line->>'stockItemId',$5)=ANY($4::text[])
          OR jsonb_typeof(line->'stockItemId') NOT IN ('string','null'))) AS orders,
    (SELECT json_agg(item ORDER BY pos) FROM jsonb_array_elements("operationLogs") WITH ORDINALITY AS records(item,pos)
      WHERE item ->> 'operator'=$2 AND item ->> 'clientMutationId'=$3) AS loss_mutation_logs,
    (SELECT json_agg(item ORDER BY pos) FROM jsonb_array_elements("lossRecords") WITH ORDINALITY AS records(item,pos)
      WHERE item ->> 'stockItemId'=ANY($4::text[])) AS loss_matching_records
    ${stateProjection(columns)}`, [stateId, operator, clientMutationId, itemIds, trimChars]);
  return result.rows[0] ?? {};
}

// Keep all occupants and every matching inventory identity. Filter again in
// JS after the read so legacy duplicates, shipped fish and site rules are
// resolved by the same code as before. Use absolute positions only for writes.
export async function readTreatmentState(client, stateId, stockItemId, writing) {
  await client.query("SELECT 1 FROM app_state WHERE id=$1 FOR " + (writing ? "UPDATE" : "SHARE"), [stateId]);
  const fields = ["sites", "personnel", "tankGroups", "products", "stock", "shipments", "orders"];
  const { rows: [row] } = await client.query(`SELECT revision::text AS version, sites, personnel, "tankGroups", products,
    (SELECT json_agg(json_build_object('item', item, 'index', pos-1) ORDER BY pos)
       FROM jsonb_array_elements(stock) WITH ORDINALITY AS r(item,pos)
       WHERE item ? 'offTankTreatment' OR btrim(item->>'id',$3)=$2 OR jsonb_typeof(item->'id') NOT IN ('string','null')) AS targets,
    ${shipmentSelection},
    (SELECT json_agg(json_build_object('status', o->'status', 'items', o->'items'))
       FROM jsonb_array_elements(orders) AS r(o)
       WHERE o->>'status'='completed' OR jsonb_typeof(o->'status') NOT IN ('string','null')) AS orders
    ${stateProjection(fields)}`, [stateId, stockItemId, trimChars]);
  const { targets, version, ...state } = row ?? {};
  const items = targets ?? [];
  state.stock = items.map(entry => entry.item);
  return { state, version, indexOf: item => items.find(entry => entry.item === item)?.index };
}

export async function treatmentReplayLog(client, stateId, id) {
  if (!id) return null;
  const result = await client.query(`SELECT item FROM app_state
    CROSS JOIN LATERAL jsonb_array_elements(data->'operationLogs') WITH ORDINALITY AS r(item,pos)
    WHERE id=$1 AND item->>'id'=$2 ORDER BY pos LIMIT 1`, [stateId, id]);
  return result.rows[0]?.item ?? null;
}

// A loss can change inventory, batch counts, notifications, the loss ledger
// and the audit trail together. Save one version of the locked core, never
// overwrite entire ledgers with the filtered subsets used for validation.
const writable = new Set(["stock", "batches", "notifications"]);

export async function saveLockedMaintenance(client, stateId, {
  kind, version, before = {}, patch = {}, additions, correction, operationLog, maxOperationLogs,
}) {
  const addLoss = kind === "loss";
  const treatment = kind === "treatment";
  if (!/^\d+$/.test(version) || !Number.isSafeInteger(maxOperationLogs) || maxOperationLogs < 1 ||
      !operationLog?.id || !["loss", "reason", "treatment"].includes(kind) ||
      (addLoss ? correction || !Array.isArray(additions) || !additions.length
        : !correction || additions !== undefined || Object.keys(patch).length > 0)) {
    throw new Error("维护写入参数无效");
  }
  const plan = planLockedPatch(before, patch, writable);
  const params = [stateId, ...plan.params];
  const bind = (value, type = "jsonb") => {
    params.push(type === "jsonb" ? JSON.stringify(value) : value);
    return "$" + params.length + "::" + type;
  };
  const log = bind([operationLog]);
  const limit = bind(maxOperationLogs, "int");
  const columns = ['"operationLogs" jsonb'];
  if (!treatment) columns.push('"lossRecords" jsonb');
  const guard = ["id=$1", "revision=" + bind(version, "bigint")];
  const changes = [];
  if (correction) {
    for (const key of treatment ? ["stock"] : ["lossRecords", "stock"]) {
      const change = correction[key];
      if (!treatment && key === "stock" && !change) continue;
      if (!Number.isSafeInteger(change?.index) || change.index < 0 || !change.record?.id) {
        throw new Error("维护更正位置无效");
      }
      if (key === "stock") columns.push("stock jsonb");
      const index = bind(change.index, "int");
      const value = bind(change.record);
      const field = 'ledger."' + key + '"';
      changes.push("'" + key + "', jsonb_set(" + field + ", ARRAY[(" + index + ")::text], " + value + ", false)");
      guard.push("(data->'" + key + "'->(" + index + ")->>'id') = (" + value + "->>'id')");
    }
  } else {
    changes.push(`'lossRecords', COALESCE(ledger."lossRecords",'[]'::jsonb) || ${bind(additions)}`);
  }
  // The usual cap is exactly 10,000 entries. Removing just its oldest
  // element avoids expanding and re-aggregating all entries on each save.
  const audit = `${log} || CASE
    WHEN ledger."operationLogs" IS NULL THEN '[]'::jsonb
    WHEN jsonb_array_length(ledger."operationLogs") < ${limit} THEN ledger."operationLogs"
    WHEN jsonb_array_length(ledger."operationLogs") = ${limit} THEN ledger."operationLogs" - (-1)
    ELSE COALESCE((SELECT jsonb_agg(item ORDER BY pos)
      FROM jsonb_array_elements(ledger."operationLogs") WITH ORDINALITY AS logs(item,pos)
      WHERE pos < ${limit}), '[]'::jsonb) END`;
  // Merge the two small patches before touching the large parent JSONB.
  const result = await client.query(`UPDATE app_state SET data = data || (${plan.sql} ||
    (SELECT jsonb_build_object('operationLogs', ${audit}, ${changes.join(", ")})
     FROM jsonb_to_record(data) AS ledger(${columns.join(", ")}))), updated_at = now()
    WHERE ${guard.join(" AND ")}`, params);
  if (result.rowCount !== 1) throw Object.assign(new Error("维护记录已变化，请刷新后重试"),
    { statusCode: 409, code: treatment ? "OFF_TANK_STALE" : correction ? "LOSS_REASON_STALE" : "MAINTENANCE_STALE" });
}
