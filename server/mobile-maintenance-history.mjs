import { stockFeeding } from "./stock-condition.mjs";
import { detachedHistory } from "./bio-storage.mjs";
const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };

export function mobileMaintenanceHistoryQuery(url) {
  const siteId = text(url.searchParams.get("siteId"));
  const stockItemId = text(url.searchParams.get("stockItemId"));
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const subTankId = text(url.searchParams.get("subTankId"));
  const tankGroupId = text(url.searchParams.get("tankGroupId"));
  const kind = text(url.searchParams.get("kind"));
  const reasonStatus = text(url.searchParams.get("reasonStatus"));
  const limit = Number(url.searchParams.get("limit") ?? 30);
  if (!siteId || siteId.length > 160 || subTankId.length > 160 || tankGroupId.length > 160 || stockItemId.length > 160) fail("请选择有效场地、缸组或子缸");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) fail("记录分页参数无效");
  if (stockItemId && (subTankId || tankGroupId || kind)) fail("单鱼历史不能同时按缸位或报损筛选");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail("记录条数须在1至100之间");
  if (!["", "loss"].includes(kind) || !["", "missing"].includes(reasonStatus) || reasonStatus && kind !== "loss") fail("请选择有效的记录筛选条件");
  return { siteId, tankGroupId, subTankId, stockItemId, offset, limit, kind, reasonStatus };
}

