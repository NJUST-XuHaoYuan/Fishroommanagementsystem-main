import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { ui } from "./client.mjs";
import { calculateOrderFeeBreakdown, calculateOrderCommission } from "../../server/finance-utils.mjs";
import { normalizeOrderCareMemo } from "../../server/order-care-memo.mjs";
import { calculateMembershipOrderPoints } from "../../server/mini-membership-points.mjs";
import { planActualShippingFeeUpdate } from "../../server/shipment-actual-shipping-fee-rules.mjs";
import { orderCompletionFinancialCheck } from "../../server/order-completion-finance.mjs";
import { planPaymentProofSubmission, planPaymentProofReview, paymentProofReviewToken } from "../../server/payment-proof-rules.mjs";
import { orderReceivable, registeredOrderCashSummary, shippingSettlementSummary, planShippingRefund } from "../../server/shipping-settlement.mjs";

const { orderCashierEntries, orderCashierTotals, cashierEntryClaims } = await ui("orderCashier");
const { normalizedPositiveShippingFee, actualShippingFeePayload, canApplyActualShippingFeeResponse } = await ui("shipmentFee");
const time = "2026-12-15T13:15:00+08:00";
const account = { id: "operator", username: "operator", accessRole: "admin" };
const balance = (amount, id = "paid") => ({
  id, type: "balance", amount, time, verificationStatus: "verified", channel: "cash", account: "现金",
});
const sale = total => ({
  id: "sale", status: "pending", source: "私域线上", items: [{ stockItemId: "fish", price: total }],
  paymentChannel: "cash", paymentAccount: "现金", shippingFeeMode: "prepaid", shippingFee: 0,
  shippingSettlementTiming: "before_shipping", payments: [], paymentClaims: [],
});

// Generate cents, never decimals added in the oracle. Include destructive discounts on empty orders.
property("F01", "撤商品或报损后应收下限为零，包邮、到付、自提不收运费", ({ int, array, pick, bool }) => ({
  prices: array(int(0, 8), () => int(0, 50000)), packing: int(0, 1000), freight: int(0, 5000),
  discount: int(0, 150000), damage: int(0, 100000), pickup: bool(), mode: pick(["prepaid", "collect", "free"]),
}), ({ prices, packing, freight, discount, damage, pickup, mode }) => {
  const order = { ...sale(0), items: prices.map(price => ({ price: price / 100 })),
    packagingFee: packing / 100, discount: discount / 100, shippingFeeMode: mode,
    source: pickup ? "线下自提" : "私域线上" };
  const adjustments = { billableShippingFee: freight / 100, damageRefundAdjustment: damage / 100 };
  const charged = !pickup && mode === "prepaid" ? freight : 0;
  const subtotal = prices.reduce((a, b) => a + b, 0);
  const gross = subtotal + packing + charged;
  const fees = calculateOrderFeeBreakdown(order, adjustments);
  assert.equal(fees.itemSubtotal, subtotal / 100);
  assert.equal(fees.customerShippingFee, charged / 100);
  assert.equal(fees.calculatedReceivable, Math.max(0, gross - discount - damage) / 100);
  assert.equal(Math.round((fees.calculatedReceivable + fees.damageRefundAdjustment + fees.discount) * 100), gross);
  const voucherOnly = calculateOrderFeeBreakdown({ ...order, voucher: { amount: discount / 100 } }, adjustments);
  assert.equal(voucherOnly.calculatedReceivable, Math.max(0, Math.max(0, subtotal - discount) + packing + charged - damage) / 100);
}, [{ prices: [], packing: 0, freight: 0, discount: 4500, damage: 40500, mode: "free", pickup: false }]);

function proofWorkflow(order, amount, matchingPaymentId = "") {
  // The attachment registry checks the real draft TTL. Only creation time is wall-clock relative.
  const evidence = { id: "ppe_" + "a".repeat(32), size: 512, mime: "image/jpeg", orderId: order.id,
    uploaderPersonnelId: account.id, uploaderUsername: account.username, createdAt: new Date().toISOString(),
    sha256: "e".repeat(64) };
  const duplicateImage = "ppe_" + "b".repeat(32);
  const state = { orders: [order], shipments: [], personnel: [account],
    paymentEvidenceAttachments: [evidence, { ...evidence, id: duplicateImage }],
    systemSettings: { paymentMethods: [{ id: "cash", name: "现金", channel: "cash", account: "现金", enabled: true }] } };
  const options = { amountDue: amount, now: time, createId: () => "proof", createPaymentId: () => "new", state };
  const body = { amount, time, purpose: "order", paymentMethodId: "cash", evidenceIds: [evidence.id], matchingPaymentId };
  const submit = (o, fields) => planPaymentProofSubmission({ ...state, orders: [o] }, o, account, { ...body, ...fields }, options);
  return { submit, options, duplicateImage };
}

