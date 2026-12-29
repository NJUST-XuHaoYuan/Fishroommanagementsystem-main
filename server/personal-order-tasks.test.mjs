import assert from "node:assert/strict";
import test from "node:test";
import { personalOrderTasks } from "./personal-order-tasks.mjs";
import { orderReceivable, shippingSettlementSummary } from "./shipping-settlement.mjs";

const me = { id: "self", username: "owner", name: "小陈", accessRole: "staff", accountEnabled: true };
const now = Date.parse("2026-12-29T12:00:00+08:00");
const old = "2026-12-02T10:00:00";
const recent = "2026-12-29T07:00:00";
const item = { stockItemId: "fish", price: 100 };
const order = { id: "o1", orderNo: "SO-T1", createdAt: old, contactPersonnelId: me.id, status: "pending",
  items: [item], shippingFeeMode: "collect", payments: [] };
const sent = { orderId: "o1", status: "shipped", shippedAt: "2026-12-24T12:00:00", itemStockIds: ["fish"] };
const paid = { id: "p", time: old, amount: 100, type: "balance", proof: ["/uploads/photo.jpg"] };
const image = { id: "ppe_" + "a".repeat(32), mime: "image/jpeg", size: 987 };
const settlementFees = (o, shipments) => orderReceivable(o, shipments, { billableShippingFee: shippingSettlementSummary(o, shipments).shippingDue });
const options = { visibleSiteIds: ["nanjing"], defaultSiteId: "nanjing", now, settlementFees };
const row = (changes = {}, shipments = [], at = now) =>
  personalOrderTasks({ personnel: [me], orders: [{ ...order, ...changes }], shipments }, me, { ...options, now: at }).rows[0];

test("self-only including admins, stored ownership, exact legacy match, sites, cancellation and completion", () => {
  const admin = { ...me, accessRole: "admin" };
  const state = { personnel: [admin, { id: "other", username: "owner2", name: "小张" }], orders: [
    order, { ...order, id: "legacy", contactPersonnelId: null, contactPerson: "小陈" },
    { ...order, id: "transferring", contactPersonnelId: "other", contactPerson: me.name, ownerAssignment: { recipientId: me.id } },
    { ...order, id: "other-site", siteId: "jiangyin" }, { ...order, id: "old", status: "completed" },
    { ...order, id: "closed", status: "cancelled" }, { ...order, id: "damaged", status: "damaged" },
  ] };
  const ids = () => personalOrderTasks(state, admin, options).rows.map(o => o.orderId);
  assert.deepEqual(ids(), ["o1", "legacy", "damaged"]);
  state.personnel.push({ id: "resigned", username: "old", name: "小陈", employmentStatus: "resigned" });
  assert.deepEqual(ids(), ["o1", "damaged"]);
  state.personnel[0].accountEnabled = false;
  assert.deepEqual(ids(), []);
});

test("strict 48h cash and inclusive 7-day dispatch cutoffs use actual creation in China, not planned ship or order date", () => {
  const two = { createdAt: "2026-12-27 12:00:00", date: "2020-01-01" };
  assert.equal(row(two).cash, null);
  assert.equal(row(two, [], now + 1).cash.balance, 100);
  const week = { createdAt: "2026-12-22T04:00:00Z", plannedShipDate: "2027-01-09" };
  assert.equal(row(week, [], now - 1).shipAt, null);
  assert.equal(row(week).shipAt, Date.parse(week.createdAt));
  assert.equal(row(week).cash.balance, 100);
  assert.ok(row({ createdAt: "", date: "2026-12-22" }).shipAt);
  assert.equal(row({ createdAt: "invalid", date: "" }).shipAt, null);
  assert.equal(row({ createdAt: "invalid", date: "" }).cash, null);
  assert.equal(row({ items: [{ ...item, inventoryRemovedAt: old }] }).shipAt, null);
  assert.equal(row({ items: [] }).shipAt, null);
});

test("empty returned orders remain findable for cash without dispatch or completion demands", () => {
  const removed = { items: [], orderItemHistory: [{ kind: "remove", time: old, items: [item] }] };
  assert.equal(row(removed).stage, "商品已移除");
  const returned = row({ items: [], payments: [paid], orderItemHistory: [{ kind: "return", time: old, items: [item] }] }, [sent]);
  assert.equal(returned.stage, "商品已退完");
  assert.equal(returned.cash.balance, -100);
  assert.equal(returned.shipAt, null);
  assert.equal(returned.completeAt, null);
});

