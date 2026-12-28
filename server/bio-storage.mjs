// History writes and the corresponding app_state revision advance belong in the
// same transaction. All writers must hold the parent row lock before entering.
export const detachedHistory = process.env.FISHROOM_BIO_STORAGE === "records";

export function historyRead(sql) {
  if (!detachedHistory) return sql;
  if (!/\bFROM app_state\b/i.test(sql)) throw new Error("Missing parent state in history projection");
  return sql.replace(/\bFROM app_state\b/gi, "FROM app_state_history");
}

export async function appendHistory(client, stateId, records) {
  if (!detachedHistory || !Array.isArray(records)) throw new Error("Invalid history append");
  if (!records.length) return;
  const result = await client.query(
    `INSERT INTO app_bio_records (state_id, position, record)
     SELECT $1, COALESCE((SELECT max(position) FROM app_bio_records WHERE state_id=$1),0) + i, value
     FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS added(value,i)`,
    [stateId, JSON.stringify(records)]);
  if (result.rowCount !== records.length) throw new Error("鱼只维护记录数量不一致");
}

export async function updateHistory(client, stateId, position, record) {
  if (!detachedHistory || !Number.isSafeInteger(position) || position < 1 || !record) throw new Error("Invalid history target");
  const result = await client.query("UPDATE app_bio_records SET record=$3::jsonb WHERE state_id=$1 AND position=$2",
    [stateId, position, JSON.stringify(record)]);
  if (result.rowCount !== 1) throw new Error("鱼只维护记录已变化，请刷新");
}

export async function deleteHistory(client, stateId, position) {
  if (!detachedHistory || !Number.isSafeInteger(position) || position < 1) throw new Error("Invalid history target");
  const result = await client.query("DELETE FROM app_bio_records WHERE state_id=$1 AND position=$2", [stateId, position]);
  if (result.rowCount !== 1) throw new Error("鱼只维护记录已变化，请刷新");
}

// Called only after locking app_state in a previous statement, so a waiting
// writer gets a fresh READ COMMITTED snapshot after the previous writer commits.
export async function loadHistory(client, stateId, state) {
  if (!detachedHistory) return state;
  const { rows } = await client.query("SELECT record FROM app_bio_records WHERE state_id=$1 ORDER BY position", [stateId]);
  state.bioRecords = rows.map(row => row.record);
  return state;
}

// Rare full-history editors (visibility repair, shipment cancellation and
// legacy migrations) can remove or reorder rows. Never rely on unique IDs in
// old imports. Keep physical positions stable for equal-length edits.
export async function replaceHistory(client, stateId, before, after) {
  if (!detachedHistory || !Array.isArray(before) || !Array.isArray(after)) throw new Error("Invalid history snapshot");
  if (before === after) return;
  const changed = [];
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    if (before[i] !== after[i] && JSON.stringify(before[i]) !== JSON.stringify(after[i])) {
      changed.push({ i: i + 1, value: after[i] });
    }
  }
  if (changed.length) {
    const result = await client.query(
      `WITH positions AS (
        SELECT position, row_number() OVER (ORDER BY position) AS i FROM app_bio_records WHERE state_id=$1
      )
      UPDATE app_bio_records h SET record=c.value FROM positions p
      JOIN jsonb_to_recordset($2::jsonb) AS c(i bigint, value jsonb) ON c.i=p.i
      WHERE h.state_id=$1 AND h.position=p.position`, [stateId, JSON.stringify(changed)]);
    if (result.rowCount !== changed.length) throw new Error("维护历史更新数量不一致");
  }
  if (after.length > before.length) await appendHistory(client, stateId, after.slice(before.length));
  if (after.length < before.length) {
    const result = await client.query(
      `DELETE FROM app_bio_records WHERE state_id=$1 AND position IN
       (SELECT position FROM app_bio_records WHERE state_id=$1 ORDER BY position OFFSET $2)`, [stateId, after.length]);
    if (result.rowCount !== before.length - after.length) throw new Error("维护历史删除数量不一致");
  }
}

export async function splitHistory(client, stateId, before, next) {
  if (!detachedHistory || !Object.hasOwn(next, "bioRecords")) return next;
  const { bioRecords, ...core } = next;
  if (bioRecords === undefined && !Object.hasOwn(before, "bioRecords")) return core;
  // Stock mutations only append a new treatment record, without fetching history.
  if (!Object.hasOwn(before, "bioRecords")) await appendHistory(client, stateId, bioRecords);
  else await replaceHistory(client, stateId, before.bioRecords, bioRecords);
  return core;
}
