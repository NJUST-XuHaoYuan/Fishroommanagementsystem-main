// Only for immutable snapshots produced by the server, while holding the
// app_state row lock in the same transaction. Never accept a client patch.
const validColumn = /^[A-Za-z][A-Za-z0-9_]*$/;
const maxRowChanges = 128;

// Find the offset of the retained block. The audit trail is prepended and
// capped, stock is updated in place, and new orders are appended. A more
// complex edit falls back to sending the entire changed collection.
function arrayPatch(old, next) {
  if (!Array.isArray(old) || !Array.isArray(next) || old.length < 8) return null;
  const boundary = Math.max(0, next.length - old.length);
  let offset = 0;
  if (old[0] !== next[0]) {
    const candidate = next.indexOf(old[0]);
    if (candidate >= 1 && candidate <= Math.max(32, boundary)) offset = candidate;
  }
  const kept = Math.min(old.length, next.length - offset);
  const tail = old.length - kept;
  if (tail > 1 || kept < 1) return null;
  const changes = {};
  let count = 0;
  for (let i = 0; i < kept; i++) {
    if (old[i] === next[i + offset]) continue;
    if (++count > maxRowChanges || next[i + offset] === undefined) return null;
    changes[i] = next[i + offset];
  }
  return { head: next.slice(0, offset), tail, changes, added: next.slice(offset + kept) };
}

// Both SQL column names and row positions are derived from the locked
// server snapshot. All values (including IDs and text) stay parameterized.
export function planLockedPatch(before, after, columns) {
  const replacements = Object.create(null);
  const arrays = Object.create(null);
  const expressions = [], fields = [];
  for (const key of Object.keys(after)) {
    if (before[key] === after[key]) continue;
    if (!columns.has(key) || !validColumn.test(key) || key === "bioRecords" || after[key] === undefined) {
      throw new Error("未声明的事务写入字段");
    }
    const patch = arrayPatch(before[key], after[key]);
    if (!patch) {
      replacements[key] = after[key];
      continue;
    }
    const indices = Object.keys(patch.changes);
    if (!indices.length && !patch.tail && !patch.head.length && !patch.added.length) continue;
    // Removing the last row alone needs no diff parameter. PostgreSQL
    // rejects a gap in the bind list before the revision guard.
    if (indices.length || patch.head.length || patch.added.length) arrays[key] = patch;
    const diff = "($3::jsonb -> '" + key + "')";
    fields.push('"' + key + '" jsonb');
    let value = 'fields."' + key + '"';
    if (patch.tail) value = "(" + value + " - (-1))";
    if (indices.length <= 2) {
      for (const index of indices) {
        value = "jsonb_set(" + value + ", '{" + index + "}', " + diff + " -> 'changes' -> '" + index + "', false)";
      }
    } else {
      // Do not construct a new full array once per fish in a large order.
      value = "(SELECT jsonb_agg(COALESCE(" + diff + " -> 'changes' -> (pos - 1)::text, item) ORDER BY pos) " +
        "FROM jsonb_array_elements(" + value + ") WITH ORDINALITY AS r(item,pos))";
    }
    if (patch.head.length) value = "((" + diff + " -> 'head') || " + value + ")";
    if (patch.added.length) value = "(" + value + " || (" + diff + " -> 'added'))";
    expressions.push("'" + key + "', " + value);
  }
  const params = [JSON.stringify(replacements)];
  let sql = "$2::jsonb";
  if (fields.length) {
    if (Object.keys(arrays).length) params.push(JSON.stringify(arrays));
    sql = "(SELECT $2::jsonb || jsonb_build_object(" + expressions.join(", ") +
      ") FROM jsonb_to_record(data) AS fields(" + fields.join(", ") + "))";
  }
  return { sql, params };
}

export async function writeLockedPatch(client, stateId, before, after, columns, version) {
  if (!/^\d+$/.test(version)) throw new Error("缺少已锁定的数据版本");
  const { sql, params } = planLockedPatch(before, after, columns);
  const result = await client.query("UPDATE app_state SET data = data || " + sql +
    ", updated_at = now() WHERE id=$1 AND revision=$" + (params.length + 2) + "::bigint RETURNING revision::text AS version",
    [stateId, ...params, version]);
  if (result.rowCount !== 1) throw new Error("数据版本已变化，请刷新后重试");
  return result;
}
