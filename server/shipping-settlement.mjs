import { calculateOrderFeeBreakdown } from "./order-receivable.mjs";
import { businessTime } from "./order-refund-rules.mjs";
import { refundMetadataForOrder } from "./order-sales-snapshots.mjs";

// Browser-safe money and status rules shared by the order screen and API.
const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const money = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
const positive = value => Math.max(0, money(value));
const verified = payment => payment?.verificationStatus == null || payment.verificationStatus === "" || payment.verificationStatus === "verified";
const validPayment = payment => payment?.verificationStatus !== "rejected";
const timingValues = new Set(["before_shipping", "after_shipping"]);
const activeStatuses = new Set(["outbound", "shipped", "delivered", "damaged"]);
const fail = (message, code = "SHIPPING_SETTLEMENT_INVALID", statusCode = 409) => { throw Object.assign(new Error(message), { code, statusCode }); };

export function hasShippingSettlement(order = {}) {
  return timingValues.has(order.shippingSettlementTiming) && order.shippingFeeMode !== "collect" && order.shippingFeeMode !== "free" && !["线下", "线下自提"].includes(text(order.source));
}
export function isShippingRefund(payment = {}) {
  return payment.type === "refund" && (payment.refundCategory === "shipping_fee" || payment.statementOriginal?.refundCategory === "shipping_fee");
}
export function paymentShippingAmount(payment = {}) {
  if (isShippingRefund(payment) || payment.type === "shipping_fee") return positive(payment.amount);
  return Math.min(positive(payment.amount), positive(payment.shippingAmount));
}
/** Shared cashier and dashboard ledger. A proof attached to an existing payment is not new cash. */
export function registeredOrderCashEntries(order, excludeClaimId = "") {
  let invalidRecordCount = 0;
  const unique = (records, fingerprint) => {
    const seen = new Map();
    return records.filter(record => {
      if (!record || typeof record !== "object") { invalidRecordCount += 1; return false; }
      const id = text(record.id);
      if (!id) return true; // Legacy rows without an ID cannot safely be merged by amount.
      const value = fingerprint(record);
      if (seen.has(id)) { if (seen.get(id) !== value) invalidRecordCount += 1; return false; }
      seen.set(id, value); return true;
    });
  };
  const payments = unique(list(order.payments).filter(validPayment), payment => JSON.stringify([
    payment.type, payment.amount, payment.shippingAmount, payment.refundCategory, payment.verificationStatus,
    payment.paymentProofClaimId, payment.channel, payment.account,
  ]));
  const receipts = payments.filter(payment => payment.type !== "refund");
  const linkedClaimIds = new Set(receipts.map(payment => text(payment.paymentProofClaimId)).filter(Boolean));
  const linkedPaymentIds = new Set(receipts.map(payment => text(payment.id)).filter(Boolean));
  const pending = unique(list(order.paymentClaims).filter(claim => claim?.status === "pending" && claim.id !== excludeClaimId &&
    !linkedClaimIds.has(text(claim.id)) && !linkedPaymentIds.has(text(claim.paymentId)) && !linkedPaymentIds.has(text(claim.matchingPaymentId))),
    claim => JSON.stringify([claim.amount, claim.purpose, claim.shippingAmount, claim.paymentId, claim.matchingPaymentId, claim.channel, claim.account]));
  for (const record of [...payments, ...pending]) {
    const amount = Number(record.amount);
    if (record.amount == null || record.amount === "" || typeof record.amount === "boolean" || !Number.isFinite(amount) || amount < 0 ||
        !Number.isSafeInteger(Math.round(amount * 100)) || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) invalidRecordCount += 1;
    if (record.shippingAmount != null && (!Number.isFinite(Number(record.shippingAmount)) || Number(record.shippingAmount) < 0 || Number(record.shippingAmount) > amount)) invalidRecordCount += 1;
  }
  return { payments, pending, invalidRecordCount };
}

/** Business cash declarations, independently from later financial verification. */
export function registeredOrderCashSummary(order = {}) {
  const { payments, pending, invalidRecordCount } = registeredOrderCashEntries(order);
  const receipts = payments.filter(payment => payment.type !== "refund");
  const refunds = payments.filter(payment => payment.type === "refund");
  const amount = record => Number.isFinite(Number(record.amount)) && Number(record.amount) >= 0 ? Math.round(Number(record.amount) * 100) : 0;
  const sum = records => records.reduce((total, record) => total + amount(record), 0) / 100;
  const pendingProofAmount = sum(pending);
  const recordedReceived = money(sum(receipts) + pendingProofAmount);
  const recordedRefunded = sum(refunds);
  const netRecorded = money(recordedReceived - recordedRefunded);
  return {
    recordedReceived, recordedRefunded, netRecorded, availableRefund: invalidRecordCount ? 0 : positive(netRecorded),
    verifiedReceived: sum(receipts.filter(verified)), verifiedRefunded: sum(refunds.filter(verified)),
    pendingReceiptAmount: sum(receipts.filter(payment => !verified(payment))), pendingProofAmount,
    pendingRefundAmount: sum(refunds.filter(payment => !verified(payment))),
    pendingReceiptCount: receipts.filter(payment => !verified(payment)).length, pendingProofCount: pending.length,
    pendingRefundCount: refunds.filter(payment => !verified(payment)).length, invalidRecordCount,
  };
}

