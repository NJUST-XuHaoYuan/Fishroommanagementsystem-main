import { hasOffTankTreatment, normalizeTreatmentBucket } from "./off-tank-treatment.mjs";
import { detachedHistory } from "./bio-storage.mjs";
import { stateProjection } from "./state-projection.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const fail = (message, statusCode = 400, code = "INVALID_TREATMENT_BUCKET") => {
  throw Object.assign(new Error(message), { statusCode, code });
};

export function treatmentBucketSiteId(siteId) {
  if (typeof siteId !== "string" || !siteId.trim() || siteId.trim() === "all" || siteId.length > 160) {
    fail("请选择具体场地后再操作治疗桶");
  }
  return siteId.trim();
}

export function normalizeBucketRecordTarget(target, itemIds) {
  if (target?.scope === "batch") {
    if (target.kind !== "治疗" || target.bucketNo !== undefined || !list(target.buckets).length) {
      fail("请选择批量治疗的桶和鱼只");
    }
    // A batch must partition the exact flat set used by the stock and permission
    // checks. In particular, never drop an unknown ID or infer a bucket on save.
    const siteId = treatmentBucketSiteId(target.siteId);
    const remaining = new Set(itemIds);
    const seen = new Set();
    const buckets = target.buckets.map(group => {
      const bucketNo = normalizeTreatmentBucket(group?.bucketNo);
      if (group.siteId !== undefined && group.siteId !== siteId) fail("请只选择当前场地的治疗桶");
      if (seen.has(bucketNo) || !["all", "selected"].includes(group.scope) || !list(group.itemIds).length) {
        fail("请核对批量治疗的桶号和鱼只范围");
      }
      seen.add(bucketNo);
      const ids = group.itemIds.map(id => {
        if (typeof id !== "string" || !remaining.delete(id.trim())) fail("批量治疗的鱼只重复或与选择不符");
        return id.trim();
      });
      return { bucketNo, scope: group.scope, itemIds: ids.sort() };
    });
    if (remaining.size) fail("部分鱼只缺少治疗桶信息");
    buckets.sort((a, b) => a.bucketNo < b.bucketNo ? -1 : a.bucketNo > b.bucketNo ? 1 : 0);
    return { siteId, scope: "batch", kind: "治疗", buckets };
  }
  if (!["all", "selected"].includes(target?.scope)) fail("请选择整桶或指定鱼只");
  if (target.buckets !== undefined || !["维护", "观察"].includes(target.kind)) fail("请选择维护或观察");
  return {
    siteId: treatmentBucketSiteId(target.siteId),
    bucketNo: normalizeTreatmentBucket(target.bucketNo),
    scope: target.scope, kind: target.kind,
  };
}

// Ignore a malformed legacy placement rather than failing every other bucket.
function storedBucketNo(value) {
  try { return normalizeTreatmentBucket(value); } catch { return ""; }
}

// Use the same membership rules when opening the bucket and inside the write lock.
// In particular, the original compartment is only a locator and need not be chosen.
export function currentTreatmentBuckets(stock, siteId, { stockSiteId, isInTank }) {
  const buckets = new Map();
  for (const item of list(stock)) {
    if (!hasOffTankTreatment(item) || item.neverEnteredTank || !isInTank(item) || stockSiteId(item) !== siteId) continue;
    const treatment = item.offTankTreatment;
    if (treatment.siteId && treatment.siteId !== siteId) continue;
    const bucketNo = storedBucketNo(treatment.bucketNo);
    if (!bucketNo) continue;
    if (!buckets.has(bucketNo)) buckets.set(bucketNo, []);
    buckets.get(bucketNo).push(item);
  }
  return buckets;
}

export function assertBucketRecordMembers(target, itemIds, stock, context) {
  const current = currentTreatmentBuckets(stock, target.siteId, context);
  const groups = target.scope === "batch" ? target.buckets : [{ ...target, itemIds }];
  for (const group of groups) {
    const occupants = current.get(group.bucketNo) ?? [];
    const ids = new Set(occupants.map(item => text(item.id)));
    if (ids.size !== occupants.length || group.itemIds.some(id => !ids.has(id)) ||
        (group.scope === "all" && ids.size !== group.itemIds.length)) {
      fail(`治疗桶 ${group.bucketNo} 内的鱼只已变化，请刷新并核对后再保存`, 409, "MAINTENANCE_STALE");
    }
  }
  return groups;
}