test("pending proof and finance review are not unsubmitted. Missing receipt images only prompt for a supplement", () => {
  const claim = { id: "c1", amount: 100, submittedAt: old, status: "pending", evidenceAttachments: [image] };
  assert.equal(row({ paymentClaims: [claim] }).cash, null);
  assert.equal(row({ payments: [{ ...paid, verificationStatus: "pending" }] }).cash, null);
  assert.equal(row({ payments: [{ ...paid, amount: 10, time: recent }] }).cash.balance, 90);
  const legacy = { ...paid, proof: [] };
  assert.deepEqual(row({ payments: [legacy] }).cash, { since: Date.parse(old + "+08:00"), balance: 0, missingCount: 1 });
  assert.equal(row({ payments: [legacy], paymentClaims: [{ ...claim, matchingPaymentId: "p" }] }).cash, null);
  assert.equal(row({ payments: [legacy], paymentClaims: [{ ...claim, paymentId: "p", status: "approved" }] }).cash, null);
  assert.equal(row({ paymentClaims: [{ ...claim, status: "rejected", reviewedAt: recent }] }).cash, null);
  assert.equal(row({ paymentClaims: [{ ...claim, status: "rejected", reviewedAt: old }] }).cash.balance, 100);
  assert.equal(row({ payments: [{ ...paid, type: "balance", proof: [], verificationStatus: "verified",
    storedValueRequestId: "10001000-1234-4321-1234-123456789123", id: "sv_10001000-1234-4321-1234-123456789123",
    recordSource: "stored_value", paymentMethodId: "stored_value", channel: "stored_value" }] }).cash, null);
});

test("a new refund or new freight on a paid order gets its own clock. No re-request of a pending refund", () => {
  const damage = { ...sent, status: "damaged", damageResolution: "refund", damageRefundAmount: 100, damagedAt: recent };
  const original = { status: "damaged", payments: [paid] };
  assert.equal(row(original, [damage]).cash, null);
  const older = { ...damage, damagedAt: "2026-12-26T10:30:00" };
  assert.equal(row(original, [older]).cash.balance, -100);
  assert.equal(row({ ...original, payments: [paid, { type: "refund", time: recent, amount: 100, verificationStatus: "pending" }] }, [older]).cash, null);
  assert.equal(row({ ...original, items: [], orderItemHistory: [{ kind: "return", time: recent, items: [item] }] }).cash, null);
  const shipping = { ...original, shippingFeeMode: "prepaid", shippingSettlementTiming: "after_shipping" };
  assert.equal(row(shipping, [{ ...sent, actualShippingFee: 30, actualShippingFeeRecordedAt: recent }]).cash, null);
  assert.equal(row({ ...shipping, payments: [{ ...paid, amount: 40 }] },
    [{ ...sent, actualShippingFee: 30, actualShippingFeeRecordedAt: recent }]).cash.balance, 60,
    "the 60 still outstanding on the original sale is overdue, the 30 added today is not");
  assert.equal(row({ ...original, payments: [{ ...paid, amount: 110 }] }, [damage]).cash.balance, -10,
    "new adjustment does not accelerate its clock or hide a previous overpayment");
  assert.equal(row(shipping, [{ ...sent, actualShippingFee: 30, actualShippingFeeRecordedAt: old }]).cash.balance, 30);
  const change = { source: "order_edit", delta: 50, changedAt: recent };
  assert.equal(row({ ...original, items: [{ ...item, price: 150 }], salesAmountRevisions: [change] }).cash, null);
});

