import { createHash, randomUUID } from "node:crypto";
import { appendHistory, detachedHistory } from "./bio-storage.mjs";
import { readTreatmentState, saveLockedMaintenance, treatmentReplayLog } from "./maintenance-stock-storage.mjs";
import { clientErrorText } from "./runtime-metrics.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const fail = (message, statusCode = 400, code = "OFF_TANK_INVALID", extra = {}) => {
  throw Object.assign(new Error(message), { statusCode, code, ...extra });
};

export const hasOffTankTreatment = item => Boolean(item?.offTankTreatment && text(item.offTankTreatment.id) && text(item.offTankTreatment.bucketNo));

// Snapshot the placement while the stock row is locked. The original tank
// remains a locator for staff, never the source of later bucket history.
export function treatmentRecordLocation(item) {
  if (!hasOffTankTreatment(item)) return {};
  const treatment = item.offTankTreatment;
  return {
    bucketNo: treatment.bucketNo,
    treatmentId: treatment.id,
    originSubTankId: treatment.originSubTankId || item.subTankId,
    offTankTreatmentRevision: item.offTankTreatmentRevision || treatment.revision,
  };
}

export function fishRecordLocation(item) {
  return hasOffTankTreatment(item) ? treatmentRecordLocation(item) : { subTankId: text(item?.subTankId) };
}

export function normalizeTreatmentBucket(value) {
  if (typeof value !== "string") fail("请填写治疗桶编号");
  const result = value.normalize("NFKC").trim().toUpperCase();
  if (!result || result.length > 32 || !/^[\p{L}\p{N}-]+$/u.test(result)) fail("桶编号限 32 个字以内，可使用文字、数字、字母和连字符");
  return result;
}

// Old inventory forms must neither erase a live placement nor restore a stale
// one. These fields have one authoritative writer: the treatment service.
export function preserveServerOwnedOffTankTreatment(incoming = {}, existing = null) {
  const { offTankTreatment: _placement, offTankTreatmentRevision: _revision, ...next } = incoming;
  if (existing && Object.hasOwn(existing, "offTankTreatment")) next.offTankTreatment = existing.offTankTreatment;
  if (existing && Object.hasOwn(existing, "offTankTreatmentRevision")) next.offTankTreatmentRevision = existing.offTankTreatmentRevision;
  return next;
}

export function endOffTankTreatment(item, { reason = "手动结束", operator, now = new Date().toISOString(), date = now, createId = prefix => `${prefix}-${randomUUID()}` } = {}) {
  if (!hasOffTankTreatment(item)) return { stockItem: item, bioRecord: null };
  const previous = item.offTankTreatment;
  const revision = createId("offtank-rev");
  return {
    stockItem: { ...item, offTankTreatment: null, offTankTreatmentRevision: revision },
    bioRecord: { id: createId("bio"), stockItemId: item.id, siteId: previous.siteId || item.siteId,
      date, text: `结束缸外治疗：治疗桶 ${previous.bucketNo}。原因：${reason}`,
      photos: [], videos: [], sourceType: "offTankTreatment", publicHidden: true, operator,
      treatmentId: previous.id, treatmentAction: "end", treatmentReason: reason,
      previousBucketNo: previous.bucketNo, bucketNo: "", originSubTankId: previous.originSubTankId,
      offTankTreatmentRevision: revision, createdAt: now },
  };
}

/** Applied inside the caller's existing transaction, never reconstructed on a
 * read: cancellation must not revive an old bucket placement. */
export function reconcileOffTankTreatmentLifecycle(before = {}, after = {}, options = {}) {
  const nextById = new Map(list(after.stock).map(item => [text(item.id), item]));
  const shippedIds = options.shippedIds ?? new Set(list(after.shipments)
    .filter(shipment => shipment.status !== "preparing").flatMap(shipment => list(shipment.itemStockIds).map(text)));
  const updates = new Map(), records = [];
  for (const previous of list(before.stock)) {
    if (!hasOffTankTreatment(previous)) continue;
    const next = nextById.get(text(previous.id));
    const reason = !next ? "库存记录删除" : next.lost ? "损耗"
      : shippedIds.has(text(previous.id)) ? "出库"
      : ["in_transit", "dispatched"].includes(next.tankTransfer?.status) || next.subTankId !== previous.subTankId || next.siteId !== previous.siteId ? "移缸" : "";
    if (!reason) continue;
    const ended = endOffTankTreatment({ ...(next || previous), offTankTreatment: previous.offTankTreatment }, { ...options, reason });
    if (next) updates.set(text(next.id), ended.stockItem);
    records.push(ended.bioRecord);
  }
  if (!records.length) return { state: after, stockUpdates: [], bioRecords: [] };
  return { state: { ...after, stock: list(after.stock).map(item => updates.get(text(item.id)) || item), bioRecords: [...list(after.bioRecords), ...records] },
    stockUpdates: [...updates.values()], bioRecords: records };
}