// Only expose fields needed for identification, the selection snapshot and the
// fish's current treatment. Do not include costs, sale details or movement logs.
function bucketFish(item, siteId) {
  const { id, code, productId, subTankId, status, feeding, feedingType, diseaseNote, sold, lost, inDate,
    offTankTreatmentRevision, offTankTreatment } = item;
  const { id: treatmentId, bucketNo, originSubTankId, revision, startedAt } = offTankTreatment;
  return { id, code, siteId, productId, subTankId, status, feeding, feedingType, diseaseNote, sold, lost, inDate,
    offTankTreatmentRevision, offTankTreatment: { id: treatmentId, siteId, bucketNo, originSubTankId, revision, startedAt } };
}

// Only one whole-bucket mutation covering every *current placement* counts.
// Changing buckets and returning invalidates an older placement of the same fish.
export function latestWholeBucketTimes(records, siteId, groups) {
  const placements = new Map(), submissions = new Map(), latest = new Map();
  for (const [no, items] of groups) {
    placements.set(no, new Map(items.map(item => [item.id, item.offTankTreatmentRevision])));
  }
  for (const record of list(records)) {
    if (record?.siteId !== siteId || record.bucketRecordScope !== "all" || !record.bucketRecordId ||
        !record.offTankTreatmentRevision || !["维护", "观察", "治疗"].includes(record.bucketRecordKind)) continue;
    const no = storedBucketNo(record.bucketNo);
    const current = placements.get(no);
    if (current?.get(record.stockItemId) !== record.offTankTreatmentRevision) continue;
    const field = { 维护: "lastCareAt", 观察: "lastObservationAt", 治疗: "lastTreatmentAt" }[record.bucketRecordKind];
    const key = JSON.stringify([record.bucketRecordId, no, field, record.date]);
    const covered = submissions.get(key) ?? new Set();
    submissions.set(key, covered);
    covered.add(record.stockItemId);
    if (covered.size === current.size) {
      const times = latest.get(no) ?? {};
      if (text(record.date) > (times[field] ?? "")) times[field] = record.date;
      latest.set(no, times);
    }
  }
  return latest;
}

export function recentBucketRecords(records, siteId, bucketNo, fishById, products, limit = 50) {
  // Match the saved site and bucket, never the fish's present location. A single
  // whole-bucket save may contain many fish; keep all rows even at the page edge.
  const sorted = list(records).filter(record => record?.siteId === siteId && text(record.bucketNo) &&
    (!record.sourceType || record.sourceType === "manual") && storedBucketNo(record.bucketNo) === bucketNo)
    .sort((a, b) => text(b.date).localeCompare(text(a.date)) || text(b.id).localeCompare(text(a.id)));
  const keys = new Set(), result = [];
  for (const record of sorted) {
    const { id, stockItemId, date, operator, photos, videos, bucketRecordId, bucketRecordKind, treatmentId, publicHidden } = record;
    const key = bucketRecordId ? "bucket:" + bucketRecordId : "fish:" + id;
    if (!keys.has(key) && keys.size >= limit) continue;
    keys.add(key);
    const item = fishById.get(stockItemId);
    result.push({ id, stockItemId, siteId, bucketNo, date, operator, text: record.text, photos: list(photos), videos: list(videos),
      sourceType: "manual", treatmentId, bucketRecordId, bucketRecordKind, bucketRecordScope: record.bucketRecordScope, publicHidden,
      fishCode: record.fishCode || item?.code, productName: record.productName || products.get(item?.productId) });
  }
  return result;
}

