import { receiptPaymentProofState } from "./order-completion-finance.mjs";
import { businessTime } from "./order-refund-rules.mjs";
import { hasShippingSettlement, registeredOrderCashEntries, registeredOrderCashSummary } from "./shipping-settlement.mjs";

const list = value => Array.isArray(value) ? value : [];
const cents = value => Math.round(Number(value ?? 0) * 100);
export const DAY = 86_400_000;

// Zone-less forms are China local time, snapshots and reviews may be ISO UTC.
export function firstTime(...values) {
  for (const value of values) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(value.trim())) continue;
    const at = businessTime(value);
    if (Number.isFinite(at)) return at;
  }
  return NaN;
}

// Use the cashier's current difference as the sole source of money. Use
// dated records only to age that difference. Older amounts clear first, so a
// partial upload cannot postpone an older balance, and today's new freight or
// damage refund on an old paid order doesn't immediately become overdue.
function agedBalance(order, shipments, fees, entries, balance, createdAt, cutoff) {
  const changes = [];
  function add(delta, ...dates) {
    if (!Number.isSafeInteger(delta) || Math.sign(delta) !== Math.sign(balance)) return;
    const at = firstTime(...dates);
    if (Number.isFinite(at) && (!Number.isFinite(createdAt) || at > createdAt)) {
      changes.push({ at, amount: Math.abs(delta) });
    }
  }

  const cashDelta = payment => (payment?.type === "refund" ? 1 : -1) * cents(payment?.amount);
  const replaced = new Set();
  const correctedClaims = new Map();
  // A correction replaces or retracts a ledger entry. Preserve the age of
  // the original amount and start only the difference on the correction date.
  for (const correction of list(order.paymentCorrections)) {
    const original = correction?.originalPayment;
    if (!original?.id) continue;
    if (!replaced.has(original.id)) add(cashDelta(original), original.refundOccurredAt, original.time);
    const replacement = correction.replacementPayment;
    if (replacement?.id) replaced.add(replacement.id);
    add(cashDelta(replacement) - cashDelta(original), correction.operatedAt);
    for (const id of list(correction.affectedClaimIds)) correctedClaims.set(id, correction.operatedAt);
  }
  for (const payment of entries.payments) {
    if (!replaced.has(payment.id)) add(cashDelta(payment), payment.refundOccurredAt, payment.time);
  }
  for (const claim of entries.pending) add(-cents(claim.amount), claim.submittedAt, claim.time);
  for (const claim of list(order.paymentClaims)) {
    if (claim?.status === "rejected" && !claim.matchingPaymentId && !claim.supplementOnly &&
        correctedClaims.get(claim.id) !== claim.reviewedAt) {
      add(cents(claim.amount), claim.reviewedAt);
    }
  }
  for (const change of list(order.salesAmountRevisions)) {
    if (change?.source !== "order_edit") continue;
    // Sales reporting preserves the original value on removal, whereas
    // restoring that fish creates a fresh receivable in the cashier.
    const restored = list(change.itemChanges).reduce((sum, item) =>
      sum + (item?.change === "restored" ? cents(item.beforePrice) : 0), 0);
    add(cents(change.delta) + restored, change.changedAt);
  }
  for (const event of list(order.orderItemHistory)) {
    if (event?.kind === "remove" || event?.kind === "return") {
      add(-list(event.items).reduce((sum, item) => sum + cents(item?.price), 0), event.time);
    }
  }
  const freight = [];
  for (const shipment of shipments) {
    if (shipment.status === "damaged" && shipment.damageResolution === "refund") {
      add(-cents(shipment.damageRefundAmount ?? shipment.damageAmount), shipment.damagedAt);
    }
    if (["outbound", "shipped", "delivered", "damaged"].includes(shipment.status) && shipment.shipMethod !== "pickup" &&
        (shipment.actualShippingFeeRecordedAt || Number(shipment.actualShippingFee) > 0)) {
      freight.push(shipment);
    }
  }
  if (fees.shippingFeeMode === "prepaid" && freight.length) {
    const dates = s => [s.actualShippingFeeRecordedAt, s.createdAt, s.shippedAt, s.shipDate];
    if (hasShippingSettlement(order) && order.shippingSettlementTiming === "after_shipping") {
      for (const s of freight) add(cents(s.actualShippingFee), ...dates(s));
    } else {
      const last = freight.sort((a, b) => firstTime(...dates(b)) - firstTime(...dates(a)))[0];
      add(cents(fees.billableShippingFee) - cents(order.shippingFee), ...dates(last));
    }
  }
  let remaining = Math.abs(balance);
  let overdue = 0;
  let since = Infinity;
  for (const change of changes.sort((a, b) => b.at - a.at)) {
    const amount = Math.min(remaining, change.amount);
    if (change.at < cutoff) {
      overdue += amount;
      since = change.at;
    }
    remaining -= amount;
    if (!remaining) break;
  }
  if (remaining && createdAt < cutoff) {
    overdue += remaining;
    since = createdAt;
  }
  return { since, overdue: overdue ? Math.sign(balance) * overdue : 0 };
}

export function overdueCash(order, shipments, fees, createdAt, now) {
  const cash = registeredOrderCashSummary(order);
  const entries = registeredOrderCashEntries(order);
  const balance = cents(fees.calculatedReceivable) - cents(cash.netRecorded);
  const cutoff = now - 2 * DAY;
  const aged = !cash.invalidRecordCount && balance && Number.isSafeInteger(balance)
    ? agedBalance(order, shipments, fees, entries, balance, createdAt, cutoff)
    : { since: Infinity, overdue: 0 };

  // A posted receipt missing its image needs a supplement, never another
  // charge. A submitted matching image awaiting finance is already handled.
  let missingCount = 0;
  let since = aged.since;
  for (const payment of entries.payments) {
    if (receiptPaymentProofState(order, payment) !== "missing") continue;
    let at = firstTime(payment.time);
    if (!Number.isFinite(at)) at = createdAt;
    for (const claim of list(order.paymentClaims)) {
      if (claim?.status === "rejected" && payment.id && claim.matchingPaymentId === payment.id) {
        const rejectedAt = firstTime(claim.reviewedAt);
        if (rejectedAt > at) at = rejectedAt;
      }
    }
    if (at < cutoff) {
      since = Math.min(since, at);
      missingCount += 1;
    }
  }
  return Number.isFinite(since) ? { since, balance: aged.overdue / 100, missingCount } : null;
}
