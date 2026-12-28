// Detached history only. The caller holds the app_state lock and keeps the
// history mutation in this transaction. A single new core revision records the
// log AND its audit; a rejected history write rolls them both back.
export async function readDailyTarget(client, stateId, logId) {
  await client.query("SELECT 1 FROM app_state WHERE id=$1 FOR UPDATE", [stateId]);
  return client.query(`SELECT sites, "tankGroups" AS tank_groups, personnel,
    COALESCE((SELECT json_agg(item ORDER BY pos)
      FROM jsonb_array_elements(logs) WITH ORDINALITY AS r(item,pos)
      WHERE btrim(COALESCE(item->>'id',''))=$2), '[]'::json) AS matching_logs
    FROM app_state CROSS JOIN LATERAL jsonb_to_record(data) AS parts(
      sites jsonb, "tankGroups" jsonb, personnel jsonb, logs jsonb)
    WHERE id=$1`, [stateId, logId]);
}

export async function saveDailyCore(client, stateId, id, log, mode, operationLog, cap) {
  if (!["create", "update", "delete"].includes(mode) || !Number.isSafeInteger(cap) || cap < 1) {
    throw new Error("养护日志保存参数无效");
  }
  const result = await client.query(`UPDATE app_state SET data = data || (
    SELECT jsonb_build_object(
      'logs', CASE WHEN $4='create' THEN COALESCE(logs,'[]'::jsonb) || jsonb_build_array($3::jsonb)
        ELSE COALESCE((SELECT json_agg(
          CASE WHEN btrim(COALESCE(item->>'id',''))=$2 THEN $3::jsonb ELSE item END ORDER BY pos)::jsonb
          FROM jsonb_array_elements(logs) WITH ORDINALITY AS r(item,pos)
          WHERE $4='update' OR btrim(COALESCE(item->>'id',''))<>$2), '[]'::jsonb) END,
      'operationLogs', jsonb_build_array($5::jsonb) ||
        CASE WHEN jsonb_array_length("operationLogs")=$6::int THEN "operationLogs" - (-1)
             WHEN jsonb_array_length("operationLogs")>$6::int THEN COALESCE((
               SELECT json_agg(item ORDER BY pos)::jsonb
               FROM jsonb_array_elements("operationLogs") WITH ORDINALITY AS r(item,pos)
               WHERE pos<$6::int), '[]'::jsonb)
             ELSE COALESCE("operationLogs",'[]'::jsonb) END)
    FROM jsonb_to_record(data) AS parts(logs jsonb, "operationLogs" jsonb)
  ), updated_at=now() WHERE id=$1`, [stateId, id, JSON.stringify(log ?? null), mode, JSON.stringify(operationLog), cap]);
  if (result.rowCount !== 1) throw new Error("养护日志数据已变化，请刷新");
}