/** Authorized-site history from every operator; one stable, bounded page across all record types. */
export function createMobileMaintenanceHistoryHandler({ pool, stateId, sendJson, refreshAuth, requireSite, hasPermission, sanitizeBioRecords = (_req, _state, records) => records }) {
  return async (req, res, url) => {
    if (url.pathname !== "/api/mobile-maintenance/history") return false;
    res.setHeader("Cache-Control", "no-store, private");
    let client;
    try {
      if (req.method !== "GET") fail("不支持的请求方式", 405);
      const { siteId, tankGroupId, subTankId, stockItemId, offset, limit, kind, reasonStatus } = mobileMaintenanceHistoryQuery(url);
      client = await pool.connect();
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const row = (await client.query(`SELECT data -> 'sites' AS sites, data -> 'tankGroups' AS tank_groups,
        data -> 'personnel' AS personnel,
        (SELECT count(*)::int FROM jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS fish(item) WHERE item ->> 'id' = $2) AS stock_item_count,
        (SELECT item FROM jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS fish(item) WHERE item ->> 'id' = $2 LIMIT 1) AS stock_item
        FROM app_state WHERE id = $1`, [stateId, stockItemId])).rows[0] ?? {};
      const state = { sites: list(row.sites), tankGroups: list(row.tank_groups), personnel: list(row.personnel) };
      refreshAuth(req, state);
      requireSite(req, state, siteId);
      if (!["create", "update", "delete"].some(action => hasPermission(req.auth?.account, "daily", action)) &&
          !(kind === "loss" && ["create", "update", "delete"].some(action => hasPermission(req.auth?.account, "lossRecords", action)))) fail("当前账号没有维护管理权限", 403);
      const username = text(req.auth?.user?.username);
      if (!username) fail("请重新登录", 401);
      if (stockItemId) {
        const item = row.stock_item;
        const currentGroup = state.tankGroups.find(group => list(group.subTanks).some(tank => text(tank.id) === text(item?.subTankId)));
        const currentSite = text(currentGroup?.siteId || item?.siteId || "nanjing");
        if (Number(row.stock_item_count) !== 1 || !item || currentSite !== siteId) fail("鱼只不存在或无权查看", 404);
      }
      let selectedGroupId = tankGroupId;
      if (tankGroupId) {
        const matches = state.tankGroups.filter(group => text(group.id) === tankGroupId);
        if (matches.length !== 1 || text(matches[0].siteId || "nanjing") !== siteId) fail("所选缸组不存在或不属于当前场地", 404);
      }
      if (subTankId) {
        const matches = state.tankGroups.flatMap(group => list(group.subTanks).filter(tank => text(tank.id) === subTankId).map(() => group));
        if (matches.length !== 1 || text(matches[0].siteId || "nanjing") !== siteId) fail("所选子缸不存在或不属于当前场地", 404);
        if (tankGroupId && text(matches[0].id) !== tankGroupId) fail("所选子缸不属于当前缸组", 404);
        selectedGroupId = text(matches[0].id);
      }
      const page = (await client.query(`WITH source AS MATERIALIZED (SELECT data FROM app_state WHERE id = $1),
        legacy_room_ids AS MATERIALIZED (
          SELECT DISTINCT grp ->> 'legacyRoomId' AS id FROM source,
            LATERAL jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS current_groups(grp)
          WHERE COALESCE(grp ->> 'legacyRoomId', '') <> ''
        ),
        mobile_history_records AS (
          SELECT 'tank' AS kind, entry FROM source,
            LATERAL jsonb_array_elements(COALESCE(data -> 'logs', '[]'::jsonb)) AS log_rows(entry)
          WHERE $7::text = '' AND $2::text = ''
            AND (COALESCE(entry ->> 'tankGroupId', '') NOT IN (SELECT id FROM legacy_room_ids)
              OR jsonb_typeof(entry -> 'inheritedTankGroupIds') = 'array')
            AND COALESCE(NULLIF(entry ->> 'siteId', ''), (
              SELECT grp ->> 'siteId' FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(grp)
              WHERE grp ->> 'id' = entry ->> 'tankGroupId' OR
                (grp ->> 'legacyRoomId' = entry ->> 'tankGroupId' AND entry -> 'inheritedTankGroupIds' ? (grp ->> 'id')) LIMIT 1), 'nanjing') = $3
            AND ($6 = '' OR COALESCE(NULLIF(entry ->> 'tankGroupId', ''), (
              SELECT grp ->> 'id' FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(grp)
              WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(grp -> 'subTanks', '[]'::jsonb)) AS tanks(tank)
                WHERE tank ->> 'id' = entry ->> 'subTankId') LIMIT 1)) = $6
              OR (jsonb_typeof(entry -> 'inheritedTankGroupIds') = 'array' AND entry -> 'inheritedTankGroupIds' ? $6))
          UNION ALL
          SELECT 'fish' AS kind, entry FROM source,
            ${detachedHistory
              ? "(SELECT record AS entry FROM app_bio_records WHERE state_id=$1) AS bio_rows"
              : "LATERAL jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS bio_rows(entry)"}
          WHERE $7::text = '' AND ($2::text = '' OR entry ->> 'stockItemId' = $2)
            AND ($2::text <> '' OR COALESCE(entry ->> 'sourceType', 'manual') IN ('manual', ''))
            AND (($4 = '' AND $6 = '') OR COALESCE(entry ->> 'bucketNo', '') = '')
            AND ($2::text <> '' OR COALESCE(NULLIF(entry ->> 'siteId', ''), (
              SELECT item ->> 'siteId' FROM jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS fish(item)
              WHERE item ->> 'id' = entry ->> 'stockItemId' LIMIT 1), 'nanjing') = $3)
            AND ($4 = '' OR COALESCE(NULLIF(entry ->> 'subTankId', ''), (
              SELECT item ->> 'subTankId' FROM jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS fish(item)
              WHERE item ->> 'id' = entry ->> 'stockItemId' LIMIT 1)) = $4)
            AND ($6 = '' OR COALESCE(NULLIF(entry ->> 'tankGroupId', ''), (
              SELECT grp ->> 'id' FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(grp)
              WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(grp -> 'subTanks', '[]'::jsonb)) AS tanks(tank)
                WHERE tank ->> 'id' = COALESCE(NULLIF(entry ->> 'subTankId', ''), (
                  SELECT item ->> 'subTankId' FROM jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS fish(item)
                  WHERE item ->> 'id' = entry ->> 'stockItemId' LIMIT 1))) LIMIT 1)) = $6)
          UNION ALL
          SELECT 'water' AS kind, entry FROM source,
            LATERAL jsonb_array_elements(COALESCE(data -> 'waterQualityRecords', '[]'::jsonb)) AS water_rows(entry)
          WHERE $7::text = '' AND $2::text = ''
            AND (COALESCE(entry ->> 'tankGroupId', '') NOT IN (SELECT id FROM legacy_room_ids)
              OR jsonb_typeof(entry -> 'inheritedTankGroupIds') = 'array')
            AND COALESCE(NULLIF(entry ->> 'siteId', ''), (
              SELECT grp ->> 'siteId' FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(grp)
              WHERE grp ->> 'id' = entry ->> 'tankGroupId' OR
                (grp ->> 'legacyRoomId' = entry ->> 'tankGroupId' AND entry -> 'inheritedTankGroupIds' ? (grp ->> 'id')) LIMIT 1), 'nanjing') = $3
            AND ($6 = '' OR entry ->> 'tankGroupId' = $6
              OR (jsonb_typeof(entry -> 'inheritedTankGroupIds') = 'array' AND entry -> 'inheritedTankGroupIds' ? $6))
          UNION ALL
          SELECT 'loss' AS kind, entry FROM source,
            LATERAL jsonb_array_elements(COALESCE(data -> 'lossRecords', '[]'::jsonb)) AS loss_rows(entry)
          WHERE $7::text = 'loss'
            AND COALESCE(NULLIF(entry ->> 'siteId', ''), (
              SELECT grp ->> 'siteId' FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(grp)
              WHERE grp ->> 'id' = entry ->> 'tankGroupId' LIMIT 1), 'nanjing') = $3
            AND ($4 = '' OR entry ->> 'subTankId' = $4)
            AND ($6 = '' OR entry ->> 'tankGroupId' = $6)
            AND ($8::text = '' OR btrim(COALESCE(entry ->> 'reason', '')) = '')
          UNION ALL
          SELECT 'status' AS kind, entry FROM source,
            LATERAL jsonb_array_elements(COALESCE(data -> 'stockStatusHistory', '[]'::jsonb)) AS status_rows(entry)
          WHERE $2::text <> '' AND entry ->> 'stockItemId' = $2
            AND COALESCE(entry ->> 'eventType', '') = ''
        ), dated AS (
          SELECT kind, entry, CASE WHEN kind = 'water' THEN entry ->> 'measuredAt'
            WHEN kind = 'status' THEN entry ->> 'changedAt'
            WHEN kind = 'loss' THEN COALESCE(entry ->> 'createdAt', entry ->> 'date')
            ELSE entry ->> 'date' END AS raw_time FROM mobile_history_records
        ), normalized AS (
          SELECT kind, entry,
            CASE WHEN raw_time ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])([T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,6})?)?(Z|[+-](0[0-9]|1[0-4]):?[0-5][0-9])?)?$'
              THEN CASE WHEN substring(raw_time,1,4)::int > 0
                AND substring(raw_time,9,2)::int <= EXTRACT(DAY FROM make_date(GREATEST(1,substring(raw_time,1,4)::int),substring(raw_time,6,2)::int,1) + interval '1 month -1 day')
                THEN (CASE WHEN length(raw_time)=10 THEN raw_time || 'T00:00:00+08:00'
                  WHEN raw_time ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN raw_time ELSE raw_time || '+08:00' END)::timestamptz
                ELSE NULL END ELSE NULL END AS history_time
          FROM dated
        ), history_page AS (
          SELECT * FROM normalized ORDER BY history_time DESC NULLS LAST, kind, entry ->> 'id' DESC LIMIT $5 OFFSET $9
        ) SELECT (SELECT count(*)::int FROM normalized) AS history_total,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',kind,'entry',entry)
            ORDER BY history_time DESC NULLS LAST, kind, entry ->> 'id' DESC) FROM history_page), '[]'::jsonb) AS history_rows`,
        [stateId, stockItemId, siteId, subTankId, limit, selectedGroupId, kind, reasonStatus, offset])).rows[0] ?? {};
      await client.query("COMMIT");
      const visible = list(page.history_rows);
      const total = Number(page.history_total) || 0;
      const hasMore = offset + visible.length < total;
      // Only one fish's operational history leaves this endpoint. Audit order-release
      // records and internal operator IDs are not part of a maintenance status row.
      const statusRecords = visible.filter(row => row.kind === "status").map(({ entry }) => ({
        id: entry.id, stockItemId: entry.stockItemId, previousStatus: entry.previousStatus ?? null,
        ...(entry.bucketNo ? { bucketNo: text(entry.bucketNo) } : {}),
        status: entry.status, previousFeeding: Object.prototype.hasOwnProperty.call(entry,"previousFeeding") ? entry.previousFeeding : stockFeeding({status:entry.previousStatus}),
        feeding: Object.prototype.hasOwnProperty.call(entry,"feeding") ? entry.feeding : stockFeeding(entry),
        previousFeedingType: typeof entry.previousFeedingType === "string" ? entry.previousFeedingType : "",
        feedingType: typeof entry.feedingType === "string" ? entry.feedingType : "",
        previousDiseaseNote: typeof entry.previousDiseaseNote === "string" ? entry.previousDiseaseNote : "",
        diseaseNote: typeof entry.diseaseNote === "string" ? entry.diseaseNote : "",
        changedAt: entry.changedAt, operator: entry.operator, operatorName: entry.operatorName,
        source: entry.source, siteId: entry.siteId,
      }));
      sendJson(req, res, 200, { ok: true, siteId, tankGroupId: selectedGroupId, subTankId, stockItemId, kind, reasonStatus,
        limit, offset, total, hasMore, nextOffset: hasMore ? offset + visible.length : null, truncated: hasMore,
        logs: visible.filter(row => row.kind === "tank").map(row => row.entry),
        bioRecords: sanitizeBioRecords(req, state, visible.filter(row => row.kind === "fish").map(row => row.entry)),
        waterQualityRecords: visible.filter(row => row.kind === "water").map(row => row.entry),
        lossRecords: visible.filter(row => row.kind === "loss").map(row => row.entry), statusRecords });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : "维护记录暂时无法加载，请重试" });
    } finally { client?.release(); }
    return true;
  };
}
