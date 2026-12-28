import { historyRead } from "./bio-storage.mjs";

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

// Read-only order panels. Never use this projection as a replacement state.
export async function readOrderPanel(client, stateId, { forShare = false } = {}) {
  const fields = ["personnel", "sites", "systemSettings", "orders", "shipments", "customers", "paymentEvidenceAttachments"];
  const { rows } = await client.query(
    `SELECT fields.* ${stateProjection(fields)}${forShare ? " FOR SHARE OF app_state" : ""}`, [stateId]
  );
  return rows[0] ?? {};
}

// Only for order and payment edits which never read or modify fish records.
// Outbound and cancellation need the history, so they still use the full row.
export function lockOrderEdit(client, stateId) {
  return client.query(
    "SELECT data - 'bioRecords' AS data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE",
    [stateId]
  );
}

export function saveOrderEdit(client, stateId, state) {
  if (Object.hasOwn(state, "bioRecords")) throw new Error("订单编辑不能覆盖鱼只维护记录");
  return client.query(
    "UPDATE app_state SET data = data || $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version",
    [stateId, JSON.stringify(state)]
  );
}