test("cash corrections, proof reversals and restored items date only the newly open amount", () => {
  const original = { ...paid, amount: 80 };
  const replacement = { ...paid, id: "new", amount: 60 };
  const correction = { originalPayment: original, replacementPayment: replacement, operatedAt: recent };
  assert.equal(row({ payments: [replacement], paymentCorrections: [correction] }).cash.balance, 20);
  const reversal = { operatedAt: recent, originalPayment: replacement, affectedClaimIds: ["image"] };
  const reversed = { paymentCorrections: [correction, reversal],
    paymentClaims: [{ id: "image", status: "rejected", reviewedAt: recent, amount: 60 }] };
  assert.equal(row(reversed).cash.balance, 20, "rejected proof created by reversing the payment is not a second charge");
  assert.equal(row({ paymentCorrections: [{ originalPayment: paid, operatedAt: recent }] }).cash, null);
  assert.equal(row({ payments: [paid], items: [], paymentCorrections: [
    { originalPayment: { id: "refund", time: old, type: "refund", amount: 100 }, operatedAt: recent }
  ] }).cash, null);
  assert.equal(row({ salesAmountRevisions: [{ source: "order_edit", delta: 0,
    itemChanges: [{ change: "restored", beforePrice: 100 }], changedAt: recent }] }).cash, null);
});

test("outbound and actual shipping are distinct. The last original dispatch starts the inclusive 5-day timer", () => {
  const first = { ...sent, shippedAt: old };
  const partial = { items: [item, { ...item, stockItemId: "other" }] };
  const outbound = { ...sent, status: "outbound", shippedAt: "", packingWorkflowVersion: 1, shipDate: old, itemStockIds: ["other"] };
  assert.equal(row(partial, [first, outbound]).remaining, 1);
  assert.equal(row(partial, [first, outbound]).completeAt, null);
  assert.ok(row(partial, [first, outbound]).shipAt);
  const all = [first, { ...sent, itemStockIds: ["other"] }];
  assert.equal(row(partial, all).shipAt, null);
  assert.equal(row(partial, all, now - 1).completeAt, null);
  assert.equal(row(partial, all).completeAt, Date.parse(sent.shippedAt + "+08:00"));
  const pickup = { ...outbound, shipMethod: "pickup", itemStockIds: ["fish"] };
  assert.equal(row({ source: "线下自提" }, [pickup]).stage, "待确认自提");
  assert.ok(row({ source: "线下自提" }, [{ ...pickup, status: "delivered", shippedAt: old }]).completeAt);
  const corrected = { ...sent, fulfillmentCorrection: { shippingTimeStatus: "known", actualShippedAt: recent } };
  assert.equal(row({}, [corrected]).completeAt, null);
  const unknown = row({}, [{ ...sent, fulfillmentCorrection: { shippingTimeStatus: "unknown" } }]);
  assert.equal(unknown.completeAt, null);
  assert.equal(unknown.shipAt, null);
  assert.equal(unknown.stage, "发货时间待核实");
});

test("damage refund must be closed, a reshipment cannot count as a late original dispatch or completion", () => {
  const damage = { ...sent, status: "damaged", damageResolution: "refund", damageRefundAmount: 100, damagedAt: recent };
  assert.ok(row({ status: "damaged" }, [damage]).completeAt);
  const replacement = { ...damage, damageResolution: "reship",
    damageReplacements: [{ originalStockItemId: "fish", replacementStockItemId: "new" }] };
  const swapped = { items: [{ ...item, stockItemId: "new", saleStockItemId: "fish" }] };
  const before = row(swapped, [replacement]);
  assert.equal(before.shipAt, null);
  assert.equal(before.completeAt, null);
  assert.equal(before.cash.balance, 100);
  assert.equal(row(swapped, [replacement, { ...sent, itemStockIds: ["new"] }]).completeAt, null);
  assert.ok(row(swapped, [replacement, { ...damage, itemStockIds: ["new"] }]).completeAt);
  const refundOnReplacement = { ...damage, shippedAt: recent, itemStockIds: ["new"] };
  assert.equal(row(swapped, [refundOnReplacement, replacement]).completeAt, Date.parse(sent.shippedAt + "+08:00"),
    "a later replacement cannot postpone completion when its damage is resolved by refund");
  const mixed = { items: [...swapped.items, { ...item, stockItemId: "second" }] };
  assert.equal(row(mixed, [replacement]).remaining, 1);
  assert.ok(row(mixed, [replacement]).shipAt, "a pending original item still needs dispatch");
  const mixedBatch = { ...sent, shippedAt: recent, itemStockIds: ["new", "second"] };
  assert.equal(row(mixed, [replacement, mixedBatch]).completeAt, null);
  assert.equal(row(mixed, [replacement, mixedBatch]).shipAt, null);
});
