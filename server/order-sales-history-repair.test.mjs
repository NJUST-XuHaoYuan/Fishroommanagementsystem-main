import test from "node:test";
import assert from "node:assert/strict";
import { buildOrderSalesHistoryRepairPlan } from "./order-sales-history-repair.mjs";
const order = (patch = {}) => ({ id: "o1", orderNo: "SO-2026-1", date: "2026-11-28", status: "pending", source: "线上私域",
  items: [{ stockItemId: "fish1", price: 200 }], shippingFee: 0, packagingFee: 0, discount: 0,
  salesAmountSnapshot: { amount: 100, source: "created", capturedAt: "2026-11-28T14:00:00" }, ...patch });
const edit = (patch = {}) => ({ id: "log1", time: "2026-11-28T06:10:00Z", module: "订单管理", action: "修改记录", detail: "修改订单「SO-2026-1」", ...patch });
const state = (orderPatch = {}, statePatch = {}) => ({ orders: [order(orderPatch)], operationLogs: [edit()], ...statePatch });

test("normal contract edit is proposed without modifying input or the original snapshot", () => {
  const input = state(), original = structuredClone(input);
  const plan = buildOrderSalesHistoryRepairPlan(input);
  assert.deepEqual(plan.summary.candidates, { count: 1, beforeAmount: 100, proposedAmount: 200, delta: 100 });
  assert.equal(plan.candidates[0].evidence.editLogIds[0], "log1");
  assert.equal(plan.candidates[0].contextHash.length, 64);
  assert.deepEqual(input, original);
});

test("Beijing snapshot timestamps require a later edit, not an earlier unrelated modification", () => {
  assert.equal(buildOrderSalesHistoryRepairPlan(state({}, { operationLogs: [edit({ time: "2026-11-28T05:59:59Z" })] })).candidates.length, 0);
  assert.equal(buildOrderSalesHistoryRepairPlan(state()).candidates.length, 1);
});

test("ordinary update removal, refund, shipment damage and historical correction all defer", () => {
  const cases = [
    state({}, { stockStatusHistory: [{ eventType: "order_release", orderId: "o1", source: "order_update" }] }),
    state({ payments: [{ type: "refund", amount: 10, refundCategory: "shipping_fee" }] }),
    state({}, { shipments: [{ orderId: "o1", damageEvents: [{ resolution: "reship" }] }] }),
    state({}, { shipments: [{ orderId: "o1", fulfillmentCorrectionHistory: [{ action: "corrected" }] }] }),
    state({}, { operationLogs: [edit(), edit({ id: "return", detail: "订单「SO-2026-1」退商品「鱼」" })] }),
  ];
  for (const input of cases) assert.equal(buildOrderSalesHistoryRepairPlan(input).candidates.length, 0);
});

test("legacy and already versioned sales are never automatically overwritten", () => {
  assert.equal(buildOrderSalesHistoryRepairPlan(state({ salesAmountSnapshot: { amount: 100, source: "legacy", capturedAt: "2026-11-28T14:00:00" } })).candidates.length, 0);
  assert.equal(buildOrderSalesHistoryRepairPlan(state({ salesAmountCurrent: { amount: 200, source: "historical_repair" } })).candidates.length, 0);
});

test("context hash guards concurrent shipment changes even when the order did not change", () => {
  const first = buildOrderSalesHistoryRepairPlan(state({}, { shipments: [{ id: "s1", orderId: "o1", status: "shipped" }] })).candidates[0];
  const second = buildOrderSalesHistoryRepairPlan(state({}, { shipments: [{ id: "s1", orderId: "o1", status: "delivered" }] })).candidates[0];
  assert.equal(first.orderHash, second.orderHash);
  assert.notEqual(first.contextHash, second.contextHash);
});

test("duplicate identity and missing item price evidence cannot become a repair", () => {
  assert.equal(buildOrderSalesHistoryRepairPlan(state({}, { orders: [order(), order({ id: "o2" })] })).candidates.length, 0);
  assert.equal(buildOrderSalesHistoryRepairPlan(state({ items: [{ stockItemId: "fish1", price: "invalid" }] })).candidates.length, 0);
});


test("only mixed post-snapshot editing and unresolved history needs a new reference warning", () => {
  const mixed = state({}, { stockStatusHistory: [{ eventType: "order_release", orderId: "o1", source: "order_return_item" }] });
  const plan = buildOrderSalesHistoryRepairPlan(mixed);
  assert.equal(plan.reviewCandidates.length, 1);
  assert.equal(plan.reviewCandidates[0].beforeAmount, 100);
  assert.equal(plan.reviewCandidates[0].evidenceHash, plan.reviewCandidates[0].contextHash);
  assert.equal(buildOrderSalesHistoryRepairPlan({ ...mixed, operationLogs: [] }).reviewCandidates.length, 0);
  assert.equal(buildOrderSalesHistoryRepairPlan({ ...mixed, orders: [order({ salesAmountReview: { status: "pending" } })] }).reviewCandidates.length, 0);
});
