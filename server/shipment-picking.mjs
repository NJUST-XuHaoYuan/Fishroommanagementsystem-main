import { isPlatformOrderSource, orderSourceLabel, platformOrderNoForOrder } from "./order-source-rules.mjs";
import { hasOffTankTreatment } from "./off-tank-treatment.mjs";
import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";
import { sanitizeBioRecordTransferForVisibleSites } from "./stock-transfer-response-rules.mjs";

const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];
const recordIndexes = new WeakMap(), tankIndexes = new WeakMap();
const unique = (rows, id) => {
  if (!Array.isArray(rows)) return undefined;
  let index = recordIndexes.get(rows);
  if (!index) { index = new Map(); for (const row of rows) { const key = text(row?.id); index.set(key, index.has(key) ? null : row); } recordIndexes.set(rows, index); }
  return index.get(text(id)) || undefined;
};
const uniqueTank = (groups, id) => {
  if (!Array.isArray(groups) || !text(id)) return undefined;
  let index = tankIndexes.get(groups);
  if (!index) {
    index = new Map();
    for (const group of groups) for (const tank of list(group.subTanks)) {
      const key = text(tank.id); index.set(key, index.has(key) ? null : { group, tank });
    }
    tankIndexes.set(groups, index);
  }
  return index.get(text(id)) || undefined;
};

// Capture only operational facts from authoritative state, before outbound
// mutates a transfer's location. Never copy client fields or financial data.
export function buildPickingSlip(state, order, shipment, { operator = "", operatorName = "", transferDispatchPlan, historicalFallback = false } = {}) {
  const siteName = id => text(unique(state.sites, id)?.name);
  const items = list(shipment.itemStockIds).map(stockItemId => {
    const stock = unique(state.stock, stockItemId);
    const line = list(order.items).find(item => text(item.stockItemId) === text(stockItemId));
    const productId = text(stock?.productId || line?.productId);
    const product = unique(state.products, productId);
    const tank = uniqueTank(state.tankGroups, stock?.subTankId);
    const transferred = list(transferDispatchPlan?.items).some(item => text(item.id) === text(stockItemId));
    const transfer = stock?.tankTransfer;
    const inTransfer = transferred || ["in_transit", "dispatched"].includes(transfer?.status);
    const actualSite = transferred ? text(transferDispatchPlan.siteId) : inTransfer
      ? text(transfer?.dispatchSiteId || stock?.siteId) : text(tank?.group.siteId || stock?.siteId);
    const groupName = !inTransfer ? text(tank?.group.name) : "";
    const tankName = !inTransfer ? text(tank?.tank.name) : "";
    const treatment = !inTransfer && hasOffTankTreatment(stock) ? stock.offTankTreatment : null;
    return {
      stockItemId: text(stockItemId), fishCode: text(stock?.code || line?.fishCode), productId,
      productName: text(product?.name || line?.productName) || "未找到商品档案", size: text(product?.size || line?.size),
      origin: text(product?.origin || line?.origin), imageUrl: text(product?.imageUrl || product?.image),
      siteId: actualSite, siteName: siteName(actualSite),
      tankGroupId: !inTransfer ? text(tank?.group.id) : "", tankGroupName: groupName,
      subTankId: !inTransfer ? text(tank?.tank.id) : "", subTankName: tankName,
      locationKind: inTransfer ? "transfer" : treatment ? "treatment" : tank ? "tank" : "unknown",
      location: inTransfer ? `${siteName(actualSite) || "场地待核对"} · 移缸在途直接出库（未入缸）`
        : treatment ? `${siteName(actualSite) || "当前场地"} / 治疗桶 ${treatment.bucketNo}`
        : tank ? [siteName(actualSite), groupName, tankName].filter(Boolean).join(" / ") : "原始缸位未留存，请核对",
    };
  });
  return {
    version: 1, id: `CK-${text(shipment.id)}`, shipmentId: text(shipment.id), orderId: text(order.id), orderNo: text(order.orderNo),
    createdAt: historicalFallback ? "" : text(shipment.createdAt), createdBy: historicalFallback ? "" : text(operator),
    createdByName: historicalFallback ? "" : text(operatorName), siteId: text(order.siteId), siteName: siteName(order.siteId),
    shipMethod: shipment.shipMethod === "pickup" ? "pickup" : "express", carrier: text(shipment.carrier), notes: text(shipment.notes),
    ...(historicalFallback ? { historicalFallback: true } : {}), items,
  };
}

