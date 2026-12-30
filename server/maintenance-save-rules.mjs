import { stockFeeding, stockFeedingType, stockDiseaseNote, normalizeStockFeedingType, normalizeStockDiseaseNote } from "./stock-condition.mjs";
import { createHash } from "node:crypto";
import { transferPhotoIds } from "./stock-transfer-slips.mjs";
import { normalizeBucketRecordTarget } from "./treatment-bucket-records.mjs";
import { normalizeLocalDateTime } from "./local-datetime-utils.mjs";

const CLIENT_MUTATION_ID_MAX_LENGTH = 160;
const ITEM_ID_MAX_LENGTH = 160;
const TEXT_MAX_LENGTH = 10_000;
const MEDIA_MAX_ITEMS = 30;
const MEDIA_URL_MAX_LENGTH = 2_048;
const STOCK_STATUSES = new Set(["healthy", "feeding", "sick"]);
const EXPECTED_ITEM_MODES = new Set(["transferIssue", "status", "loss"]);
const DELTA_ID_KEYS = [
  "stockUpdateIds",
  "batchUpdateIds",
  "bioRecordUpdateIds",
  "lossRecordUpdateIds",
];

export class MaintenanceSaveError extends Error {
  constructor(message, { statusCode = 400, code = "INVALID_MAINTENANCE_SAVE" } = {}) {
    super(message);
    this.name = "MaintenanceSaveError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function fail(message, options) {
  throw new MaintenanceSaveError(message, options);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeRequiredId(value, label = "ID") {
  const id = String(value ?? "").trim();
  if (!id) fail(`缺少${label}`);
  if (id.length > ITEM_ID_MAX_LENGTH) fail(`${label}过长`);
  return id;
}

function normalizeIdList(value, label = "库存鱼 ID") {
  if (!Array.isArray(value) || value.length === 0) fail(`请选择${label}`);
  const ids = value.map((item) => normalizeRequiredId(item, label));
  if (new Set(ids).size !== ids.length) {
    fail(`${label}不能重复`, { code: "MAINTENANCE_DUPLICATE_ITEM_ID" });
  }
  return ids.sort((left, right) => left.localeCompare(right));
}

function normalizeText(value, label) {
  const text = String(value ?? "").trim();
  if (text.length > TEXT_MAX_LENGTH) fail(`${label}不能超过 ${TEXT_MAX_LENGTH} 个字符`);
  return text;
}

function normalizeMedia(value, label, { required = false } = {}) {
  if (!Array.isArray(value)) fail(`${label}格式不正确`);
  if (value.length > MEDIA_MAX_ITEMS) fail(`${label}一次最多 ${MEDIA_MAX_ITEMS} 个`);
  const urls = value.map((item) => {
    const url = String(item ?? "").trim();
    if (!url || url.length > MEDIA_URL_MAX_LENGTH) fail(`${label}地址不正确`);
    return url;
  });
  if (required && urls.length === 0) fail(`请上传${label}`);
  // Media order is user-visible record data, so it is part of the mutation
  // identity. Only set-like arrays (itemIds/expectedItems/delta ids) are sorted.
  return urls;
}

function normalizeDateOnly(value, label, { optional = false } = {}) {
  const date = String(value ?? "").trim();
  if (!date && optional) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(`请选择${label}`);
  return date;
}

function normalizeRecordDate(value) {
  const date = normalizeLocalDateTime(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(date)) fail("请选择记录时间");
  return date;
}

function expectedStockSnapshot(item, { includeTankTransferId = false, includeFeedingType = false, includeDiseaseNote = false, includeTreatmentRevision = false } = {}) {
  const snapshot = {
    id: String(item?.id ?? "").trim(),
    subTankId: String(item?.subTankId ?? "").trim(),
    status: String(item?.status ?? "").trim(),
    feeding: stockFeeding(item),
    lost: Boolean(item?.lost),
  };
  if (includeTankTransferId) {
    snapshot.tankTransferId = String(item?.tankTransferId ?? item?.tankTransfer?.id ?? "").trim();
  }
  if (includeFeedingType) snapshot.feedingType = stockFeedingType(item);
  if (includeDiseaseNote) snapshot.diseaseNote = stockDiseaseNote(item);
  if (includeTreatmentRevision) snapshot.offTankTreatmentRevision = String(item?.offTankTreatmentRevision ?? "");
  return snapshot;
}

export function normalizeMaintenanceClientMutationId(value) {
  const id = String(value ?? "").trim();
  if (!id) {
    fail("缺少客户端操作 ID，请重试", {
      code: "MAINTENANCE_MUTATION_ID_REQUIRED",
    });
  }
  if (id.length > CLIENT_MUTATION_ID_MAX_LENGTH || !/^[A-Za-z0-9._:-]+$/.test(id)) {
    fail("客户端操作 ID 格式不正确", {
      code: "INVALID_MAINTENANCE_MUTATION_ID",
    });
  }
  return id;
}

export function normalizeMaintenanceExpectedItems(expectedItems, itemIds, {
  required = true,
  includeTankTransferId = false,
} = {}) {
  const normalizedIds = normalizeIdList(itemIds);
  if (!Array.isArray(expectedItems)) {
    if (!required && expectedItems == null) return [];
    fail("缺少库存鱼当前值，请刷新后重试", {
      code: "MAINTENANCE_EXPECTED_ITEMS_REQUIRED",
    });
  }

  const normalized = expectedItems.map((item) => {
    if (!isPlainObject(item)) {
      fail("库存鱼当前值格式不正确", {
        code: "INVALID_MAINTENANCE_EXPECTED_ITEMS",
      });
    }
    if (!hasOwn(item, "subTankId") || !hasOwn(item, "status") || !hasOwn(item, "lost")) {
      fail("库存鱼当前值必须包含缸位、状态和损耗标记", {
        code: "INVALID_MAINTENANCE_EXPECTED_ITEMS",
      });
    }
    if (typeof item.lost !== "boolean") {
      fail("库存鱼当前损耗标记格式不正确", {
        code: "INVALID_MAINTENANCE_EXPECTED_ITEMS",
      });
    }
    if (hasOwn(item, "feeding") && item.feeding !== null && typeof item.feeding !== "boolean") fail("库存鱼开口状态格式不正确");
    const normalizedItem = {
      id: normalizeRequiredId(item.id, "库存鱼 ID"),
      subTankId: String(item.subTankId ?? "").trim(),
      status: String(item.status ?? "").trim(),
      feeding: stockFeeding(item),
      lost: item.lost,
    };
    if (hasOwn(item, "feedingType")) normalizedItem.feedingType = normalizeStockFeedingType(item.feedingType);
    if (hasOwn(item, "diseaseNote")) normalizedItem.diseaseNote = normalizeStockDiseaseNote(item.diseaseNote);
    if (hasOwn(item, "offTankTreatmentRevision")) {
      if (typeof item.offTankTreatmentRevision !== "string" || item.offTankTreatmentRevision.length > 160) fail("鱼只位置版本无效，请刷新后重试");
      normalizedItem.offTankTreatmentRevision = item.offTankTreatmentRevision;
    }
    if (includeTankTransferId) {
      normalizedItem.tankTransferId = String(item.tankTransferId ?? "").trim();
    }
    return normalizedItem;
  });

  const expectedIds = normalized.map((item) => item.id);
  if (new Set(expectedIds).size !== expectedIds.length) {
    fail("库存鱼当前值不能包含重复 ID", {
      code: "MAINTENANCE_DUPLICATE_EXPECTED_ITEM",
    });
  }
  const requestedIdSet = new Set(normalizedIds);
  if (normalized.length !== normalizedIds.length || expectedIds.some((id) => !requestedIdSet.has(id))) {
    fail("库存鱼当前值与本次操作对象不一致，请刷新后重试", {
      code: "INVALID_MAINTENANCE_EXPECTED_ITEMS",
    });
  }
  return normalized.sort((left, right) => left.id.localeCompare(right.id));
}

export function maintenanceExpectedStockSnapshot(item) {
  const snapshot = expectedStockSnapshot(item, { includeTankTransferId: true, includeFeedingType: true, includeDiseaseNote: true, includeTreatmentRevision: true });
  snapshot.id = normalizeRequiredId(snapshot.id, "库存鱼 ID");
  return snapshot;
}

function normalizeTransferReceiveItems(value) {
  if (!Array.isArray(value) || value.length === 0) fail("请选择要签收入缸的在途鱼");
  const items = value.map((item) => {
    if (!isPlainObject(item)) fail("签收入缸明细格式不正确");
    return {
      stockItemId: normalizeRequiredId(item.stockItemId, "库存鱼 ID"),
      transferId: normalizeRequiredId(item.transferId, "移缸签发 ID"),
    };
  });
  const stockIds = items.map((item) => item.stockItemId);
  const transferIds = items.map((item) => item.transferId);
  if (new Set(stockIds).size !== stockIds.length) {
    fail("签收入缸明细不能包含重复库存鱼", { code: "MAINTENANCE_DUPLICATE_ITEM_ID" });
  }
  if (new Set(transferIds).size !== transferIds.length) {
    fail("同一移缸签发记录不能重复签收", { code: "MAINTENANCE_DUPLICATE_TRANSFER_ID" });
  }
  return items.sort((left, right) => left.stockItemId.localeCompare(right.stockItemId));
}

export function normalizeMaintenanceSavePayload(change = {}) {
  if (!isPlainObject(change)) fail("维护保存请求格式不正确");
  const mode = String(change.mode ?? "").trim();
  if (mode === "move") {
    fail("移缸流程已升级，请刷新页面后重新操作", {
      statusCode: 409,
      code: "CLIENT_REFRESH_REQUIRED",
    });
  }
  if (!new Set(["record", "transferIssue", "transferReceive", "status", "loss"]).has(mode)) {
    fail("Unsupported maintenance save mode", { code: "UNSUPPORTED_MAINTENANCE_MODE" });
  }
  const clientMutationId = normalizeMaintenanceClientMutationId(change.clientMutationId);
  if (mode === "transferReceive") {
    const items = normalizeTransferReceiveItems(change.items);
    return {
      mode,
      clientMutationId,
      itemIds: items.map((item) => item.stockItemId),
      items,
      targetSubTankId: normalizeRequiredId(change.targetSubTankId, "目标子缸 ID"),
    };
  }
  const rawItemIds = mode === "loss" && (!Array.isArray(change.itemIds) || change.itemIds.length === 0)
    ? [change.stockItemId].filter((id) => String(id ?? "").trim())
    : change.itemIds;
  const itemIds = normalizeIdList(rawItemIds);

  if (mode === "record") {
    const treatmentBucket = hasOwn(change, "treatmentBucket") ? normalizeBucketRecordTarget(change.treatmentBucket, itemIds) : null;
    const expectedItems = treatmentBucket || hasOwn(change, "expectedItems")
      ? normalizeMaintenanceExpectedItems(change.expectedItems, itemIds) : null;
    let recordText = normalizeText(change.recordText, "记录内容");
    if (treatmentBucket) {
      if (expectedItems.some(item => !item.offTankTreatmentRevision?.trim())) {
        fail("缺少治疗桶位置版本，请刷新后重试", { code: "INVALID_MAINTENANCE_EXPECTED_ITEMS" });
      }
      // Preserve the existing single-bucket payload and retry digest.
      const prefix = treatmentBucket.scope === "batch" ? /^(?:【(?:维护|观察|治疗)】\s*)+/ : /^(?:【(?:维护|观察)】\s*)+/;
      const content = recordText.replace(prefix, "");
      if (typeof change.recordText !== "string" || !content) fail(`请填写本次${treatmentBucket.kind}内容`);
      recordText = normalizeText(`【${treatmentBucket.kind}】${content}`, "记录内容");
    }
    const recordPhotos = normalizeMedia(change.recordPhotos ?? [], "照片");
    const recordVideos = normalizeMedia(change.recordVideos ?? [], "视频");
    if (!recordText && recordPhotos.length === 0 && recordVideos.length === 0) {
      fail("请填写记录内容或上传照片/视频");
    }
    return {
      mode,
      clientMutationId,
      itemIds,
      ...(expectedItems ? { expectedItems } : {}),
      ...(treatmentBucket ? { treatmentBucket } : {}),
      recordDate: normalizeRecordDate(change.recordDate),
      recordText,
      recordPhotos,
      recordVideos,
    };
  }

  const expectedItems = normalizeMaintenanceExpectedItems(change.expectedItems, itemIds, {
    includeTankTransferId: mode === "transferIssue",
  });
  if (mode === "transferIssue") {
    // Leave absent fields out of the digest for replays of committed pre-upgrade
    // requests. A new issue always validates the destination under the stock lock.
    if (hasOwn(change, "plannedSiteId") && typeof change.plannedSiteId !== "string") fail("请选择目的场地");
    const photoIds = transferPhotoIds(hasOwn(change, "transferPhotoIds") ? change.transferPhotoIds : []);
    return {
      ...(hasOwn(change, "plannedSiteId") ? { plannedSiteId: normalizeRequiredId(change.plannedSiteId, "目的场地") } : {}),
      ...(photoIds.length ? { transferPhotoIds: photoIds } : {}),
      mode,
      clientMutationId,
      itemIds,
      expectedItems,
      moveNotes: normalizeText(change.moveNotes, "移缸备注"),
    };
  }
  if (mode === "status") {
    const independent = ["healthStatus", "feeding", "feedingType", "diseaseNote"].some(key => hasOwn(change, key));
    if (independent) {
      if (hasOwn(change, "targetStatus")) fail("独立状态不能同时提交旧状态字段");
      const condition = {};
      if (hasOwn(change, "healthStatus")) {
        if (!["healthy", "sick"].includes(change.healthStatus)) fail("请选择健康或疾病");
        condition.healthStatus = change.healthStatus;
      }
      if (hasOwn(change, "feeding")) {
        if (typeof change.feeding !== "boolean") fail("请选择开口或不开口");
        condition.feeding = change.feeding;
      }
      if (hasOwn(change, "feedingType")) {
        condition.feedingType = normalizeStockFeedingType(change.feedingType);
        if (condition.feeding === false && condition.feedingType) fail("只有已开口的鱼可以填写开口类型");
        if (expectedItems.some(item => !hasOwn(item, "feedingType"))) fail("缺少当前开口类型，请刷新后重试");
      }
      if (hasOwn(change, "diseaseNote")) {
        condition.diseaseNote = normalizeStockDiseaseNote(change.diseaseNote);
        if (condition.healthStatus === "healthy" && condition.diseaseNote) fail("只有疾病状态的鱼可以填写疾病备注");
        if (expectedItems.some(item => !hasOwn(item, "diseaseNote"))) fail("缺少当前疾病备注，请刷新后重试");
      }
      return { mode, clientMutationId, itemIds, expectedItems, ...condition };
    }
    const targetStatus = String(change.targetStatus ?? "").trim();
    if (!STOCK_STATUSES.has(targetStatus)) fail("请选择目标状态");
    return { mode, clientMutationId, itemIds, expectedItems, targetStatus };
  }
  return {
    mode,
    clientMutationId,
    itemIds,
    expectedItems,
    lossDate: normalizeDateOnly(change.lossDate, "损耗日期"),
    lossReason: normalizeText(change.lossReason, "损耗原因"),
    lossProof: normalizeMedia(change.lossProof ?? [], "损耗照片凭证", { required: true }),
  };
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function maintenanceMutationDigest(change) {
  const normalizedChange = normalizeMaintenanceSavePayload(change);
  const { clientMutationId: _clientMutationId, ...payload } = normalizedChange;
  return createHash("sha256").update(stable(payload), "utf8").digest("hex");
}

export function prepareMaintenanceMutation(change) {
  const normalizedChange = normalizeMaintenanceSavePayload(change);
  const { clientMutationId, ...payload } = normalizedChange;
  const digest = createHash("sha256").update(stable(payload), "utf8").digest("hex");
  return { clientMutationId, digest, change: normalizedChange };
}

export function assertMaintenanceExpectedItems({ mode, itemIds, expectedItems, currentItems } = {}) {
  const normalizedMode = String(mode ?? "").trim();
  // Older batch record forms did not send snapshots. New forms bind the
  // write to the treatment placement shown when each fish was selected.
  if (!EXPECTED_ITEM_MODES.has(normalizedMode) && !(normalizedMode === "record" && expectedItems?.length)) return [];
  const normalizedIds = normalizeIdList(itemIds);
  const includeTankTransferId = normalizedMode === "transferIssue";
  const expected = normalizeMaintenanceExpectedItems(expectedItems, normalizedIds, { includeTankTransferId });
  if (!Array.isArray(currentItems)) {
    fail("当前库存鱼数据格式不正确", {
      statusCode: 409,
      code: "MAINTENANCE_STOCK_STATE_INVALID",
    });
  }
  const requestedIdSet = new Set(normalizedIds);
  const relevantCurrentItems = currentItems.filter((item) => requestedIdSet.has(String(item?.id ?? "").trim()));
  const currentIds = relevantCurrentItems.map((item) => String(item?.id ?? "").trim());
  if (new Set(currentIds).size !== currentIds.length) {
    fail("库存鱼 ID 不唯一，无法安全保存", {
      statusCode: 409,
      code: "MAINTENANCE_STOCK_STATE_INVALID",
    });
  }
  if (relevantCurrentItems.length !== normalizedIds.length) {
    fail("部分库存鱼不存在或已被删除，请刷新后重试", {
      statusCode: 409,
      code: "MAINTENANCE_STALE",
    });
  }
  const expectedById = new Map(expected.map(item => [item.id, item]));
  const currentById = new Map(relevantCurrentItems.map((item) => {
    const baseline = expectedById.get(String(item?.id ?? "").trim()) || {};
    const snapshot = expectedStockSnapshot(item, {
      includeTankTransferId,
      includeFeedingType: hasOwn(baseline, "feedingType"),
      includeDiseaseNote: hasOwn(baseline, "diseaseNote"),
      includeTreatmentRevision: hasOwn(baseline, "offTankTreatmentRevision"),
    });
    return [snapshot.id, snapshot];
  }));
  const stale = expected.some((snapshot) => stable(currentById.get(snapshot.id)) !== stable(snapshot));
  if (stale) {
    fail("库存鱼已被其他人修改，请刷新后重试", {
      statusCode: 409,
      code: "MAINTENANCE_STALE",
    });
  }
  return expected;
}

function idsFromDeltaItems(items) {
  if (!Array.isArray(items)) return [];
  return [...new Set(items.map((item) => String(isPlainObject(item) ? item.id : item ?? "").trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
}

export function maintenanceDeltaIds(delta = {}) {
  return {
    stockUpdateIds: idsFromDeltaItems(delta.stockUpdates ?? delta.stockUpdateIds),
    batchUpdateIds: idsFromDeltaItems(delta.batchUpdates ?? delta.batchUpdateIds),
    bioRecordUpdateIds: idsFromDeltaItems(delta.bioRecordUpdates ?? delta.bioRecordUpdateIds),
    lossRecordUpdateIds: idsFromDeltaItems(delta.lossRecordUpdates ?? delta.lossRecordUpdateIds),
  };
}

export function withMaintenanceMutationMetadata(operationLog, {
  clientMutationId,
  digest,
  delta,
} = {}) {
  if (!isPlainObject(operationLog)) fail("操作日志格式不正确");
  const normalizedMutationId = normalizeMaintenanceClientMutationId(clientMutationId);
  const normalizedDigest = String(digest ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedDigest)) fail("维护操作摘要格式不正确");
  return {
    ...operationLog,
    clientMutationId: normalizedMutationId,
    mutationDigest: normalizedDigest,
    maintenanceDeltaIds: maintenanceDeltaIds(delta),
  };
}

export function findMaintenanceMutationLog({
  operationLogs = [],
  operator,
  clientMutationId,
  digest,
} = {}) {
  const normalizedOperator = String(operator ?? "").trim();
  if (!normalizedOperator) fail("缺少操作人");
  const normalizedMutationId = normalizeMaintenanceClientMutationId(clientMutationId);
  const normalizedDigest = String(digest ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedDigest)) fail("维护操作摘要格式不正确");
  const logs = Array.isArray(operationLogs) ? operationLogs : [];
  const match = logs.find((log) =>
    String(log?.operator ?? "").trim() === normalizedOperator &&
    String(log?.clientMutationId ?? "").trim() === normalizedMutationId
  );
  if (!match) return null;
  if (String(match?.mutationDigest ?? "").trim().toLowerCase() !== normalizedDigest) {
    fail("同一客户端操作 ID 已用于其他内容，请重新发起操作", {
      statusCode: 409,
      code: "MAINTENANCE_MUTATION_ID_CONFLICT",
    });
  }
  return {
    idempotent: true,
    operationLog: match,
    deltaIds: maintenanceDeltaIds(match.maintenanceDeltaIds),
  };
}

function selectByIds(items, ids) {
  const byId = new Map((Array.isArray(items) ? items : [])
    .map((item) => [String(item?.id ?? "").trim(), item]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

export function resolveMaintenanceDeltaByIds(state = {}, deltaIds = {}) {
  const normalizedIds = maintenanceDeltaIds(deltaIds);
  return {
    stockUpdates: selectByIds(state.stock, normalizedIds.stockUpdateIds),
    batchUpdates: selectByIds(state.batches, normalizedIds.batchUpdateIds),
    bioRecordUpdates: selectByIds(state.bioRecords, normalizedIds.bioRecordUpdateIds),
    lossRecordUpdates: selectByIds(state.lossRecords, normalizedIds.lossRecordUpdateIds),
  };
}

export async function withMaintenanceTransaction(client, work) {
  if (!client || typeof client.query !== "function" || typeof work !== "function") {
    fail("维护事务执行器格式不正确");
  }
  await client.query("BEGIN");
  try {
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export const MAINTENANCE_DELTA_ID_KEYS = Object.freeze([...DELTA_ID_KEYS]);
