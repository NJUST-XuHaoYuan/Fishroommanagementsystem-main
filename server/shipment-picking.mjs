import { isPlatformOrderSource, orderSourceLabel, platformOrderNoForOrder } from "./order-source-rules.mjs";
import { hasOffTankTreatment } from "./off-tank-treatment.mjs";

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
