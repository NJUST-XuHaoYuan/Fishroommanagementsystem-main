import { resolveOrderBusinessOwner } from "./order-mutation-ownership.mjs";
import { shipmentHasActuallyShipped } from "./order-refund-rules.mjs";
import { orderSourceLabel } from "./order-source-rules.mjs";
import { shipmentLookup, requiredShipMethodForOrderSource } from "./shipment-rules.mjs";
import { DAY, firstTime, overdueCash } from "./personal-order-cash.mjs";

const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];
const chinaDate = at => Number.isFinite(at) ? new Date(at + 8 * 3_600_000).toISOString().slice(0, 10) : "";

function dispatchTime(shipment) {
  const correction = shipment.fulfillmentCorrection;
  if (correction) return correction.shippingTimeStatus === "known" ? firstTime(correction.actualShippedAt) : NaN;
  // "shipDate" can be a plan. Only consult it after confirming actual dispatch.
  return firstTime(shipment.shippedAt, shipment.shipDate, shipment.deliveredAt);
}

function fulfillment(order, shipments, createdAt, now) {
  const items = list(order.items).filter(item => item && !text(item.inventoryRemovedAt));
  if (!items.length) {
    const history = list(order.orderItemHistory);
    const returned = history.some(e => e?.kind === "return");
    const removed = history.some(e => e?.kind === "remove");
    const stage = returned && removed ? "商品已退或移除" : returned ? "商品已退完" : removed ? "商品已移除" : "商品去向待核对";
    return { stage, remaining: 0, shipAt: null, completeAt: null };
  }
  const pickup = requiredShipMethodForOrderSource(order.source) === "pickup";
  const active = shipments.filter(s => s.status !== "preparing" && s.status !== "cancelled");
  const replacements = new Set();
  let reship = false, refund = false;
  // A replacement can itself arrive damaged. Collect the links before
  // comparing dispatch dates so the result is independent of shipment order.
  for (const shipment of active) {
    if (!shipmentHasActuallyShipped(shipment)) continue;
    const events = [...list(shipment.damageEvents), {
      resolution: shipment.damageResolution, replacements: shipment.damageReplacements,
    }];
    for (const event of events) {
      if (event?.resolution === "refund") refund = true;
      if (event?.resolution !== "reship") continue;
      reship = true;
      for (const pair of list(event.replacements)) {
        if (text(pair?.replacementStockItemId)) replacements.add(text(pair.replacementStockItemId));
      }
    }
  }
  if (reship) for (const item of items) {
    if (text(item.saleStockItemId) && item.saleStockItemId !== item.stockItemId) replacements.add(text(item.stockItemId));
  }
  const dispatched = new Set();
  let uncertain = false, last = 0, sent = false, outbound = false, inTransit = false;
  for (const shipment of active) {
    const ids = list(shipment.itemStockIds).map(text).filter(Boolean);
    if (ids.length && ids.every(id => replacements.has(id))) continue;
    if (!shipmentHasActuallyShipped(shipment)) {
      if (shipment.status === "outbound") outbound = true;
      continue;
    }
    sent = true;
    if (shipment.status === "shipped") inTransit = true;
    const at = dispatchTime(shipment);
    if (Number.isFinite(at)) last = Math.max(last, at);
    else uncertain = true;
    for (const id of ids) dispatched.add(id);
  }
  const originalItems = items.filter(item => !replacements.has(text(item.stockItemId)));
  const pending = originalItems.filter(item => !dispatched.has(text(item.stockItemId)));
  // A historical shipment can lack item IDs. The order status by itself is
  // insufficient, but an actual dated shipment with no line detail is useful.
  const waiting = pending.length > 0 && (!sent || dispatched.size > 0 || outbound);
  const shipAt = waiting && now - createdAt >= 7 * DAY ? createdAt : null;
  const completeAt = !waiting && !uncertain && (!reship || refund) && last && now - last >= 5 * DAY ? last : null;
  let stage;
  if (waiting) stage = pickup ? "待确认自提" : outbound ? "已出库待发货" : sent ? "部分待发货" : "待发货";
  else if (uncertain) stage = "发货时间待核实";
  else if (refund) stage = "报损退款";
  else if (reship) stage = "报损补发";
  else if (!sent) stage = "待核对商品";
  else if (pickup) stage = "已自提";
  else stage = inTransit ? "已发货" : "已签收";
  return { stage, remaining: waiting ? pending.length : 0, shipAt, completeAt };
}

// This projection is intentionally self-only, even for administrators. It
// never grants order access or performs a financial or fulfillment mutation.
export function personalOrderTasks(state, account, { visibleSiteIds, defaultSiteId, settlementFees, now = Date.now() }) {
  const sites = new Set(visibleSiteIds);
  const shipmentsFor = shipmentLookup(state.shipments);
  const customers = new Map(list(state.customers).map(c => [text(c?.id), text(c?.name)]));
  const rows = [];
  for (const order of list(state.orders)) {
    if (!text(order?.id) || ["completed", "cancelled"].includes(order.status)) continue;
    const siteId = text(order.siteId) || defaultSiteId;
    if (!sites.has(siteId)) continue;
    const owner = resolveOrderBusinessOwner(state, order);
    if (!owner || text(owner.id) !== text(account.id) || text(owner.username) !== text(account.username)) continue;
    const shipments = shipmentsFor(order.id);
    const createdAt = firstTime(order.createdAt, order.date);
    const fees = settlementFees(order, shipments, { includePending: true });
    const cash = overdueCash(order, shipments, fees, createdAt, now);
    const { stage, remaining, shipAt, completeAt } = fulfillment(order, shipments, createdAt, now);
    rows.push({
      orderId: order.id, orderNo: text(order.orderNo) || text(order.id), siteId,
      customer: (text(order.customerId) && customers.get(text(order.customerId))) || text(order.customerName) ||
        orderSourceLabel(order.source) || "未关联客户",
      createdDate: chinaDate(createdAt), stage, remaining,
      cash, shipAt, completeAt,
    });
  }
  return { asOf: now, rows };
}