export function shippingWorkbenchEntry(state, order, shipment, visibleSiteIds) {
  const original = shipment.pickingSlip?.version === 1 ? shipment.pickingSlip
    : buildPickingSlip(state, order, shipment, { historicalFallback: true });
  const { orderInfo: _storedOrderInfo, ...savedFacts } = original;
  const pickingSlip = sanitizePickingSlipForVisibleSites(savedFacts, visibleSiteIds);
  // Contact details are a current, authorized read projection. Keep the saved
  // picking-location snapshot immutable, including for historical shipments.
  if (list(visibleSiteIds).map(text).includes(text(order.siteId))) {
    const customer = text(order.customerId) ? unique(state.customers, order.customerId) : undefined;
    const owner = text(order.contactPersonnelId) ? unique(state.personnel, order.contactPersonnelId) : undefined;
    const platform = isPlatformOrderSource(order.source);
    const source = orderSourceLabel(order.source);
    const platformOrderNo = platform ? platformOrderNoForOrder(order) : "";
    pickingSlip.orderInfo = {
      ownerName: text(owner?.name || order.contactPerson || owner?.username),
      customerName: text(customer?.name) || (platform ? `${source || "平台"}订单${platformOrderNo ? ` ${platformOrderNo}` : ""}` : ""),
      customerPhone: text(customer?.phone),
      shippingAddress: platform ? "" : text(order.shippingAddress) || text(customer?.address),
      source, platformOrderNo,
    };
  }
  const safeShipment = Object.fromEntries([
    "id", "orderId", "siteId", "status", "carrier", "shipMethod", "trackingNo", "createdAt", "outboundDate", "shipDate", "shippedAt", "deliveredAt", "notes",
    "packingWorkflowVersion", "packingProofUpdatedAt", "packingProofUpdatedBy", "packingProofUpdatedByName",
  ].filter(key => shipment[key] !== undefined).map(key => [key, shipment[key]]));
  return { shipment: { ...safeShipment, orderNo: text(order.orderNo), packingProof: list(shipment.packingProof), packingVideos: list(shipment.packingVideos) }, pickingSlip };
}

export function sanitizePickingSlipForVisibleSites(original, visibleSiteIds) {
  if (!original || typeof original !== "object") return original;
  const allowed = new Set(list(visibleSiteIds).map(text));
  const { orderInfo, ...snapshot } = original;
  const safeOrderInfo = allowed.has(text(original.siteId)) && orderInfo && typeof orderInfo === "object"
    ? Object.fromEntries(["ownerName", "customerName", "customerPhone", "shippingAddress", "source", "platformOrderNo"].map(key => [key, typeof orderInfo[key] === "string" ? orderInfo[key] : ""])) : null;
  return { ...snapshot, ...(safeOrderInfo ? { orderInfo: safeOrderInfo } : {}), items: list(original.items).map(item => allowed.has(text(item.siteId)) ? { ...item }
    : { ...item, siteId: "", siteName: "", tankGroupId: "", tankGroupName: "", subTankId: "", subTankName: "", location: "其他场地（无缸位查看权限）", locationKind: "unknown" }) };
}