// A refund made after settlement reduces what the customer owes. Keep the
// original sale and cash ledger intact. Freight and damage already reflected
// in originalDue must not lower the receivable a second time.
export function afterSalesRefundAdjustment(order = {}, originalDue = 0, includePending = false) {
  if (order.status !== "completed" || !(originalDue > 0) || !Number.isFinite(originalDue)) return 0;
  const { payments, invalidRecordCount } = registeredOrderCashEntries(order);
  if (invalidRecordCount) return 0;
  const completedAt = businessTime(order.loyaltyCompletedAt);
  let received = 0, refunded = 0, eligible = 0;
  for (const payment of payments) {
    const cents = Math.round(Number(payment.amount) * 100);
    if (payment.type !== "refund") {
      if (verified(payment)) received += cents;
      continue;
    }
    if (!verified(payment) && !(includePending && payment.verificationStatus === "pending")) continue;
    refunded += cents;
    if (payment.recordSource !== "order" || payment.refundStage !== "after_shipment" || isShippingRefund(payment)) continue;
    if (order.loyaltyCompletedAt && !(businessTime(payment.refundOccurredAt || payment.time) >= completedAt)) continue;
    eligible += cents;
  }
  const due = Math.round(originalDue * 100);
  if (received < due || refunded > received) return 0;
  return Math.max(0, Math.min(eligible, due - (received - refunded))) / 100;
}

// Same damage adjustment as the final order receivable. Legacy damage records
// without an explicit amount use verified non-freight refunds as their value.
function damageReceivableAdjustment(order, shipments) {
  const related = list(shipments).filter(shipment => text(shipment.orderId) === text(order.id) && shipment.status === "damaged" && shipment.damageResolution === "refund");
  const explicit = related.reduce((sum, shipment) => sum + Number(shipment.damageRefundAmount ?? 0), 0);
  if (explicit > 0.005) return money(explicit);
  return related.some(shipment => shipment.damageRefundAmount == null)
    ? money(list(order.payments).filter(payment => payment.type === "refund" && !isShippingRefund(payment) && verified(payment)).reduce((sum, payment) => sum + Number(payment.amount ?? 0), 0)) : 0;
}

// The order screen reserves pending refunds. Financial settlement only
// recognizes verified refunds and keeps separate platform settlement rules.
/**
 * @param {object} order
 * @param {object[]} shipments
 * @param {{billableShippingFee?: number, includePending?: boolean, hasPlatformSettlement?: boolean}} [options]
 */
export function orderReceivable(order = {}, shipments = [], { billableShippingFee, includePending = true, hasPlatformSettlement = false } = {}) {
  const fees = calculateOrderFeeBreakdown(order, {
    billableShippingFee,
    damageRefundAdjustment: damageReceivableAdjustment(order, shipments),
  });
  const adjustment = hasPlatformSettlement ? 0 : afterSalesRefundAdjustment(order, fees.calculatedReceivable, includePending);
  return { ...fees, afterSalesRefundAdjustment: adjustment, calculatedReceivable: positive(fees.calculatedReceivable - adjustment) };
}

