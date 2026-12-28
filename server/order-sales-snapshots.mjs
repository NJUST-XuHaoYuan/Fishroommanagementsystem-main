import { refundStageForOrder } from "./order-refund-rules.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const own = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key);
const money = value => Number((Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(2));
const cents = value => Math.round(money(value) * 100);
const validAmount = value => value != null && text(value) !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
const CURRENT_SOURCES = new Set(["created", "legacy", "order_edit", "historical_repair"]);

export const ORDER_SALES_METADATA_FIELDS = ["salesAmountSnapshot", "salesAmountCurrent", "salesAmountRevisions", "salesAmountReview"];

/** Both dashboard series use the same sale, independently of cash/receivables. */
export function effectiveOrderSalesAmount(order = {}) {
  const pendingReview = order.salesAmountReview?.status === "pending";
  const current = order.salesAmountCurrent;
  if (validAmount(current?.amount) && CURRENT_SOURCES.has(current?.source)) {
    return { amount: money(current.amount), legacy: pendingReview || current.legacy === true };
  }
  const original = order.salesAmountSnapshot;
  if (validAmount(original?.amount) && ["created", "legacy"].includes(original?.source)) {
    return { amount: money(original.amount), legacy: pendingReview || original.source === "legacy" };
  }
  return { amount: originalOrderSalesAmount(order), legacy: true };
}

// A replacement fulfills an existing sale. Keep one entry under the original
// stock ID even when the new fish ships from another site.
const saleId = item => text(item.saleStockItemId) || text(item.stockItemId);
function accountedItemPrices(order = {}) {
  const prices = new Map();
  for (const item of [...list(order.salesAmountCurrent?.itemPrices), ...list(order.items)]) {
    const stockItemId = saleId(item);
    if (!stockItemId || prices.has(stockItemId)) continue;
    prices.set(stockItemId, { stockItemId, price: money(item.price),
      ...(item.saleSiteId ? { saleSiteId: item.saleSiteId } : {}) });
  }
  return prices;
}

function currentSalesBaseline(order, capturedAt, source) {
  const sale = effectiveOrderSalesAmount(order);
  return {
    amount: sale.amount, revision: 0, updatedAt: text(capturedAt), source,
    legacy: source === "legacy" || sale.legacy,
    itemPrices: [...accountedItemPrices(order).values()],
  };
}

/** The order agreement, before later returns, damage adjustments or carrier fees. */
export function originalOrderSalesAmount(order = {}) {
  const goods = list(order.items).reduce((sum, item) => sum + Number(item?.price || 0), 0);
  const shippingMode = ["线下", "线下自提"].includes(text(order.source)) ? "collect" : text(order.shippingFeeMode) || "prepaid";
  return money(Math.max(0, goods + (shippingMode === "prepaid" ? Number(order.shippingFee || 0) : 0) +
    Number(order.packagingFee || 0) - Number(order.discount || 0)));
}

export function captureOrderSalesAmount(order = {}, capturedAt, source = "legacy") {
  const captured = order.salesAmountSnapshot ? order : { ...order, salesAmountSnapshot: { amount: originalOrderSalesAmount(order), capturedAt: text(capturedAt), source } };
  if (captured.salesAmountCurrent) return captured;
  const baselineSource = captured.salesAmountSnapshot?.source === "created" ? "created" : "legacy";
  return { ...captured, salesAmountCurrent: currentSalesBaseline(captured, capturedAt, baselineSource), salesAmountRevisions: list(captured.salesAmountRevisions) };
}

function declaredShipping(order) {
  return ["线下", "线下自提"].includes(text(order.source)) || ["free", "collect"].includes(text(order.shippingFeeMode)) ? 0 : cents(order.shippingFee);
}

/** Server-only: call inside the locked order-edit transaction after input validation.
 * Returns/damage remove fish through separate operations. Even an edit removing
 * a fish must not erase the sale: a later refund belongs in its own metric.
 */
export function applyOrderSalesAmountRevision(before = {}, after = {}, { time, operator } = {}) {
  const captured = captureOrderSalesAmount(before, time);
  const current = captured.salesAmountCurrent;
  const knownPrices = accountedItemPrices(captured);
  const beforeItems = new Map(list(before.items).map(item => [text(item.stockItemId), item]));
  const afterIds = new Set(list(after.items).map(item => text(item.stockItemId)));
  const itemChanges = [];
  let deltaCents = 0;
  for (const item of list(after.items)) {
    const stockItemId = text(item.stockItemId);
    const previous = beforeItems.get(stockItemId);
    const originalId = saleId(item);
    const known = knownPrices.get(originalId);
    const beforePrice = previous ? money(previous.price) : known?.price;
    const afterPrice = money(item.price);
    if (!previous || cents(beforePrice) !== cents(afterPrice)) {
      const delta = cents(afterPrice) - cents(beforePrice);
      deltaCents += delta;
      itemChanges.push({ stockItemId, change: previous ? "repriced" : beforePrice == null ? "added" : "restored", beforePrice: beforePrice ?? null, afterPrice, delta: delta / 100 });
    }
    if (originalId) {
      const saleSiteId = known?.saleSiteId || item.saleSiteId;
      knownPrices.set(originalId, { stockItemId: originalId, price: afterPrice, ...(saleSiteId ? { saleSiteId } : {}) });
    }
  }
  for (const item of list(before.items)) {
    if (!afterIds.has(text(item.stockItemId))) itemChanges.push({ stockItemId: text(item.stockItemId), change: "removed_preserved", beforePrice: money(item.price), afterPrice: null, delta: 0 });
  }
  const feeChanges = [];
  for (const [field, getValue, sign] of [["shippingFee", declaredShipping, 1], ["packagingFee", order => cents(order.packagingFee), 1], ["discount", order => cents(order.discount), -1]]) {
    const previous = getValue(before), next = getValue(after);
    if (previous !== next) {
      const delta = (next - previous) * sign;
      deltaCents += delta;
      feeChanges.push({ field, beforeAmount: previous / 100, afterAmount: next / 100, delta: delta / 100 });
    }
  }
  const protectedOrder = { ...after, salesAmountSnapshot: captured.salesAmountSnapshot, salesAmountCurrent: current, salesAmountRevisions: list(captured.salesAmountRevisions) };
  if (!itemChanges.length && !feeChanges.length) return protectedOrder;
  const beforeAmount = money(current.amount);
  const afterAmount = Math.max(0, cents(beforeAmount) + deltaCents) / 100;
  const revision = Number(current.revision || 0) + 1;
  const change = { revision, source: "order_edit", changedAt: text(time), operator: text(operator), beforeAmount, afterAmount,
    delta: money(afterAmount - beforeAmount), itemChanges, feeChanges,
    ...(cents(afterAmount) - cents(beforeAmount) !== deltaCents ? { unclampedDelta: deltaCents / 100 } : {}) };
  return { ...protectedOrder,
    salesAmountCurrent: { ...current, amount: afterAmount, revision, updatedAt: text(time), source: "order_edit", itemPrices: [...knownPrices.values()] },
    salesAmountRevisions: [...protectedOrder.salesAmountRevisions, change],
  };
}

/** Explicit, evidence-backed repair only; never run automatically for old orders. */
export function repairOrderSalesAmount(order = {}, { amount, time, operator, reason, evidence } = {}) {
  if (!validAmount(amount) || !text(reason) || !text(time) || !text(operator)) throw new Error("成交金额修复必须提供有效金额、操作时间、操作员及依据说明");
  const captured = captureOrderSalesAmount(order, time);
  const current = captured.salesAmountCurrent;
  const beforeAmount = money(current.amount), afterAmount = money(amount);
  const revision = Number(current.revision || 0) + 1;
  return { ...captured,
    salesAmountCurrent: { ...current, amount: afterAmount, revision, updatedAt: text(time), source: "historical_repair", legacy: false },
    ...(captured.salesAmountReview?.status === "pending" ? { salesAmountReview: { ...captured.salesAmountReview, status: "resolved", resolvedAt: text(time), resolvedBy: text(operator), resolution: text(reason), resolutionRevision: revision } } : {}),
    salesAmountRevisions: [...list(captured.salesAmountRevisions), { revision, source: "historical_repair", changedAt: text(time), operator: text(operator), beforeAmount, afterAmount,
      delta: money(afterAmount - beforeAmount), reason: text(reason), ...(evidence ? { evidence } : {}) }],
  };
}

/** Use the pre-mutation order when capturing old data; never infer a lost old price. */
export function preserveOrderSalesSnapshots(before = {}, after = {}, capturedAt) {
  const previous = new Map(list(before.orders).map(order => [text(order.id), order]));
  return { ...after, orders: list(after.orders).map(order => {
    const old = previous.get(text(order.id));
    if (!old) return captureOrderSalesAmount(order, capturedAt, "created");
    // Unrelated orders need not acquire a misleading migration timestamp.
    if (old === order || JSON.stringify(old) === JSON.stringify(order)) return order;
    const captured = captureOrderSalesAmount(old, capturedAt);
    // after is trusted server output: client writes have already passed
    // assertOrderSalesMetadataUnchanged. Keep a dedicated edit's new revision;
    // all other mutations inherit the pre-mutation sale and its full audit.
    return { ...order, salesAmountSnapshot: captured.salesAmountSnapshot,
      salesAmountCurrent: order.salesAmountCurrent || captured.salesAmountCurrent,
      salesAmountRevisions: own(order, "salesAmountRevisions") ? order.salesAmountRevisions : captured.salesAmountRevisions,
      ...(captured.salesAmountReview || order.salesAmountReview ? { salesAmountReview: order.salesAmountReview || captured.salesAmountReview } : {}) };
  }) };
}

function fail() {
  const error = new Error("订单成交金额及退款业务快照由系统保存，不能手工修改");
  error.statusCode = 409;
  error.code = "ORDER_SALES_SNAPSHOT_IMMUTABLE";
  throw error;
}

export const REFUND_METADATA_FIELDS = ["refundStage", "refundOccurredAt", "refundItems", "refundShipmentId"];

export function refundMetadataSnapshot(record = {}) {
  return Object.fromEntries(REFUND_METADATA_FIELDS.filter(key => own(record, key)).map(key => [key, record[key]]));
}

export function assertRefundMetadataUnchanged(before = {}, after = {}, { partial = false } = {}) {
  for (const key of REFUND_METADATA_FIELDS) {
    if (partial && !own(after, key)) continue;
    if (JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])) fail();
  }
}

export function assertOrderSalesMetadataUnchanged(before, after = {}, { partial = true } = {}) {
  for (const field of ORDER_SALES_METADATA_FIELDS) {
    if ((!partial || own(after, field)) && JSON.stringify(before?.[field]) !== JSON.stringify(after[field])) fail();
  }
  if (own(after, "payments")) {
    const previous = new Map(list(before?.payments).map(payment => [text(payment.id), payment]));
    for (const payment of list(after.payments)) assertRefundMetadataUnchanged(previous.get(text(payment.id)), payment, { partial });
  }
}

export function refundMetadataForOrder(order = {}, shipments = [], { time, stage, stockItemIds } = {}) {
  const refundStage = stage || refundStageForOrder(order, shipments, time);
  const selected = stockItemIds ? new Set(list(stockItemIds).map(text)) : null;
  const items = list(order.items).filter(item => !selected || selected.has(text(item.stockItemId)));
  return { refundStage, refundOccurredAt: text(time), refundShipmentId: "", refundItems: items.map(item => ({
    stockItemId: text(item.stockItemId), productId: text(item.productId), fishCode: text(item.fishCode), salePrice: money(item.price),
    ...(item.saleSiteId ? { saleSiteId: item.saleSiteId } : {}),
  })) };
}