// The PDF receives text only. In particular, neither image/video addresses nor
// a URL pasted into a note belongs in a document used beside the tanks.
const pdfText = value => text(value)
  .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:|blob:|data:)[^\s<>\[\]（），。；！？]+/giu, "")
  .replace(/(?:https?:)?\/\/(?:[^\s<>\[\]（），。；！？]+)/giu, "")
  .replace(/(?<![\p{L}\p{N}@])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:com|cn|net|org|edu|gov|io|co|app|dev|info|biz|me|tv|top|xyz|中国|公司|网络)(?::\d+)?(?:\/[^\s<>\[\]（），。；！？]*)?(?![\p{L}\p{N}])/giu, "")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
  .replace(/\s+/g, " ").trim();
const shortPdfText = (value, limit = 160) => {
  const chars = [...pdfText(value)];
  return chars.length > limit ? `${chars.slice(0, limit - 40).join("")}…${chars.slice(-39).join("")}` : chars.join("");
};
const safeTextFields = (object, keys) => Object.fromEntries(keys.map(key => [key, pdfText(object?.[key])]));
const PDF_ITEM_FIELDS = ["stockItemId", "fishCode", "productId", "productName", "size", "origin", "siteId", "siteName", "tankGroupId", "tankGroupName", "subTankId", "subTankName", "locationKind", "location"];
const recordDate = (value, includeSeconds = false) => {
  const raw = pdfText(value);
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) {
    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, includeSeconds ? 23 : 16).replace("T", " ");
  }
  return raw.replace("T", " ").slice(0, includeSeconds ? 23 : 16);
};

// A whole order can have many outbound batches. Build these request-local
// indexes once without combining rows belonging to different dispatches.
function pickingPdfIndexes(state) {
  const stockById = new Map();
  for (const stock of list(state.stock)) { const id = text(stock?.id); stockById.set(id, stockById.has(id) ? null : stock); }
  const recordsByStock = new Map();
  for (const record of list(state.bioRecords)) {
    const id = text(record?.stockItemId); if (!recordsByStock.has(id)) recordsByStock.set(id, []);
    recordsByStock.get(id).push(record);
  }
  // Do not infer historical maintenance targets from the current tank. Only
  // the persisted sync targets establish that a group log applied to a fish.
  const logsByStock = new Map();
  for (const log of list(state.logs)) for (const id of new Set(list(log?.syncedStockItemIds).map(text))) {
    if (!logsByStock.has(id)) logsByStock.set(id, []); logsByStock.get(id).push(log);
  }
  return { stockById, recordsByStock, logsByStock };
}

export function buildPickingPdfEntries(state, order, shipments, visibleSiteIds, notes = new Map()) {
  const indexes = pickingPdfIndexes(state);
  return shipments.map(shipment => buildPickingPdfEntry(state, order, shipment, visibleSiteIds, notes.get(shipment.id), indexes));
}

/** Safe, read-only PDF projection. The saved picking location is immutable;
 * current fish notes/history supplement it and are explicitly labelled below. */