export function shippingSettlementSummary(order = {}, shipments = [], finalAmountDue) {
  const enabled = hasShippingSettlement(order);
  const customerPaysShipping = !["collect", "free"].includes(order.shippingFeeMode) && !["线下", "线下自提"].includes(text(order.source));
  const active = list(shipments).filter(shipment => text(shipment.orderId) === text(order.id) && activeStatuses.has(shipment.status));
  const express = active.filter(shipment => shipment.shipMethod !== "pickup");
  const known = shipment => Number.isFinite(Number(shipment.actualShippingFee)) && Number(shipment.actualShippingFee) >= 0 &&
    (Number(shipment.actualShippingFee) > 0 || Boolean(text(shipment.actualShippingFeeRecordedAt)));
  const pendingShipmentCount = express.filter(shipment => !known(shipment)).length;
  const actualFee = money(express.filter(known).reduce((sum, shipment) => sum + Number(shipment.actualShippingFee), 0));
  const shippedIds = new Set(active.flatMap(shipment => list(shipment.itemStockIds)).map(text));
  const remainingItems = list(order.items).filter(item => !item.inventoryRemovedAt && !shippedIds.has(text(item.stockItemId)));
  const finalized = active.length > 0 && remainingItems.length === 0 && pendingShipmentCount === 0;
  const estimatedFee = positive(order.shippingFee);
  const shippingDue = !customerPaysShipping || order.status === "cancelled" ? 0 : enabled && order.shippingSettlementTiming === "after_shipping" ? actualFee :
    enabled ? finalized ? actualFee : estimatedFee : active.length > 0 && pendingShipmentCount === 0 ? actualFee : estimatedFee;
  const goodsDue = order.voucher
    ? calculateOrderFeeBreakdown(order, { billableShippingFee: 0 }).calculatedReceivable
    : positive(list(order.items).reduce((sum, item) => sum + Number(item.price || 0), 0) - Number(order.discount || 0) + Number(order.packagingFee || 0));
  const { payments, pending } = registeredOrderCashEntries(order);
  const receipts = payments.filter(payment => payment.type !== "refund");
  const refunds = payments.filter(payment => payment.type === "refund");
  const pendingProofShipping = money(pending.reduce((sum, claim) => sum + (claim.purpose === "shipping_fee" ? positive(claim.amount) : positive(claim.shippingAmount)), 0));
  const paymentShippingReceived = money(receipts.reduce((sum, payment) => sum + paymentShippingAmount(payment), 0));
  const verifiedShippingReceived = money(receipts.filter(verified).reduce((sum, payment) => sum + paymentShippingAmount(payment), 0));
  const recordedShippingReceived = money(paymentShippingReceived + pendingProofShipping);
  const shippingRefunded = money(refunds.reduce((sum, payment) => sum + paymentShippingAmount(payment), 0));
  const verifiedShippingRefunded = money(refunds.filter(verified).reduce((sum, payment) => sum + paymentShippingAmount(payment), 0));
  const pendingRefundAmount = positive(shippingRefunded - verifiedShippingRefunded);
  const pendingShipping = money(pendingProofShipping + paymentShippingReceived - verifiedShippingReceived);
  const finalReceivable = finalAmountDue === undefined
    ? orderReceivable(order, active, { billableShippingFee: shippingDue }).calculatedReceivable
    : Number(finalAmountDue);
  // A residual discount can cover some or all freight after the last fish
  // is removed. Keep shippingDue as the carrier charge, without asking for
  // more freight from the customer than the adjusted order is worth.
  const collectibleFreight = Number.isFinite(finalReceivable) ? Math.min(shippingDue, positive(finalReceivable)) : shippingDue;
  const toCollect = order.status === "cancelled" ? 0 : positive(collectibleFreight - recordedShippingReceived + shippingRefunded);
  const cash = registeredOrderCashSummary(order);
  const verifiedOrderReceived = cash.verifiedReceived;
  const registeredOrderReceived = cash.recordedReceived;
  const registeredOrderRefunded = cash.recordedRefunded;
  // Every registered refund reserves cash immediately, including ordinary
  // merchandise refunds which intentionally retain their original category.
  const orderRefundableAmount = !cash.invalidRecordCount && [finalReceivable, registeredOrderReceived, registeredOrderRefunded].every(Number.isFinite) && finalReceivable >= 0
    ? positive(registeredOrderReceived - registeredOrderRefunded - finalReceivable) : 0;
  const toRefund = finalized && order.status !== "cancelled" && !cash.invalidRecordCount
    ? Math.min(positive(recordedShippingReceived - shippingRefunded - shippingDue), orderRefundableAmount) : 0;
  const status = !customerPaysShipping || order.status === "cancelled" ? "not_applicable" : !enabled ? "legacy" : toRefund > 0 ? "to_refund" :
    toCollect > 0 ? "to_collect" : pendingShipping > 0 || pendingRefundAmount > 0 ? "proof_pending" : !finalized ? "pending_fee" : "settled";
  return { enabled, timing: enabled ? order.shippingSettlementTiming : null, customerPaysShipping, estimatedFee, actualFee, pendingShipmentCount,
    finalized, shippingDue, goodsDue, paymentShippingReceived, recordedShippingReceived, verifiedShippingReceived, pendingProofShipping,
    pendingShipping, shippingRefunded, verifiedShippingRefunded, pendingRefundAmount, finalAmountDue: finalReceivable,
    verifiedOrderReceived, registeredOrderReceived, registeredOrderRefunded, orderRefundableAmount, toCollect, toRefund, status };
}