property("F02", "先收款后补图或先交凭证，重复核验仍只记一笔，图片只从有权查看的详情取", ({ int, bool }) => ({
  cents: int(1, 800000), bankFirst: bool(), explicit: bool(),
}), ({ cents, bankFirst, explicit }) => {
  const amount = cents / 100;
  const order = { ...sale(amount), payments: bankFirst ? [balance(amount)] : [] };
  const { submit, options, duplicateImage } = proofWorkflow(order, amount, bankFirst && explicit ? "paid" : "");
  assert.equal(orderCompletionFinancialCheck(order, amount).canComplete, false);
  assert.throws(() => submit(order, { evidenceIds: [] }), { code: "PAYMENT_PROOF_EVIDENCE_REQUIRED" });
  const pending = submit(order).order;
  assert.throws(() => submit(pending, { evidenceIds: [duplicateImage] }), { code: "PAYMENT_PROOF_DUPLICATE" });
  assert.equal(registeredOrderCashSummary(pending).recordedReceived, amount);
  assert.equal(orderCompletionFinancialCheck(pending, amount).canComplete, false);
  assert.throws(() => submit(pending), { code: "PAYMENT_PROOF_DUPLICATE" });
  const review = { claimId: "proof", expectedVersion: 1, decision: "approve", reviewToken: paymentProofReviewToken(pending) };
  const approve = (o, fields) => planPaymentProofReview(o, account, { ...review, ...fields }, options);
  assert.throws(() => approve(pending, { expectedVersion: 0 }), { code: "PAYMENT_PROOF_STALE" });
  if (bankFirst) assert.throws(() => approve(pending), { code: "PAYMENT_PROOF_EXISTING_PAYMENT_REQUIRED" });
  const link = bankFirst ? { existingPaymentId: "paid" } : {};
  const done = approve(pending, link).order;
  assert.deepEqual(approve(done, link).order, done);
  assert.deepEqual(done.payments.map(p => p.id), [bankFirst ? "paid" : "new"]);
  assert.equal(orderCompletionFinancialCheck(done, amount).canComplete, true);
  for (const current of [pending, done]) {
    const entries = orderCashierEntries(current);
    assert.equal(entries.length, 1);
    assert.equal(orderCashierTotals(entries).received, amount);
    assert.deepEqual(cashierEntryClaims(entries[0]), []);
    assert.deepEqual(cashierEntryClaims(entries[0], current.paymentClaims).map(c => c.id), ["proof"]);
  }
}, [{ cents: 170000, bankFirst: true, explicit: true }, { cents: 130000, bankFirst: false, explicit: false }]);

property("F03", "多笔实收凭流水区分，重复行和补图不加钱，冲突流水冻结退款", ({ array, int, bool }) => {
  const amount = int(1, 90000);
  return array(int(2, 9), () => bool() ? amount : int(1, 100000));
}, parts => {
  const payments = parts.map((amount, i) => balance(amount / 100, "p" + i));
  const total = parts.reduce((a, b) => a + b, 0) / 100;
  const paymentClaims = payments.map((p, i) => ({
    id: "c" + i, status: "pending", amount: p.amount, time, matchingPaymentId: p.id,
  }));
  const order = { payments, paymentClaims };
  const summary = registeredOrderCashSummary(order);
  assert.equal(summary.recordedReceived, total);
  assert.equal(summary.availableRefund, total);
  assert.equal(orderCashierEntries(order).length, parts.length);
  assert.equal(orderCashierTotals(orderCashierEntries(order)).received, total);
  assert.deepEqual(registeredOrderCashSummary({ payments: [...payments, ...payments].reverse(), paymentClaims }), summary);
  const conflict = registeredOrderCashSummary({ payments: [...payments, { ...payments[0], amount: payments[0].amount + 1 }] });
  assert.equal(conflict.availableRefund, 0);
  assert.equal(conflict.invalidRecordCount, 1);
}, [[169997, 3], [85000, 85000]]);