export function buildPickingPdfEntry(state, order, shipment, visibleSiteIds, itemNotes = new Map(), indexes = pickingPdfIndexes(state)) {
  const entry = shippingWorkbenchEntry(state, order, shipment, visibleSiteIds);
  const allowed = new Set(list(visibleSiteIds).map(text));
  const original = shipment.pickingSlip?.version === 1 ? shipment.pickingSlip : entry.pickingSlip;
  const safeItems = list(entry.pickingSlip.items).map(item => safeTextFields(item, PDF_ITEM_FIELDS));
  const pickingSlip = { ...safeTextFields(entry.pickingSlip, ["id", "shipmentId", "orderId", "orderNo", "createdAt", "siteId", "siteName", "shipMethod", "carrier", "notes"]),
    version: 1, historicalFallback: entry.pickingSlip.historicalFallback === true, items: safeItems,
    ...(entry.pickingSlip.orderInfo ? { orderInfo: safeTextFields(entry.pickingSlip.orderInfo,
      ["ownerName", "customerName", "customerPhone", "shippingAddress", "source", "platformOrderNo"]) } : {}) };
  const safeShipment = safeTextFields(entry.shipment, ["id", "orderId", "orderNo", "status", "siteId", "carrier", "shipMethod", "trackingNo", "createdAt", "outboundDate", "shipDate", "shippedAt", "deliveredAt", "notes"]);
  const { stockById, recordsByStock, logsByStock } = indexes;
  const visibleLocation = record => {
    const group = unique(state.tankGroups, record?.tankGroupId);
    const tank = uniqueTank(state.tankGroups, record?.subTankId);
    const fromTank = uniqueTank(state.tankGroups, record?.fromSubTankId);
    const toTank = uniqueTank(state.tankGroups, record?.toSubTankId);
    const sites = [record?.siteId, group?.siteId, tank?.group?.siteId,
      record?.fromSiteId, record?.toSiteId, record?.dispatchSiteId, fromTank?.group?.siteId, toTank?.group?.siteId].map(text).filter(Boolean);
    // Unknown historical provenance is not permission to disclose it.
    return sites.length > 0 && sites.every(site => allowed.has(site))
      && sanitizeBioRecordTransferForVisibleSites(record, visibleSiteIds)?.text === record?.text;
  };
  const visibleSourceLog = log => Boolean(text(log?.id) && unique(state.logs, log.id) === log && visibleLocation(log));
  const visibleRecord = record => {
    if (!visibleLocation(record)) return false;
    if (record?.sourceType !== "dailyLog" && !text(record?.sourceLogId)) return true;
    // Synced text can include the source log's location even when its per-fish
    // site field is visible. Check that source independently, including legacy
    // group/sub-tank/transfer relationships; missing or duplicate IDs fail closed.
    const source = text(record?.sourceLogId) ? unique(state.logs, record.sourceLogId) : undefined;
    return visibleSourceLog(source);
  };
  const candidates = safeItems.map((item, index) => {
    const savedItem = list(original.items)[index];
    const stock = stockById.get(item.stockItemId);
    const currentTank = uniqueTank(state.tankGroups, stock?.subTankId);
    const currentSites = [stock?.siteId, currentTank?.group?.siteId, stock?.offTankTreatment?.siteId,
      stock?.tankTransfer?.fromSiteId, stock?.tankTransfer?.toSiteId, stock?.tankTransfer?.dispatchSiteId].map(text).filter(Boolean);
    const canSupplement = Boolean(stock && allowed.has(text(savedItem?.siteId)) && currentSites.length
      && currentSites.every(site => allowed.has(site)));
    const row = { productName: item.productName, size: item.size, origin: item.origin, quantity: 1,
      location: item.location, fishCode: item.fishCode, stockItemIds: [item.stockItemId], notes: [],
      feedingVideoAvailable: false, maintenanceSummary: [], special: false };
    const allRecords = canSupplement ? list(recordsByStock.get(item.stockItemId)) : [];
    const linkedLogs = canSupplement ? list(logsByStock.get(item.stockItemId)) : [];
    const missingHistory = !Array.isArray(state.bioRecords) || !Array.isArray(state.logs)
      || allRecords.some(record => !visibleRecord(record)) || linkedLogs.some(log => !visibleSourceLog(log));
    const ownRecords = allRecords.filter(visibleRecord);
    const representedLogs = new Set(ownRecords.filter(record => record.sourceType === "dailyLog").map(record => text(record.sourceLogId)));
    const history = [...ownRecords, ...linkedLogs.filter(log => visibleSourceLog(log) && !representedLogs.has(text(log.id))).map(log => ({
      ...log, sourceType: "dailyLog", sourceLogId: log.id, text: `缸组养护：${text(log.action)}${text(log.notes) ? `；备注：${text(log.notes)}` : ""}`,
      // Group photographs are not individual-fish evidence.
      photos: [], videos: [],
    }))].map(record => {
      const body = text(record.text), date = text(record.date);
      const photos = list(record.photos).map(text).filter(Boolean), videos = list(record.videos).map(text).filter(Boolean);
      return { date, body, photos, videos, group: record.sourceType === "dailyLog",
        signature: JSON.stringify([date, body, text(record.sourceType || "manual"), text(record.sourceLogId), text(record.operator), [...photos].sort(), [...videos].sort()]),
        summary: [recordDate(date) || "日期未记录", shortPdfText(body) || "媒体记录",
          photos.length ? `照片 ${photos.length} 张` : "", videos.length ? `视频 ${videos.length} 段` : ""].filter(Boolean).join(" · ") };
    }).sort((a, b) => recordDate(b.date, true).localeCompare(recordDate(a.date, true)) || a.signature.localeCompare(b.signature));
    if (canSupplement) {
      if (!row.fishCode) row.fishCode = pdfText(stock.code);
      if (text(stock.notes)) row.notes.push(`备注：${pdfText(stock.notes) || "请查看系统原备注"}`);
      if (stock.status === "sick") row.notes.push(`疾病${stockDiseaseNote(stock) ? `：${pdfText(stockDiseaseNote(stock))}` : ""}`);
      if (stock.lost === true) row.notes.push("当前档案已报损，请核对");
      if (stockFeedingType(stock)) row.notes.push(`开口类型：${pdfText(stockFeedingType(stock))}`);
      if (hasOffTankTreatment(stock)) row.notes.push(`当前在治疗桶 ${pdfText(stock.offTankTreatment.bucketNo)}，请核对实际位置`);
      const videos = history.filter(record => !record.group && record.videos.length);
      row.feedingVideoAvailable = videos.some(record => /开口|摄食|进食|吃食|喂食/.test(record.body));
      if (videos.length) row.notes.push(row.feedingVideoAvailable ? "有开口视频" : "有鱼只视频（类型未注明）");
      row.special = Boolean(row.fishCode || row.notes.length || videos.length);
    } else { row.notes.push("当前鱼只资料不可核对，单独列出"); row.special = true; }
    if (missingHistory) { row.notes.push("维护资料未完整纳入，请在系统核对"); row.special = true; }
    const printNote = itemNotes.get(entry.pickingSlip.items[index].stockItemId);
    if (printNote) {
      row.pickingNote = pdfText(printNote) || "（链接已省略）";
      row.special = true;
    }
    const locationKnown = allowed.has(text(savedItem?.siteId)) && ["tank", "treatment", "transfer"].includes(item.locationKind)
      && (item.locationKind !== "tank" || Boolean(item.subTankId));
    const baseKey = JSON.stringify([item.productName, item.size, item.origin, item.siteId, item.tankGroupId, item.subTankId, item.locationKind, item.location]);
    const historyKey = history.map(record => record.signature).sort();
    // Full signatures decide equality; a shortened printed summary never does.
    const mergeKey = row.special || !locationKnown || !item.productName || !item.stockItemId
      ? `single:${index}` : JSON.stringify([baseKey, history.length ? text(stock?.batchId) || `unknown-batch:${index}` : "", historyKey, stockFeeding(stock)]);
    return { row, baseKey, mergeKey, history, condition: canSupplement ? stockFeeding(stock) : undefined };
  });
  const cohorts = new Map();
  for (const candidate of candidates) {
    if (!cohorts.has(candidate.baseKey)) cohorts.set(candidate.baseKey, { count: 0, keys: new Set(), signatures: new Map(), histories: new Set(), conditions: new Set(), hasHistory: false });
    const cohort = cohorts.get(candidate.baseKey);
    cohort.count++; cohort.keys.add(candidate.mergeKey); cohort.hasHistory ||= candidate.history.length > 0;
    cohort.histories.add(JSON.stringify(candidate.history.map(record => record.signature)));
    if (candidate.condition !== undefined) cohort.conditions.add(candidate.condition);
    for (const signature of new Set(candidate.history.map(record => record.signature))) cohort.signatures.set(signature, (cohort.signatures.get(signature) || 0) + 1);
  }
  const merged = new Map();
  for (const candidate of candidates) {
    const existing = merged.get(candidate.mergeKey);
    if (existing) { existing.row.quantity += 1; existing.row.stockItemIds.push(...candidate.row.stockItemIds); }
    else merged.set(candidate.mergeKey, candidate);
  }
  const rows = [...merged.values()].map(candidate => {
    const cohort = cohorts.get(candidate.baseKey);
    const hasPeers = cohort.keys.size > 1;
    const shared = hasPeers ? candidate.history.filter(record => cohort.signatures.get(record.signature) === cohort.count) : candidate.history;
    const sharedSignatures = new Set(shared.map(record => record.signature));
    const distinctive = candidate.history.filter(record => !sharedSignatures.has(record.signature));
    const chosen = [...distinctive, ...shared].slice(0, 3);
    candidate.row.maintenanceSummary = chosen.map(record => record.summary);
    if (candidate.condition !== undefined && cohort.conditions.size > 1) {
      candidate.row.maintenanceSummary.unshift(candidate.condition === true ? "当前已开口" : candidate.condition === false ? "当前未开口" : "当前开口状态未登记");
    }
    if (candidate.history.length > chosen.length) candidate.row.maintenanceSummary.push(`另有 ${candidate.history.length - chosen.length} 条维护记录，详见系统`);
    if (hasPeers && cohort.hasHistory && candidate.history.length === 0 && !candidate.row.special) candidate.row.maintenanceSummary.push("暂无维护记录");
    if (candidate.row.quantity === 1 && cohort.histories.size > 1) candidate.row.special = true;
    return candidate.row;
  });
  return { shipment: safeShipment, pickingSlip, rows, totalQuantity: rows.reduce((total, row) => total + row.quantity, 0),
    supplementNote: pickingSlip.historicalFallback
      ? "历史出库未留存缸位快照。位置、鱼只备注和维护信息来自当前档案，仅供核对。"
      : "缸位按出库时记录。鱼只备注和维护信息来自当前档案。" };
}