export function createOffTankTreatmentHandler({ pool, stateId, readBody, sendJson, refreshAuth, requirePermission, requireSite,
  operatorFor, findTank, normalizeSite, shippedIdsFor, isInTank, sanitizeDelta, createId, nowLocal, maxOperationLogs = 10000 }) {
  const siteFor = (state, item) => normalizeSite(findTank(state, item.subTankId)?.group?.siteId || item.siteId);
  const occupancyFor = (state, siteId, excludeId = "") => {
    const shipped = shippedIdsFor(state), products = new Map(list(state.products).map(product => [text(product.id), product]));
    const buckets = new Map();
    for (const item of list(state.stock)) {
      if (text(item.id) === excludeId || !hasOffTankTreatment(item) || !isInTank(item, shipped) || siteFor(state, item) !== siteId) continue;
      const bucketNo = normalizeTreatmentBucket(item.offTankTreatment.bucketNo);
      const occupants = buckets.get(bucketNo) || [];
      occupants.push({ stockItemId: text(item.id), code: text(item.code), productName: text(products.get(text(item.productId))?.name) });
      buckets.set(bucketNo, occupants);
    }
    return [...buckets].map(([bucketNo, occupants]) => ({ bucketNo, occupants: occupants.sort((a, b) => a.stockItemId.localeCompare(b.stockItemId)) }))
      .sort((a, b) => a.bucketNo.localeCompare(b.bucketNo, "zh-CN", { numeric: true }));
  };
  return async (req, res, url) => {
    if (url.pathname !== "/api/stock/off-tank-treatment") return false;
    res.setHeader("Cache-Control", "no-store, private");
    let client;
    try {
      if (!["GET", "POST"].includes(req.method)) fail("不支持的请求方式", 405);
      const input = req.method === "POST" ? JSON.parse(await readBody(req, 64 * 1024) || "{}") : {};
      const stockItemId = text(req.method === "GET" ? url.searchParams.get("stockItemId") : input.stockItemId);
      if (!stockItemId || stockItemId.length > 160) fail("请选择有效鱼只");
      client = await pool.connect(); await client.query("BEGIN");
      const snapshot = detachedHistory ? await readTreatmentState(client, stateId, stockItemId, req.method === "POST") : null;
      const state = snapshot?.state ?? (await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId])).rows[0]?.data ?? {};
      refreshAuth(req, state); requirePermission(req, "daily", "update");
      const matches = list(state.stock).filter(item => text(item.id) === stockItemId);
      if (matches.length !== 1) fail("鱼只已删除或编号不唯一，请刷新", 409, "OFF_TANK_STALE");
      const current = matches[0], siteId = siteFor(state, current);
      requireSite(req, state, siteId, "不能操作未授权场地的治疗桶");
      const safe = item => sanitizeDelta(state, { stockUpdates: [item], batchUpdates: [], bioRecordUpdates: [], lossRecordUpdates: [] }, req.auth.account).stockUpdates[0];
      if (req.method === "GET") {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, stockItem: safe(current), treatment: current.offTankTreatment || null,
          revision: text(current.offTankTreatmentRevision), buckets: occupancyFor(state, siteId) }); return true;
      }
      const action = text(input.action), clientMutationId = text(input.clientMutationId);
      if (!["start", "changeBucket", "end"].includes(action) || !clientMutationId || clientMutationId.length > 160) fail("请选择有效的治疗操作");
      if (typeof input.expectedRevision !== "string" || typeof input.expectedSubTankId !== "string") fail("缺少最新鱼只位置，请重新打开", 409, "OFF_TANK_STALE");
      const bucketNo = action === "end" ? "" : normalizeTreatmentBucket(input.bucketNo);
      const operator = operatorFor(req);
      const digest = createHash("sha256").update(JSON.stringify({ stockItemId, action, bucketNo, expectedRevision: input.expectedRevision,
        expectedSubTankId: input.expectedSubTankId })).digest("hex");
      const replay = detachedHistory
        ? (await client.query(`SELECT record FROM app_bio_records WHERE state_id=$1
            AND record ->> 'sourceType'='offTankTreatment' AND record ->> 'operator'=$2 AND record ->> 'clientMutationId'=$3
            ORDER BY position LIMIT 1`, [stateId, operator, clientMutationId])).rows[0]?.record
        : list(state.bioRecords).find(record => record.sourceType === "offTankTreatment" && record.operator === operator && record.clientMutationId === clientMutationId);
      if (replay) {
        if (replay.mutationDigest !== digest) fail("操作编号已使用，请重新提交", 409, "OFF_TANK_STALE");
        const operationLog = detachedHistory ? await treatmentReplayLog(client, stateId, replay.operationLogId)
          : list(state.operationLogs).find(log => log.id === replay.operationLogId) || null;
        await client.query("COMMIT"); sendJson(req, res, 200, { ok: true, idempotent: true, stockItem: safe(current), bioRecord: replay,
          operationLog }); return true;
      }
      if (text(current.offTankTreatmentRevision) !== input.expectedRevision || text(current.subTankId) !== input.expectedSubTankId) fail("鱼只位置或治疗信息已变化，请刷新后核对", 409, "OFF_TANK_STALE");
      const active = hasOffTankTreatment(current);
      if (action === "start" && active) fail("这条鱼已在治疗桶中，请刷新后核对桶号", 409, "OFF_TANK_STALE");
      if (action !== "start" && !active) fail("缸外治疗已结束，请刷新", 409, "OFF_TANK_STALE");
      if (current.neverEnteredTank || !isInTank(current, shippedIdsFor(state))) fail("未入缸、已损耗、已出库或移缸在途的鱼不能操作缸外治疗", 409, "OFF_TANK_STALE");
      if (action === "changeBucket" && normalizeTreatmentBucket(current.offTankTreatment.bucketNo) === bucketNo) fail("请选择与当前不同的治疗桶");
      const tanks = list(state.tankGroups).flatMap(group => list(group.subTanks).filter(tank => text(tank.id) === text(current.subTankId)).map(() => group));
      if (tanks.length !== 1 || normalizeSite(current.siteId) !== normalizeSite(tanks[0].siteId)) fail("鱼只原缸位不明确，请先核对位置", 409, "OFF_TANK_STALE");
      if (action !== "end") {
        const occupants = occupancyFor(state, siteId, stockItemId).find(bucket => bucket.bucketNo === bucketNo)?.occupants || [];
        const hasAck = Object.hasOwn(input, "acknowledgedOccupantIds");
        if (hasAck && (!Array.isArray(input.acknowledgedOccupantIds) || input.acknowledgedOccupantIds.some(id => typeof id !== "string"))) fail("请重新核对桶内鱼只");
        const expected = [...new Set(list(input.acknowledgedOccupantIds).map(text))].sort();
        const actual = occupants.map(item => item.stockItemId).sort();
        if (!hasAck && actual.length) fail("该桶已有鱼，请核对后确认继续", 409, "OFF_TANK_BUCKET_OCCUPIED", { occupants, bucketNo });
        if (hasAck && JSON.stringify(expected) !== JSON.stringify(actual)) fail("桶内鱼只已变化，请重新核对", 409, "OFF_TANK_OCCUPANCY_CHANGED", { occupants, bucketNo });
      }
      const now = new Date().toISOString(), date = nowLocal(), logId = createId("log");
      let stockItem, bioRecord;
      if (action === "end") ({ stockItem, bioRecord } = endOffTankTreatment(current, { reason: "已回到原缸", operator, now, date, createId }));
      else {
        const revision = createId("offtank-rev"), previous = current.offTankTreatment;
        const treatment = { id: previous?.id || createId("offtank"), revision, bucketNo, siteId,
          originSubTankId: previous?.originSubTankId || current.subTankId, startedAt: previous?.startedAt || now, operator };
        stockItem = { ...current, offTankTreatment: treatment, offTankTreatmentRevision: revision };
        bioRecord = { id: createId("bio"), stockItemId, siteId, date,
          text: action === "start" ? `开始缸外治疗：治疗桶 ${bucketNo}` : `缸外治疗换桶：${previous.bucketNo} → ${bucketNo}`,
          photos: [], videos: [], sourceType: "offTankTreatment", publicHidden: true, operator,
          treatmentId: treatment.id, treatmentAction: action, previousBucketNo: previous?.bucketNo || "", bucketNo,
          originSubTankId: treatment.originSubTankId, offTankTreatmentRevision: revision, createdAt: now };
      }
      bioRecord = { ...bioRecord, clientMutationId, mutationDigest: digest, operationLogId: logId };
      const operationLog = { id: logId, time: now, operator, module: "日常管理", action: "缸外治疗", detail: `${text(current.code) || stockItemId}：${bioRecord.text}`, maintenanceSiteIds: [siteId] };
      if (detachedHistory) {
        await appendHistory(client, stateId, [bioRecord]);
        await saveLockedMaintenance(client, stateId, { kind: "treatment", version: snapshot.version,
          operationLog, maxOperationLogs, correction: { stock: { index: snapshot.indexOf(current), record: stockItem } } });
      } else {
        const nextState = { ...state, stock: list(state.stock).map(item => text(item.id) === stockItemId ? stockItem : item),
          operationLogs: [operationLog, ...list(state.operationLogs)].slice(0, maxOperationLogs),
          bioRecords: [...list(state.bioRecords), bioRecord] };
        await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify(nextState)]);
      }
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, stockItem: safe(stockItem), bioRecord, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, error: clientErrorText(error) || "缸外治疗保存失败",
        code: (error.statusCode && error.code) || "OFF_TANK_INVALID",
        ...(error.occupants ? { occupants: error.occupants, bucketNo: error.bucketNo } : {}) });
    } finally { client?.release(); }
    return true;
  };
}
