import assert from "node:assert/strict";
import test from "node:test";

import {
  getBillableShippingFee,
  getOrderReceivable,
  hasActualShippingFee,
  orderHasPendingActualShippingFee,
  shipmentHasPendingActualShippingFee,
  customerShippingCharge,
  shippingDiscountForOrder,
  shippingFeeAdjustmentForOrder,
} from "./orderFees.ts";

const prepaidOrder = {
  id: "order-1",
  source: "私域线上",
  shippingFeeMode: "prepaid",
  shippingFee: 25,
};

test("the order screen caps discounts and damage deductions, excluding freight refunds on legacy shipments", () => {
  const order = { ...prepaidOrder, items: [{ price: 240 }], discount: 1, shippingFeeMode: "free" };
  const damage = { orderId: order.id, status: "damaged", damageResolution: "refund" };
  const empty = getOrderReceivable({ ...order, items: [] }, []);
  assert.equal(empty.calculatedReceivable, 0);
  assert.equal(empty.discount, 0);
  assert.equal(empty.recordedDiscount, 1);
  const explicit = getOrderReceivable(order, [{ ...damage, damageRefundAmount: 240 }]);
  assert.equal(explicit.calculatedReceivable, 0);
  assert.equal(explicit.damageRefundAdjustment, 239);
  assert.equal(explicit.recordedDamageRefundAdjustment, 240);
  const legacy = getOrderReceivable({ ...order, payments: [
    { type: "refund", amount: 30, verificationStatus: "verified" },
    { type: "refund", amount: 15, refundCategory: "shipping_fee", verificationStatus: "verified" },
    { type: "refund", amount: 8, verificationStatus: "pending" },
  ] }, [damage]);
  assert.equal(legacy.damageRefundAdjustment, 30);
  assert.equal(legacy.calculatedReceivable, 209);
});

test("prepaid shipping keeps the estimated charge until every actual fee is recorded", () => {
  const shipments = [
    { orderId: "order-1", status: "shipped", shipMethod: "express", actualShippingFee: 18 },
    { orderId: "order-1", status: "outbound", shipMethod: "express", actualShippingFee: 0 },
  ];

  assert.equal(orderHasPendingActualShippingFee(prepaidOrder, shipments), true);
  assert.equal(hasActualShippingFee(prepaidOrder, shipments), false);
  assert.equal(getBillableShippingFee(prepaidOrder, shipments), 25);
  assert.equal(shippingFeeAdjustmentForOrder(prepaidOrder, shipments), 0);
});

test("prepaid shipping switches to the actual total after all fees are recorded", () => {
  const shipments = [
    { orderId: "order-1", status: "shipped", shipMethod: "express", actualShippingFee: 18 },
    { orderId: "order-1", status: "delivered", shipMethod: "express", actualShippingFee: 12 },
  ];

  assert.equal(orderHasPendingActualShippingFee(prepaidOrder, shipments), false);
  assert.equal(hasActualShippingFee(prepaidOrder, shipments), true);
  assert.equal(getBillableShippingFee(prepaidOrder, shipments), 30);
  assert.equal(shippingFeeAdjustmentForOrder(prepaidOrder, shipments), 5);
});

test("collect shipping never requires or bills an actual fee", () => {
  const order = { ...prepaidOrder, shippingFeeMode: "collect", shippingFee: 0 };
  const shipments = [
    { orderId: "order-1", status: "shipped", shipMethod: "express", actualShippingFee: 0 },
  ];

  assert.equal(orderHasPendingActualShippingFee(order, shipments), false);
  assert.equal(getBillableShippingFee(order, shipments), 0);
});

test("delivered and damaged prepaid or free shipments remain pending until the fee is separately saved", () => {
  for (const shippingFeeMode of ["prepaid", "free"]) {
    const order = { ...prepaidOrder, shippingFeeMode };
    for (const status of ["outbound", "shipped", "delivered", "damaged"]) {
      const shipment = { orderId: order.id, status, shipMethod: "express", actualShippingFee: 0 };
      assert.equal(shipmentHasPendingActualShippingFee(order, shipment), true);
      assert.equal(orderHasPendingActualShippingFee(order, [shipment]), true);
      assert.equal(getBillableShippingFee(order, [shipment]), 25);
      const recorded = { ...shipment, actualShippingFee: 38.5 };
      assert.equal(orderHasPendingActualShippingFee(order, [recorded]), false);
      assert.equal(getBillableShippingFee(order, [recorded]), 38.5);
      assert.equal(customerShippingCharge(order, [recorded]), shippingFeeMode === "prepaid" ? 38.5 : 0);
      assert.equal(shippingDiscountForOrder(order, [recorded]), shippingFeeMode === "free" ? 38.5 : 0);
    }
  }
});

test("new after-shipping settlement only bills confirmed shipment costs and accepts explicit zero", () => {
  const order = { ...prepaidOrder, shippingSettlementTiming: "after_shipping", shippingFee: 0, items: [{ stockItemId: "fish-a" }, { stockItemId: "fish-b" }] };
  const shipments = [
    { orderId: order.id, status: "shipped", shipMethod: "express", itemStockIds: ["fish-a"], actualShippingFee: 18 },
    { orderId: order.id, status: "outbound", shipMethod: "express", itemStockIds: ["fish-b"], actualShippingFee: 0 },
  ];
  assert.equal(getBillableShippingFee(order, []), 0);
  assert.equal(getBillableShippingFee(order, shipments), 18);
  assert.equal(hasActualShippingFee(order, shipments), false);
  const recorded = shipments.map((shipment, i) => i ? { ...shipment, actualShippingFeeRecordedAt: "2026-11-25T10:00:00+08:00" } : shipment);
  assert.equal(orderHasPendingActualShippingFee(order, recorded), false);
  assert.equal(hasActualShippingFee(order, recorded), true);
  assert.equal(getBillableShippingFee(order, recorded), 18);
});

test("new prepayment estimate remains until every fish is issued and costs confirmed", () => {
  const order = { ...prepaidOrder, shippingSettlementTiming: "before_shipping", shippingFee: 50, items: [{ stockItemId: "fish-a" }, { stockItemId: "fish-b" }] };
  const first = { orderId: order.id, status: "shipped", shipMethod: "express", itemStockIds: ["fish-a"], actualShippingFee: 20 };
  assert.equal(getBillableShippingFee(order, [first]), 50);
  assert.equal(hasActualShippingFee(order, [first]), false);
  const all = [first, { ...first, itemStockIds: ["fish-b"], actualShippingFee: 15 }];
  assert.equal(getBillableShippingFee(order, all), 35);
  assert.equal(shippingFeeAdjustmentForOrder(order, all), -15);
});