export function normalizePackingMedia(value, label) {
  if (!Array.isArray(value) || value.length > 30 || value.some(item => typeof item !== "string" || !item.trim())) {
    throw Object.assign(new Error(`${label}格式不正确，最多上传 30 个文件`), { statusCode: 400, code: "PACKING_MEDIA_INVALID" });
  }
  const result = value.map(text);
  const identities = result.map(item => { try { const url = new URL(item, "https://fishroom.invalid"); return `${url.origin}${url.pathname}`; } catch { return item; } });
  if (new Set(identities).size !== result.length) throw Object.assign(new Error(`${label}不能重复使用同一个文件`), { statusCode: 400, code: "PACKING_MEDIA_DUPLICATED" });
  return result;
}

export function assertPackingMediaCount(shipment, pictures, videos) {
  if (shipment.shipMethod === "pickup") {
    if (videos.length < 1) throw Object.assign(new Error("上门自提请先上传至少 1 个打包前鱼只视频"), { statusCode: 400, code: "PACKING_VIDEO_REQUIRED" });
  } else if (pictures.length < 2) throw Object.assign(new Error("请至少上传 2 张打包凭证照片"), { statusCode: 400, code: "PACKING_PHOTOS_REQUIRED" });
}

export function videoHeaderMatchesMime(bytes, mime) {
  if (mime === "video/webm") return bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (!["video/mp4", "video/quicktime", "video/x-m4v", "video/3gpp", "video/3gpp2"].includes(mime) || bytes.length < 12) return false;
  const box = bytes.subarray(4, 8).toString("ascii");
  if (box === "ftyp") return !/^(hei[cfxmsv]|mif1|msf1)/.test(bytes.subarray(8, 12).toString("ascii"));
  return mime === "video/quicktime" && ["moov", "mdat", "wide", "free"].includes(box);
}