property("F04", "已完单售后退款不产生新欠款，已调减应收的部分不再扣第二遍", ({ int, bool }) => {
  const paid = int(1, 800000), refund = int(1, paid);
  return { paid, refund, adjusted: int(0, refund), pending: bool() };
}, ({ paid, refund, adjusted, pending }) => {
  const order = { ...sale(paid / 100), status: "completed", loyaltyCompletedAt: "2026-12-14T14:30:00+08:00",
    payments: [{ ...balance(paid / 100), proof: ["/uploads/photo.jpg"] },
      { id: "refund", type: "refund", amount: refund / 100, recordSource: "order", refundStage: "after_shipment",
        verificationStatus: pending ? "pending" : "verified", time }] };
  const shipments = [{ orderId: order.id, status: "damaged", damageResolution: "refund", damageRefundAmount: adjusted / 100 }];
  const due = orderReceivable(order, shipments);
  assert.equal(due.calculatedReceivable, (paid - refund) / 100);
  assert.equal(due.afterSalesRefundAdjustment, (refund - adjusted) / 100);
  assert.equal(registeredOrderCashSummary(order).netRecorded, due.calculatedReceivable);
  assert.equal(orderCompletionFinancialCheck(order, due.calculatedReceivable).canComplete, !pending);
}, [{ paid: 40500, refund: 40500, adjusted: 0, pending: false }, { paid: 40500, refund: 40500, adjusted: 40500, pending: false }]);

property("F05", "分批实际运费未齐不退，齐后多退少补，待核验退款即时占用可退额", ({ int, bool }) => ({
  goods: int(1, 900000), estimate: int(1, 9900), actual: int(0, 9900), pending: bool(),
}), ({ goods, estimate, actual, pending }) => {
  const order = { ...sale(goods / 100), shippingFee: estimate / 100, payments: [{
    ...balance((goods + estimate) / 100), shippingAmount: estimate / 100, verificationStatus: pending ? "pending" : "verified",
  }] };
  order.items.push({ stockItemId: "second", price: 0 });
  const summary = s => shippingSettlementSummary(order, s);
  const one = { orderId: order.id, id: "s1", status: "shipped", itemStockIds: ["fish"], actualShippingFee: 0 };
  const two = { ...one, id: "s2", itemStockIds: ["second"], actualShippingFee: actual / 100, actualShippingFeeRecordedAt: time };
  assert.equal(summary([one, two]).finalized, false);
  assert.equal(summary([two]).toRefund, 0);
  const shipments = [{ ...one, actualShippingFeeRecordedAt: time }, two];
  const done = summary(shipments);
  assert.equal(done.finalized, true);
  assert.equal(done.toCollect, Math.max(0, actual - estimate) / 100);
  assert.equal(done.toRefund, Math.max(0, estimate - actual) / 100);
  assert.equal(done.finalAmountDue, (goods + actual) / 100);
  assert.deepEqual(summary([...shipments].reverse()), done);
  const apply = (o, amount) => planShippingRefund(o, shipments, { amount }, { now: time, account, createId: () => "r" }).order;
  assert.throws(() => apply(order, done.toRefund + 0.01), { code: "SHIPPING_REFUND_EXCEEDS_AVAILABLE" });
  if (done.toRefund > 0) {
    const reserved = apply(order, done.toRefund);
    assert.equal(shippingSettlementSummary(reserved, shipments).toRefund, 0);
    assert.throws(() => apply(reserved, done.toRefund), { code: "SHIPPING_REFUND_EXCEEDS_AVAILABLE" });
  }
  const deferred = { ...order, shippingSettlementTiming: "after_shipping", payments: [] };
  assert.equal(shippingSettlementSummary(deferred).shippingDue, 0);
  assert.equal(shippingSettlementSummary(deferred, shipments).toCollect, actual / 100);
}, [{ goods: 5400, estimate: 5000, actual: 3400, pending: true },
  { goods: 170000, estimate: 7400, actual: 5800, pending: true }, { goods: 3, estimate: 1, actual: 0, pending: false }]);

property("F06", "分值精度保持，存在欠款、应退或分以下金额不能结单", ({ int }) => int(1, 9999998), n => {
  assert.equal(normalizedPositiveShippingFee((n / 100).toFixed(2)), n / 100);
  assert.equal(normalizedPositiveShippingFee(n / 100 + 0.001), null);
  const order = { payments: [{ ...balance(n / 100), proof: ["/uploads/receipt.png"] }] };
  for (const delta of [-1, 0, 1]) {
    const result = orderCompletionFinancialCheck(order, (n + delta) / 100);
    assert.equal(result.canComplete, delta === 0);
    assert.equal(result.refundDueAmount, delta < 0 ? 0.01 : 0);
    assert.equal(result.outstandingAmount, delta > 0 ? 0.01 : 0);
  }
  assert.equal(orderCompletionFinancialCheck(order, n / 100 + 0.001).canComplete, false);
}, [1, 3, 169999]);

