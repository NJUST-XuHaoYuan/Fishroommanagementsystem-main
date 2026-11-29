import { createHash } from "node:crypto";
import { originalOrderSalesAmount } from "./order-sales-snapshots.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const money = value => Math.round(Number(value || 0) * 100) / 100;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const chinaTime = value => Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text(value)) ? text(value) : `${text(value)}+08:00`);
const AFTERSALES_LOG = /退鱼|退商品|取消订单|删除订单|报损|补发|退货|退款|取消出库|更正履约/;

function hasShipmentAftersales(shipment) {
  return shipment.status === "damaged" || shipment.damageResolution || shipment.damagedAt ||
    list(shipment.damageEvents).length || list(shipment.damageReplacements).length ||
    list(shipment.damageItemStockIds).length || Number(shipment.damageAmount) || Number(shipment.damageRefundAmount) ||
    list(shipment.damageProof).length || shipment.fulfillmentCorrection || list(shipment.fulfillmentCorrectionHistory).length;
}

/** Read-only plan. A missing old price must never be fabricated from current receivables.
 * The caller must back up the affected data and compare contextHash under its write
 * lock before applying repairOrderSalesAmount. This module never changes state.
 */
export function buildOrderSalesHistoryRepairPlan(state = {}) {
  const orders = list(state.orders), shipments = list(state.shipments);
  const history = list(state.stockStatusHistory), logs = list(state.operationLogs);
  const idCounts = new Map(), noCounts = new Map();
  for (const order of orders) {
    idCounts.set(text(order.id), (idCounts.get(text(order.id)) || 0) + 1);
    noCounts.set(text(order.orderNo), (noCounts.get(text(order.orderNo)) || 0) + 1);
  }
  const mismatches = [];
  for (const order of orders) {
    if (order.salesAmountCurrent || list(order.salesAmountRevisions).length) continue;
    const snapshot = order.salesAmountSnapshot;
    if (!snapshot || snapshot.amount == null || text(snapshot.amount) === "" ||
        !Number.isFinite(Number(snapshot.amount)) || Number(snapshot.amount) < 0) continue;
    const proposedAmount = originalOrderSalesAmount(order);
    if (money(snapshot.amount) === proposedAmount) continue;
    const orderId = text(order.id), orderNo = text(order.orderNo), marker = `「${orderNo}」`;
    const relatedLogs = logs.filter(log => orderNo && text(log.detail).includes(marker));
    const edits = relatedLogs.filter(log => text(log.module) === "订单管理" &&
      text(log.action) === "修改记录" && text(log.detail).startsWith(`修改订单${marker}`));
    const releases = history.filter(record => record.eventType === "order_release" &&
      (text(record.orderId) === orderId || text(record.orderNo) === orderNo));
    const relatedShipments = shipments.filter(shipment => text(shipment.orderId) === orderId);
    const refunds = list(order.payments).filter(payment => payment.type === "refund");
    const reasons = [];
    if (!orderId || !orderNo || idCounts.get(orderId) !== 1 || noCounts.get(orderNo) !== 1) reasons.push("ambiguous_order_identity");
    if (order.salesAmountReview) reasons.push("has_sales_review");
    if (snapshot.source !== "created") reasons.push("legacy_snapshot");
    if (!edits.length) reasons.push("no_retained_edit_log");
    const capturedMs = chinaTime(snapshot.capturedAt);
    if (!Number.isFinite(capturedMs) || !edits.some(log => Date.parse(log.time) >= capturedMs)) reasons.push("no_edit_after_snapshot");
    if (["cancelled", "damaged"].includes(order.status)) reasons.push("aftersales_status");
    if (releases.length) reasons.push("released_fish");
    if (refunds.length) reasons.push("refund_payment");
    if (relatedShipments.some(hasShipmentAftersales)) reasons.push("shipment_aftersales_or_correction");
    if (relatedLogs.some(log => AFTERSALES_LOG.test(text(log.detail)))) reasons.push("aftersales_log");
    const items = list(order.items), itemIds = items.map(item => text(item.stockItemId));
    if (items.some(item => item.inventoryRemovedAt)) reasons.push("inventory_removed");
    if (!items.length) reasons.push("no_items");
    if (itemIds.some(id => !id) || new Set(itemIds).size !== itemIds.length ||
        items.some(item => !Number.isFinite(Number(item.price)) || Number(item.price) < 0)) reasons.push("invalid_item_basis");
    mismatches.push({
      orderId, orderNo, date: text(order.date), siteId: text(order.siteId),
      beforeAmount: money(snapshot.amount), proposedAmount, delta: money(proposedAmount - Number(snapshot.amount)),
      reasons, orderHash: hash(order), contextHash: hash({ order, shipments: relatedShipments, releases, logs: relatedLogs }),
      evidence: {
        originalSnapshot: snapshot, hasEditAfterSnapshot: Number.isFinite(capturedMs) && edits.some(log => Date.parse(log.time) >= capturedMs),
        editLogIds: edits.map(log => text(log.id)), editTimes: edits.map(log => text(log.time)),
        releaseIds: releases.map(record => text(record.id)), shipmentIds: relatedShipments.map(shipment => text(shipment.id)),
        itemCount: items.length, noAftersalesEvidence: !reasons.some(reason => ["aftersales_status", "released_fish", "refund_payment", "shipment_aftersales_or_correction", "aftersales_log", "inventory_removed"].includes(reason)),
      },
    });
  }
  const candidates = mismatches.filter(item => !item.reasons.length);
  const deferred = mismatches.filter(item => item.reasons.length);
  const reviewCandidates = deferred.filter(entry => entry.evidence.originalSnapshot.source === "created" &&
    entry.evidence.hasEditAfterSnapshot && !entry.reasons.includes("has_sales_review")).map(entry => ({ ...entry,
      reason: "历史订单曾修改商品或价格，同时存在售后或资料缺口；暂沿用原成交快照，需核对成交金额。",
      evidenceHash: entry.contextHash,
    }));
  const summarize = entries => ({ count: entries.length,
    beforeAmount: money(entries.reduce((sum, entry) => sum + entry.beforeAmount, 0)),
    proposedAmount: money(entries.reduce((sum, entry) => sum + entry.proposedAmount, 0)),
    delta: money(entries.reduce((sum, entry) => sum + entry.delta, 0)),
  });
  return { version: 1, candidates, deferred, reviewCandidates, summary: {
    totalOrders: orders.length, reviewCandidateCount: reviewCandidates.length, mismatches: summarize(mismatches), candidates: summarize(candidates), deferred: summarize(deferred),
  } };
}
