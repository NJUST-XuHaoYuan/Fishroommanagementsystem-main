import { isShippingRefund, registeredOrderCashEntries } from "./shipping-settlement.mjs";
import { effectiveOrderSalesAmount } from "./order-sales-snapshots.mjs";
import { refundPrecedesShipment, shipmentHasActuallyShipped } from "./order-refund-rules.mjs";

const array = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();

function money(value) {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0;
}

function recordedAmount(value) {
  if (value == null || text(value) === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? money(amount) : null;
}

export function dashboardDatePart(value) {
  const date = text(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

function comparableMoment(value) {
  const raw = text(value);
  if (!raw) return "";
  const normalized = raw.replace(" ", "T");
  return normalized.length === 10 ? `${normalized}T00:00:00` : normalized;
}

/** Statement matching must not move an order operation into another business day. */
export function dashboardPaymentRecordedAt(payment = {}) {
  const original = payment?.statementOriginal && typeof payment.statementOriginal === "object"
    ? payment.statementOriginal : null;
  return comparableMoment(original?.time || payment?.time);
}

export function unshippedRefundRecordedAt(payment = {}) {
  return comparableMoment(payment?.refundOccurredAt) || dashboardPaymentRecordedAt(payment);
}

export function shipmentFulfilledAt(shipment = {}) {
  if (!shipmentHasActuallyShipped(shipment)) return "";
  const candidates = shipment?.shipMethod === "pickup"
    ? [shipment.deliveredAt, shipment.shippedAt, shipment.outboundDate, shipment.createdAt, shipment.shipDate]
    : [shipment.shippedAt, shipment.deliveredAt, shipment.shipDate, shipment.outboundDate, shipment.createdAt];
  return candidates.map(comparableMoment).find(Boolean) ?? "";
}

export function dashboardRefundStage(payment = {}, orderShipments = []) {
  const snapshot = payment?.refundStage ?? payment?.statementOriginal?.refundStage;
  if (["before_shipment", "after_shipment"].includes(snapshot)) return { stage: snapshot, estimated: false };
  const refundAt = unshippedRefundRecordedAt(payment);
  const shippedByRefund = array(orderShipments).some(shipment => {
    if (!shipmentHasActuallyShipped(shipment)) return false;
    return !refundPrecedesShipment(refundAt, shipmentFulfilledAt(shipment));
  });
  return {
    stage: shippedByRefund ? "after_shipment" : "before_shipment",
    estimated: true,
  };
}

export function isUnshippedOrderRefund(payment = {}, orderShipments = []) {
  return payment?.type === "refund" && dashboardRefundStage(payment, orderShipments).stage === "before_shipment";
}

/** Both charts share revised sale totals; refunds, returns and freight reconciliation stay separate. */
export function dashboardOrderSaleAmount(order = {}) {
  return effectiveOrderSalesAmount(order);
}

function possibleReceiptMatch(claim, payment) {
  if (text(claim?.channel) && text(payment?.channel) && text(claim.channel) !== text(payment.channel)) return false;
  if (text(claim?.account) && text(payment?.account) && text(claim.account) !== text(payment.account)) return false;
  const claimTransaction = text(claim?.externalTransactionNo);
  const paymentTransaction = text(payment?.externalTransactionNo);
  if (claimTransaction && paymentTransaction) return claimTransaction === paymentTransaction;
  return money(claim?.amount) === money(payment?.amount) && Boolean(dashboardDatePart(claim?.time)) &&
    dashboardDatePart(claim?.time) === dashboardDatePart(dashboardPaymentRecordedAt(payment));
}

/** Use cashier entries for amounts. Only an unambiguous link can supply an earlier receipt date. */
export function dashboardOrderReceipts(order = {}, entries = registeredOrderCashEntries(order)) {
  const payments = entries.payments.filter(payment => payment.type !== "refund" && recordedAmount(payment.amount) > 0);
  const receipts = payments.map(payment => ({
    amount: money(payment.amount), time: dashboardPaymentRecordedAt(payment), possibleDuplicate: false,
  }));
  const pending = new Set(entries.pending);
  const linkedIndexes = new Set();
  const claimsByIndex = new Map();
  for (const claim of array(order.paymentClaims)) {
    if (!["pending", "approved"].includes(claim?.status) || pending.has(claim)) continue;
    const claimId = text(claim.id);
    const paymentIds = new Set([text(claim.paymentId), text(claim.matchingPaymentId)].filter(Boolean));
    const indexes = payments.flatMap((payment, index) =>
      paymentIds.has(text(payment.id)) || (claimId && claimId === text(payment.paymentProofClaimId)) ? [index] : []);
    if (!indexes.length) continue;
    const [index] = indexes;
    const linkedId = text(payments[index].paymentProofClaimId);
    if (indexes.length > 1 || paymentIds.size > 1 || (paymentIds.size && !paymentIds.has(text(payments[index].id))) ||
        (linkedId && linkedId !== claimId) || claimsByIndex.has(index)) {
      receipts[index].possibleDuplicate = true;
      receipts[index].possibleDuplicateDates = indexes.map(i => dashboardDatePart(receipts[i].time));
      continue;
    }
    claimsByIndex.set(index, claim);
  }
  for (const [index, claim] of claimsByIndex) {
    const receipt = receipts[index];
    if (receipt.possibleDuplicate) continue;
    linkedIndexes.add(index);
    // Attaching a proof later must not move an existing payment to the upload day.
    const claimTime = comparableMoment(claim.time);
    receipt.time = claim.supplementOnly || text(claim.matchingPaymentId)
      ? receipt.time || claimTime : claimTime || receipt.time;
  }
  for (const claim of pending) {
    if (!(recordedAmount(claim.amount) > 0)) continue;
    const possibleDuplicateDates = payments.flatMap((payment, index) =>
      !linkedIndexes.has(index) && possibleReceiptMatch(claim, payment) ? [dashboardDatePart(receipts[index].time)] : []);
    receipts.push({ amount: money(claim.amount), time: comparableMoment(claim.time),
      possibleDuplicate: possibleDuplicateDates.length > 0, possibleDuplicateDates });
  }
  return receipts;
}

export function shipmentDamagedAt(shipment = {}, order = {}) {
  if (text(shipment?.status) !== "damaged") return "";
  const refundTime = array(order?.payments)
    .filter(payment => payment?.type === "refund" && payment.verificationStatus !== "rejected" && !isShippingRefund(payment) && dashboardRefundStage(payment, [shipment]).stage === "after_shipment")
    .map(unshippedRefundRecordedAt).filter(Boolean).sort()[0];
  return comparableMoment(shipment?.damagedAt) || refundTime || comparableMoment(shipment?.deliveredAt) ||
    comparableMoment(shipment?.shippedAt) || comparableMoment(shipment?.shipDate) || comparableMoment(shipment?.createdAt);
}

function replacementEventAmount(event) {
  const total = recordedAmount(event?.replacementSaleAmount);
  if (total != null) return { amount: total, missingPriceCount: 0 };
  const replacements = array(event?.replacements);
  let amount = 0, missingPriceCount = replacements.length ? 0 : 1;
  for (const replacement of replacements) {
    const price = recordedAmount(replacement?.replacementSalePrice);
    if (price == null) missingPriceCount += 1;
    else amount += price;
  }
  return { amount: money(amount), missingPriceCount };
}

/** A shipment's append-only events replace, rather than add to, its current damage fields. */
export function dashboardReplacementEvents(shipment = {}, order = {}) {
  const events = array(shipment?.damageEvents);
  if (events.length) {
    const seen = new Set();
    return events.filter(event => {
      if (event?.resolution !== "reship") return false;
      const id = text(event?.id);
      if (id && seen.has(id)) return false;
      if (id) seen.add(id);
      return true;
    }).map(event => ({ time: comparableMoment(event?.time), ...replacementEventAmount(event) }));
  }
  if (shipment?.damageResolution !== "reship") return [];
  return [{ time: shipmentDamagedAt(shipment, order), ...replacementEventAmount({ replacements: shipment?.damageReplacements }) }];
}

/** Receivable reductions and original fish prices are not cash refunds or replacement value. */
export function shipmentDamageAmount(shipment = {}, order = {}) {
  return money(dashboardReplacementEvents(shipment, order).reduce((sum, event) => sum + event.amount, 0));
}

function warningCollector() {
  const warnings = {
    legacyOrderAmountCount: 0, possibleDuplicateReceiptCount: 0, estimatedRefundStageCount: 0,
    missingReplacementPriceCount: 0, unmatchedRefundCount: 0, correctedFulfillmentRefundCount: 0,
    details: { legacyOrderAmount: [], possibleDuplicateReceipt: [], estimatedRefundStage: [], missingReplacementPrice: [], unmatchedRefund: [], correctedFulfillmentRefund: [] },
  };
  const seen = new Map();
  return { warnings, add(kind, count, order) {
    if (count <= 0) return;
    warnings[`${kind}Count`] += count;
    const id = text(order?.id), orderNo = text(order?.orderNo), key = id || orderNo;
    if (!key) return;
    const keys = seen.get(kind) ?? new Set();
    if (!keys.has(key) && warnings.details[kind].length < 20) warnings.details[kind].push({ orderId: id, orderNo });
    keys.add(key); seen.set(kind, keys);
  } };
}

/**
 * Business registrations shared by server and browser, independent of finance verification and commissions.
 * @param {{dates?: string[], orders?: object[], shipments?: object[], shipmentsByOrderId?: Map<string, object[]>,
 *   isPlatformOrderSource?: (source?: string) => boolean, isOfflinePickupOrder?: (order: any, shipments: any[]) => boolean}} options
 */
export function buildDashboardSalesMetrics({
  dates = [], orders = [], shipments = [], shipmentsByOrderId,
  isPlatformOrderSource = () => false, isOfflinePickupOrder = () => false,
} = {}) {
  const buckets = new Map(array(dates).map(date => [date, {
    received: 0, unshippedRefund: 0, shippedRefund: 0, replacementAmount: 0, orderAmount: 0,
    platformAmount: 0, offlinePickupAmount: 0, privateDomainAmount: 0,
  }]));
  const { warnings, add } = warningCollector();
  const indexedShipments = shipmentsByOrderId ?? new Map();
  if (!shipmentsByOrderId) for (const shipment of array(shipments)) {
    const key = text(shipment?.orderId);
    const group = indexedShipments.get(key);
    if (group) group.push(shipment);
    else indexedShipments.set(key, [shipment]);
  }
  const orderById = new Map();
  for (const order of array(orders)) {
    const orderId = text(order?.id);
    orderById.set(orderId, order);
    const orderShipments = indexedShipments.get(orderId) ?? [];
    const hasCorrectedFulfillment = orderShipments.some(shipment => Boolean(shipment?.fulfillmentCorrection));
    const salesBucket = buckets.get(dashboardDatePart(order?.date));
    if (salesBucket) {
      const sale = dashboardOrderSaleAmount(order);
      salesBucket.orderAmount += sale.amount;
      if (isPlatformOrderSource(order?.source)) salesBucket.platformAmount += sale.amount;
      if (isOfflinePickupOrder(order, orderShipments)) salesBucket.offlinePickupAmount += sale.amount;
      if (text(order?.source) === "私域线上") salesBucket.privateDomainAmount += sale.amount;
      if (sale.legacy) add("legacyOrderAmount", 1, order);
    }
    const entries = registeredOrderCashEntries(order);
    const receipts = dashboardOrderReceipts(order, entries);
    for (const receipt of receipts) {
      const bucket = buckets.get(dashboardDatePart(receipt.time));
      if (bucket) bucket.received += receipt.amount;
      if (receipt.possibleDuplicate && (bucket || receipt.possibleDuplicateDates.some(date => buckets.has(date)))) {
        add("possibleDuplicateReceipt", 1, order);
      }
    }
    const refunds = entries.payments.filter(payment => payment?.type === "refund" && recordedAmount(payment?.amount) > 0)
      .map(payment => ({ time: unshippedRefundRecordedAt(payment), amount: money(payment.amount), ...dashboardRefundStage(payment, orderShipments) }));
    // Missing old receipt history is a warning, never a reason to erase a registered refund.
    let available = 0;
    const cashEvents = [...receipts.map(receipt => ({ ...receipt, refund: false })), ...refunds.map(refund => ({ ...refund, refund: true }))]
      .filter(event => dashboardDatePart(event.time))
      .sort((a, b) => a.time.localeCompare(b.time) || Number(a.refund) - Number(b.refund));
    for (const event of cashEvents) {
      if (!event.refund) { available += event.amount; continue; }
      const bucket = buckets.get(dashboardDatePart(event.time));
      if (bucket) {
        // Include the entire cash outflow, including freight-only and mixed refunds.
        bucket[event.stage === "before_shipment" ? "unshippedRefund" : "shippedRefund"] += event.amount;
        if (event.estimated) add("estimatedRefundStage", 1, order);
        // A later logistics correction must not silently rewrite a registered cash report.
        if (hasCorrectedFulfillment) add("correctedFulfillmentRefund", 1, order);
        if (event.amount - available > 0.005) add("unmatchedRefund", 1, order);
      }
      available -= event.amount;
    }
  }
  for (const shipment of array(shipments)) {
    const order = orderById.get(text(shipment?.orderId)) ?? { id: shipment?.orderId };
    for (const event of dashboardReplacementEvents(shipment, order)) {
      const bucket = buckets.get(dashboardDatePart(event.time));
      if (!bucket) continue;
      bucket.replacementAmount += event.amount;
      add("missingReplacementPrice", event.missingPriceCount, order);
    }
  }
  return {
    dailyFinanceData: array(dates).map(date => {
      const bucket = buckets.get(date);
      return { date, label: date.slice(5).replace("-", "/"),
        received: money(bucket.received), unshippedRefund: money(bucket.unshippedRefund),
        shippedRefund: money(bucket.shippedRefund), replacementAmount: money(bucket.replacementAmount),
        orderAmount: money(bucket.orderAmount), platformAmount: money(bucket.platformAmount),
        offlinePickupAmount: money(bucket.offlinePickupAmount), privateDomainAmount: money(bucket.privateDomainAmount),
        shippedDamage: money(bucket.shippedRefund + bucket.replacementAmount),
        refunded: money(bucket.unshippedRefund) };
    }),
    salesMetricWarnings: warnings,
  };
}

export function dashboardOrderAdjustmentTotals(orders = [], shipments = [], date = "") {
  const targetDate = dashboardDatePart(date);
  if (!targetDate) return { unshippedRefund: 0, shippedDamage: 0 };
  const point = buildDashboardSalesMetrics({ dates: [targetDate], orders, shipments }).dailyFinanceData[0];
  return { unshippedRefund: point.unshippedRefund, shippedDamage: point.shippedDamage };
}