property("F07", "任意鱼的 Care 自填费用、到期日、换新次数仅作助记", ({ int, pick }) => ({
  cents: int(0, 600000), used: int(0, 10), fee: int(0, 500000) / 100, expiresOn: pick(["2024-02-29", "2030-12-31"]),
}), ({ cents, ...terms }) => {
  const order = sale(cents / 100);
  const care = normalizeOrderCareMemo({ ...terms, arbitrary: true });
  assert.deepEqual(care, terms);
  const withCare = { ...order, items: order.items.map(item => ({ ...item, care })) };
  const facts = o => [orderReceivable(o), shippingSettlementSummary(o), calculateOrderCommission(o),
    calculateMembershipOrderPoints(o, [], { paid: cents / 100, customerShippingFee: 0 })];
  assert.deepEqual(facts(withCare), facts(order));
});

property("F08", "已有整笔收款再补拆分凭证不可超收，同额两笔须指定原流水，不能凭金额猜测",
  ({ int }) => {
    const total = int(2, 1000000);
    return [total, int(1, total - 1)];
  }, ([total, part]) => {
    const amount = total / 100;
    const order = { ...sale(amount), payments: [balance(amount)] };
    const { submit } = proofWorkflow(order, amount);
    for (const piece of [part, total - part]) {
      assert.throws(() => submit(order, { amount: piece / 100 }), { code: "PAYMENT_PROOF_OVERPAID" });
      assert.throws(() => submit(order, { amount: piece / 100, matchingPaymentId: "paid" }),
        { code: "PAYMENT_PROOF_PAYMENT_MISMATCH" });
    }
    const twin = { ...sale(amount * 2), payments: [balance(amount, "one"), balance(amount, "two")] };
    const request = proofWorkflow(twin, amount * 2).submit;
    assert.throws(() => request(twin, { amount }), { code: "PAYMENT_PROOF_PAYMENT_AMBIGUOUS" });
    const linked = request(twin, { amount, matchingPaymentId: "two" }).order;
    assert.equal(linked.paymentClaims[0].matchingPaymentId, "two");
    assert.equal(registeredOrderCashSummary(linked).recordedReceived, amount * 2);
  }, [[170000, 169997], [170000, 3], [2, 1]]);

property("F09", "实际运费只更新所选发货单，重复保存不重置催办时钟，同号、无权或过版须拒绝",
  ({ int }) => {
    const size = int(1, 60);
    return [size, int(0, size - 1), int(0, 60000)];
  }, ([size, selected, cents]) => {
    const amount = cents / 100;
    const order = { ...sale(100), status: "shipped", siteId: "nanjing", shippingSettlementVersion: 1 };
    const shipments = Array.from({ length: size }, (_, i) => ({
      id: "s" + i, orderId: order.id, siteId: order.siteId, shipMethod: "express", status: "shipped", actualShippingFee: 0,
    }));
    const state = { shipments, orders: [order] };
    const request = actualShippingFeePayload(shipments[selected], amount.toFixed(2), true);
    assert.equal(request.actualShippingFee, amount);
    assert.equal(request.expectedActualShippingFeeRecordedAt, "");
    assert(!canApplyActualShippingFeeResponse(shipments, request.shipmentId, 1, 2));
    assert(canApplyActualShippingFeeResponse(shipments, request.shipmentId, 2, 2));
    const run = overrides => planActualShippingFeeUpdate({ state, request, now: time, hasOrderUpdatePermission: true,
      visibleSiteIds: [order.siteId], ...overrides });
    const next = run({});
    assert.equal(next.updatedShipment.actualShippingFee, amount);
    assert.equal(next.updatedShipment.actualShippingFeeRecordedAt, time);
    for (const [i, row] of next.shipments.entries()) assert.equal(row, i === selected ? next.updatedShipment : shipments[i]);
    const saved = { state: { ...state, shipments: next.shipments }, now: "2026-12-16T10:00:00+08:00" };
    assert.throws(() => run(saved), { code: "ACTUAL_SHIPPING_FEE_CONFLICT" });
    const again = run({ ...saved, request: actualShippingFeePayload(next.updatedShipment, amount, true) });
    assert.deepEqual(again.shipments, next.shipments);
    assert.throws(() => run({ visibleSiteIds: ["jiangyin"] }), { code: "ORDER_SITE_FORBIDDEN" });
    assert.throws(() => run({ hasOrderUpdatePermission: false }), { code: "ORDER_UPDATE_FORBIDDEN" });
    assert.throws(() => run({ state: { ...state, shipments: [...shipments, { ...shipments[selected], siteId: "jiangyin" }] } }),
      { code: "SHIPMENT_ID_NOT_UNIQUE" });
  }, [[1, 0, 0], [2, 1, 3], [54, 33, 5800]]);