// Load a single coherent snapshot without copying the full app_state (orders,
// customers, all inventory and years of records) to the Node process on each tap.
const bucketQuery = `
  WITH source AS (
    ${detachedHistory ? `SELECT sites, personnel, "tankGroups" AS tank_groups, stock, orders, shipments, products
      ${stateProjection(["sites", "personnel", "tankGroups", "stock", "orders", "shipments", "products"])}` : `
    SELECT data -> 'sites' AS sites, data -> 'personnel' AS personnel, data -> 'tankGroups' AS tank_groups,
           data -> 'stock' AS stock, data -> 'orders' AS orders, data -> 'shipments' AS shipments,
           data -> 'bioRecords' AS bio_records, data -> 'products' AS products
    FROM app_state WHERE id = $1`}
  )
  SELECT sites, personnel, tank_groups,
    (SELECT jsonb_agg(item) FROM jsonb_array_elements(stock) AS fish(item)
       WHERE item -> 'offTankTreatment' ->> 'id' IS NOT NULL) AS stock,
    (SELECT jsonb_agg(jsonb_build_object('status', s -> 'status', 'itemStockIds', s -> 'itemStockIds'))
       FROM jsonb_array_elements(shipments) AS ship(s)) AS shipments,
    (SELECT jsonb_agg(jsonb_build_object('status', o -> 'status', 'items', o -> 'items'))
       FROM jsonb_array_elements(orders) AS sale(o) WHERE o ->> 'status' = 'completed') AS orders,
    CASE WHEN $3::boolean THEN
      (SELECT jsonb_agg(jsonb_build_object('id', p -> 'id', 'name', p -> 'name')) FROM jsonb_array_elements(products) AS goods(p))
    END AS products,
    (SELECT ${detachedHistory
       ? "jsonb_agg(entry ORDER BY position) FROM (SELECT record AS entry, position FROM app_bio_records WHERE state_id=$1) AS history"
       : "jsonb_agg(entry) FROM jsonb_array_elements(bio_records) AS history(entry)"}
       WHERE entry ->> 'siteId' = $2 AND NULLIF(entry ->> 'bucketNo', '') IS NOT NULL
         AND ($3::boolean OR entry ->> 'bucketRecordScope' = 'all')) AS bio_records
  FROM source`;

export function createTreatmentBucketsHandler({ pool, stateId, sendJson, refreshAuth, requireSite, hasPermission,
  findTank, normalizeSite, shippedIdsFor, isInTank }) {
  return async (req, res, url) => {
    if (url.pathname !== "/api/maintenance/treatment-buckets") return false;
    res.setHeader("Cache-Control", "no-store, private");
    try {
      if (req.method !== "GET") fail("不支持的请求方式", 405);
      const siteId = treatmentBucketSiteId(url.searchParams.get("siteId"));
      const bucketNo = url.searchParams.has("bucketNo") ? normalizeTreatmentBucket(url.searchParams.get("bucketNo")) : "";
      const row = (await pool.query(bucketQuery, [stateId, siteId, Boolean(bucketNo)])).rows[0] ?? {};
      const state = { sites: list(row.sites), personnel: list(row.personnel), tankGroups: list(row.tank_groups),
        stock: list(row.stock), shipments: list(row.shipments), orders: list(row.orders) };
      refreshAuth(req, state);
      requireSite(req, state, siteId);
      if (!["create", "update", "delete"].some(action => hasPermission(req.auth.account, "daily", action))) {
        fail("当前账号没有维护管理权限", 403, "PERMISSION_FORBIDDEN");
      }
      const shipped = shippedIdsFor(state);
      const groups = currentTreatmentBuckets(state.stock, siteId, {
        stockSiteId: item => normalizeSite(findTank(state, item.subTankId)?.group?.siteId ?? item.siteId),
        isInTank: item => isInTank(item, shipped),
      });
      const times = latestWholeBucketTimes(row.bio_records, siteId, groups);
      const buckets = [...groups].filter(([no]) => !bucketNo || no === bucketNo)
        .map(([no, items]) => ({ siteId, bucketNo: no, ...times.get(no), items: items.map(item => bucketFish(item, siteId)) }))
        .sort((a, b) => a.bucketNo.localeCompare(b.bucketNo, "zh-CN", { numeric: true }) || a.bucketNo.localeCompare(b.bucketNo));
      const result = { ok: true, siteId, buckets };
      if (bucketNo) {
        const fishById = new Map([...groups.values()].flat().map(item => [item.id, item]));
        const products = new Map(list(row.products).map(product => [product.id, product.name]));
        result.records = recentBucketRecords(row.bio_records, siteId, bucketNo, fishById, products);
      }
      sendJson(req, res, 200, result);
    } catch (error) {
      sendJson(req, res, error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : "读取治疗桶失败，请重试", code: error.code });
    }
    return true;
  };
}