export function allocateShippingProof(order = {}, shipments = [], amount = 0, purpose = "order", excludeClaimId = "") {
  const summary = shippingSettlementSummary(order, shipments);
  const paid = positive(amount);
  if (!summary.enabled) return { purpose: "order", shippingAmount: 0, goodsAmount: paid };
  if (purpose === "shipping_fee") return { purpose, shippingAmount: paid, goodsAmount: 0 };
  const { payments, pending } = registeredOrderCashEntries(order, excludeClaimId);
  const paidGoods = payments.reduce((sum, payment) => sum + (payment.type === "refund"
    ? -(positive(payment.amount) - paymentShippingAmount(payment))
    : positive(payment.amount) - paymentShippingAmount(payment)), 0) +
    pending.reduce((sum, claim) => sum + (claim.purpose === "shipping_fee" ? 0 : positive(claim.amount) - positive(claim.shippingAmount)), 0);
  const goodsAmount = Math.min(paid, positive(summary.goodsDue - paidGoods));
  return { purpose: "order", shippingAmount: money(paid - goodsAmount), goodsAmount };
}

export function planShippingRefund(order, shipments, body, { now, account, createId, methodSnapshot = {}, finalAmountDue }) {
  const summary = shippingSettlementSummary(order, shipments, finalAmountDue);
  if (!summary.enabled || order.status === "cancelled") fail("当前订单不支持运费差额退款", "SHIPPING_REFUND_UNAVAILABLE");
  if (!summary.finalized) fail("请先完成全部商品出库并确认各发货单实际运费，再退还运费差额", "SHIPPING_REFUND_NOT_FINAL");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) fail("退款金额必须为正数且最多两位小数", "SHIPPING_REFUND_AMOUNT", 400);
  if (amount - summary.toRefund > 0.005) fail(`当前可登记运费差额退款为 ¥${summary.toRefund.toFixed(2)}，请核对已登记收款、实际运费及已有退款记录`, "SHIPPING_REFUND_EXCEEDS_AVAILABLE");
  const time = text(body.time || now);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(time) || !Number.isFinite(Date.parse(time))) fail("请填写有效退款时间", "SHIPPING_REFUND_TIME", 400);
  const payment = { id: createId(), type: "refund", refundCategory: "shipping_fee", shippingAmount: money(amount), amount: money(amount), time,
    ...methodSnapshot, verificationStatus: "pending", recordSource: "order", recordedBy: account.username,
    notes: text(body.reason || body.notes).slice(0, 1000), proof: list(body.proof),
    ...refundMetadataForOrder(order, shipments, { time, stockItemIds: [] }) };
  return { payment, summary, order: { ...order, payments: [...list(order.payments), payment] } };
}

export function validateShippingReceipt(order, shipments, amount, purpose = "order", excludeClaimId = "") {
  if (!hasShippingSettlement(order)) return null;
  if (!["order", "shipping_fee"].includes(purpose)) fail("请选择有效收款用途", "PAYMENT_PROOF_PURPOSE", 400);
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) fail("收款金额必须为正数且最多两位小数", "PAYMENT_PROOF_AMOUNT", 400);
  const context = excludeClaimId ? { ...order, paymentClaims: list(order.paymentClaims).filter(claim => claim.id !== excludeClaimId) } : order;
  const summary = shippingSettlementSummary(context, shipments);
  const allocation = allocateShippingProof(context, shipments, amount, purpose);
  if (allocation.shippingAmount - summary.toCollect > 0.005) fail("本次金额超过当前货款及运费待收，请核对已有收款和待核验凭证", "PAYMENT_PROOF_SHIPPING_OVERPAID");
  return { ...allocation, shippingDueAtSubmission: summary.shippingDue };
}


export function validateOrderRefundAllocation(order, amount) {
  if (!hasShippingSettlement(order)) return null;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) fail("退款金额必须为正数且最多两位小数", "ORDER_REFUND_AMOUNT", 400);
  const { payments, pending } = registeredOrderCashEntries(order);
  const receipts = payments.filter(payment => payment.type !== "refund");
  const refunds = payments.filter(payment => payment.type === "refund");
  const claimShipping = claim => claim.purpose === "shipping_fee" ? positive(claim.amount) : Math.min(positive(claim.amount), positive(claim.shippingAmount));
  const cash = registeredOrderCashSummary(order);
  const goodsAvailable = positive(receipts.reduce((sum, payment) => sum + positive(payment.amount) - paymentShippingAmount(payment), 0) +
    pending.reduce((sum, claim) => sum + positive(claim.amount) - claimShipping(claim), 0) - refunds.reduce((sum, payment) => sum + positive(payment.amount) - paymentShippingAmount(payment), 0));
  if (cash.invalidRecordCount || amount - cash.availableRefund > 0.005) fail("退款金额超过有效已登记收款扣除全部已登记退款后的余额", "ORDER_REFUND_EXCEEDS_RECORDED");
  const goodsAmount = Math.min(amount, goodsAvailable);
  return { shippingAmount: money(amount - goodsAmount), goodsAmount: money(goodsAmount) };
}
