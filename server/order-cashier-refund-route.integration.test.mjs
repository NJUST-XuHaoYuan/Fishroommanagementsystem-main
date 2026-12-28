import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { paymentProofFixture, PRICING_TEST_PASSWORD, evidencePng } from "./test-support/payment-proof-fixture.mjs";
import { captureOrderSalesAmount, effectiveOrderSalesAmount } from "./order-sales-snapshots.mjs";
import { registeredOrderCashSummary } from "./shipping-settlement.mjs";

const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
const denied = r => assert.ok(r.response.status >= 400 && r.response.status < 500, JSON.stringify(r.body));
const time = "2026-11-20T12:00:00+08:00";
const receipt = (id, amount, status = "verified") => ({ id, type: "balance", amount, verificationStatus: status, time,
  channel: "wechat", account: "合成微信收款账户", paymentMethodId: "pm-wechat", verifiedAt: status === "verified" ? time : "" });
const refund = (id, amount, status = "pending") => ({ ...receipt(id, amount, status), type: "refund" });

async function setup(t, customize = () => {}) {
  const fixture = paymentProofFixture(); fixture.state.orders[0].payments = [receipt("received", 1000)]; customize(fixture.state);
  const server = await startMutableRouteServer(fixture); t.after(server.stop);
  const tokens = {};
  for (const role of ["editor", "viewer"]) tokens[role] = await server.login(`pricing-${role}`, PRICING_TEST_PASSWORD);
  const write = (data, role = "editor") => server.request("/api/orders/refund", { token: tokens[role], body: { orderId: "proof-order", time, ...data } });
  return { ...server, write };
}

for (const [shipMethod, status] of [["pickup", "delivered"], ["express", "shipped"], ["express", "damaged"]]) {
  test(`unfinished ${shipMethod}/${status} actual refund changes only money and preserves shipment, fish and receivable`, async t => {
    const s = await setup(t, state => {
      state.orders[0].status = "shipped";
      if (shipMethod === "pickup") state.orders[0].source = "线下";
      state.shipments = [{ id: "refund-shipment", orderId: "proof-order", siteId: "nanjing", shipMethod, status,
        itemStockIds: ["proof-fish"], shipDate: "2026-11-20", packingProof: ["one", "two"], actualShippingFee: 0 }];
    });
    const before = await s.readPersistedState(); const result = await s.write({ id: "actual-refund", amount: 200, refundStage: "before_shipment", notes: "实际退款" }); ok(result);
    const after = await s.readPersistedState(); const payment = after.orders[0].payments.at(-1);
    assert.equal(payment.refundStage, "after_shipment"); assert.equal(payment.verificationStatus, "pending"); assert.equal(payment.recordedBy, "pricing-editor");
    assert.deepEqual(after.stock, before.stock); assert.deepEqual(after.shipments, before.shipments);
    const { payments, salesAmountSnapshot, salesAmountCurrent, salesAmountRevisions, ...remaining } = after.orders[0];
    assert.deepEqual(remaining, Object.fromEntries(Object.entries(before.orders[0]).filter(([key]) => key !== "payments")));
    assert.equal(salesAmountSnapshot.amount, 1000); assert.equal(payments.length, before.orders[0].payments.length + 1);
    assert.equal(salesAmountCurrent.amount, 1000); assert.equal(salesAmountCurrent.revision, 0); assert.deepEqual(salesAmountRevisions, []);
    assert.equal(after.stockStatusHistory, before.stockStatusHistory);
  });
}

test("returning the last discounted fish never creates an additional payable refund in finance", async t => {
  const s = await setup(t, state => {
    Object.assign(state.orders[0], { discount: 400, packagingFee: 15, payments: [receipt("paid", 615)] });
  });
  const editor = await s.login("pricing-editor", PRICING_TEST_PASSWORD);
  const token = await s.login("finance-reviewer", PRICING_TEST_PASSWORD);
  ok(await s.request("/api/orders/return-item", { token: editor, body: {
    orderId: "proof-order", stockItemId: "proof-fish", refund: refund("returned", 615),
  } }));
  const overview = async () => {
    const result = await s.request("/api/finance/overview?siteId=nanjing", { token });
    ok(result);
    return result.body.orders.find(item => item.id === "proof-order");
  };
  const pending = await overview();
  assert.equal(pending.receivable, 0);
  assert.equal(pending.discount, 15);
  assert.equal(pending.recordedDiscount, 400);
  assert.equal(pending.pendingRefunded, 615);
  assert.equal(pending.balance, -615);
  ok(await s.request("/api/orders/payment", { token, body: {
    orderId: "proof-order", action: "verify", paymentId: "returned",
  } }));
  const verified = await overview();
  assert.equal(verified.balance, 0);
  assert.equal(verified.received, 615);
  assert.equal(verified.refunded, 615);
  const { orders: [order] } = await s.readPersistedState();
  assert.equal(order.discount, 400);
  assert.equal(effectiveOrderSalesAmount(order).amount, 615);
  assert.equal(registeredOrderCashSummary(order).availableRefund, 0);
});

test("completed order with a linked receipt proof and full after-sales refund has no outstanding balance", async t => {
  const s = await setup(t, state => {
    const order = state.orders[0];
    const paidAt = "2026-11-19T21:08:00+08:00";
    const payment = { ...receipt("original", 405), time: paidAt, verifiedAt: paidAt, recordSource: "finance",
      proof: ["/uploads/original.png"], paymentProofClaimId: "linked" };
    Object.assign(order, {
      status: "completed", loyaltyCompletedAt: "2026-11-20T11:30:00+08:00", orderFormSchemaVersion: 4,
      shippingFeeMode: "free", discount: 45, items: [{ ...order.items[0], price: 450 }], payments: [payment],
      paymentClaims: [{ id: "linked", time, amount: 405, channel: payment.channel, account: payment.account,
        version: 1, status: "approved", paymentId: payment.id, matchingPaymentId: payment.id,
        evidenceAttachments: [{ id: "ppe_" + "a".repeat(32), mime: "image/jpeg", size: 1024 }] }],
    });
    state.orders[0] = captureOrderSalesAmount(order, order.createdAt, "created");
    state.shipments = [{ id: "delivered", orderId: order.id, siteId: order.siteId, shipMethod: "express", status: "delivered",
      itemStockIds: ["proof-fish"], shippedAt: "2026-11-20T10:00:00+08:00", deliveredAt: "2026-11-20T11:00:00+08:00",
      actualShippingFee: 0, packingProof: ["one", "two"] }];
  });
  const before = await s.readPersistedState();
  const token = await s.login("finance-reviewer", PRICING_TEST_PASSWORD);
  const refund = await s.write({ id: "after-sales", amount: 405, paymentMethodId: "pm-wechat" });
  ok(refund);
  assert.equal(refund.body.order.payments.at(-1).refundStage, "after_shipment");
  assert.equal(refund.body.order.payments.at(-1).verificationStatus, "pending");
  await writeFile(join(s.uploadDir, "original.png"), evidencePng());
  const rejectDuplicate = async () => {
    const duplicate = await s.request("/api/orders/payment", { token, body: {
      orderId: "proof-order", action: "add", payment: { ...receipt("duplicate", 405), proof: ["/uploads/original.png"] },
    } });
    assert.equal(duplicate.body.code, "PAYMENT_PROOF_PAYMENT_OVERLAP");
  };
  await rejectDuplicate();
  const pending = await s.request("/api/finance/overview?siteId=nanjing", { token });
  ok(pending);
  const pendingRow = pending.body.orders.find(item => item.id === "proof-order");
  assert.equal(pendingRow.balance, 0);
  assert.equal(pendingRow.financeStatus, "待核对");
  assert.equal(pendingRow.pendingRefunded, 405);
  const verify = await s.request("/api/orders/payment", { token, body: {
    orderId: "proof-order", action: "verify", paymentId: "after-sales",
  } });
  ok(verify);
  const overview = await s.request("/api/finance/overview?siteId=nanjing", { token });
  ok(overview);
  const row = overview.body.orders.find(item => item.id === "proof-order");
  assert.equal(row.received, 405);
  assert.equal(row.refunded, 405);
  assert.equal(row.balance, 0);
  assert.equal(row.financeStatus, "已核销");
  assert.equal(row.receivable, 0);
  assert.equal(row.afterSalesRefundAdjustment, 405);
  await rejectDuplicate();
  const detail = await s.request("/api/orders/payment-proof/detail?orderId=proof-order", { token });
  ok(detail);
  assert.equal(detail.body.summary.creditAmount, 0);
  const after = await s.readPersistedState();
  const order = after.orders[0];
  assert.equal(order.status, "completed");
  assert.deepEqual(order.payments.map(p => [p.id, p.verificationStatus]), [["original", "verified"], ["after-sales", "verified"]]);
  assert.equal(registeredOrderCashSummary(order).availableRefund, 0);
  assert.equal(effectiveOrderSalesAmount(order).amount, 405);
  for (const key of ["salesAmountSnapshot", "salesAmountCurrent", "salesAmountRevisions", "paymentClaims", "loyaltyCompletedAt"]) {
    assert.deepEqual(order[key], before.orders[0][key], key);
  }
  assert.deepEqual(after.stock, before.stock);
  assert.deepEqual(after.shipments, before.shipments);
});

for (const shipMethod of ["express", "pickup"]) {
  for (const orderStatus of ["shipped", "completed"]) {
    test(`fully paid ${shipMethod}/delivered ${orderStatus} order permits partial and full refund after delivery without changing sale or fulfillment`, async t => {
      const s = await setup(t, state => {
        const order = state.orders[0];
        Object.assign(order, { orderFormSchemaVersion: 4, shippingSettlementVersion: 1, status: orderStatus });
        if (shipMethod === "pickup") order.source = "线下";
        state.orders[0] = captureOrderSalesAmount(order, "2026-11-20T10:00:00+08:00", "created");
        state.shipments = [{ id: "delivered-refund", orderId: order.id, siteId: "nanjing", shipMethod, status: "delivered",
          itemStockIds: ["proof-fish"], shippedAt: "2026-11-20T10:00:00+08:00", deliveredAt: "2026-11-20T11:00:00+08:00",
          actualShippingFee: 0, packingProof: ["one", "two"] }];
      });
      const before = await s.readPersistedState();
      const originalOrder = before.orders[0];
      assert.equal(registeredOrderCashSummary(originalOrder).availableRefund, 1000);
      assert.equal(effectiveOrderSalesAmount(originalOrder).amount, 1000, "received amount exactly equals the order sale; there is no overpayment");
      const otherToken = await s.login("other-owner", PRICING_TEST_PASSWORD);
      const forbidden = await s.request("/api/orders/refund", { token: otherToken, body: { orderId: originalOrder.id, id: "other-owner-refund", amount: 200, paymentMethodId: "pm-wechat" } });
      assert.equal(forbidden.response.status, 403, JSON.stringify(forbidden.body));
      assert.deepEqual(await s.readPersistedState(), before);

      const partial = await s.write({ id: "delivered-partial", amount: 200, paymentMethodId: "pm-wechat" }); ok(partial);
      assert.equal(partial.body.order.payments.at(-1).verificationStatus, "pending");
      assert.equal(partial.body.order.payments.at(-1).refundStage, "after_shipment");
      assert.equal(registeredOrderCashSummary(partial.body.order).availableRefund, 800);
      const full = await s.write({ id: "delivered-remaining", amount: 800, paymentMethodId: "pm-wechat" }); ok(full);
      assert.equal(full.body.order.payments.at(-1).verificationStatus, "pending", "further refunds do not wait for finance to verify the first one");
      assert.equal(registeredOrderCashSummary(full.body.order).availableRefund, 0);
      const refunded = await s.readPersistedState();
      denied(await s.write({ id: "delivered-partial", amount: 200, paymentMethodId: "pm-wechat" }));
      const excess = await s.write({ id: "delivered-excess", amount: 0.01, paymentMethodId: "pm-wechat" }); denied(excess);
      assert.equal(excess.body.code, "ORDER_REFUND_EXCEEDS_RECEIPTS");
      assert.deepEqual(await s.readPersistedState(), refunded);

      const financeToken = await s.login("finance-reviewer", PRICING_TEST_PASSWORD);
      for (const paymentId of ["delivered-partial", "delivered-remaining"]) ok(await s.request("/api/orders/payment", {
        token: financeToken, body: { orderId: originalOrder.id, action: "verify", paymentId },
      }));
      const verified = await s.readPersistedState();
      const order = verified.orders[0];
      assert.equal(order.status, orderStatus);
      assert.deepEqual(order.items, originalOrder.items);
      assert.deepEqual(order.salesAmountSnapshot, originalOrder.salesAmountSnapshot);
      assert.deepEqual(order.salesAmountCurrent, originalOrder.salesAmountCurrent);
      assert.deepEqual(order.salesAmountRevisions, originalOrder.salesAmountRevisions);
      assert.equal(effectiveOrderSalesAmount(order).amount, 1000);
      assert.deepEqual(order.payments.filter(payment => payment.type === "refund").map(payment => payment.verificationStatus), ["verified", "verified"]);
      assert.deepEqual(verified.stock, before.stock);
      assert.deepEqual(verified.shipments, before.shipments);
      assert.equal(verified.stockStatusHistory, before.stockStatusHistory);
    });
  }
}

test("pending receipt permits business refund and its linked pending proof does not double the limit", async t => {
  const s = await setup(t, state => {
    state.orders[0].payments = [receipt("not-verified", 1000, "pending")];
    state.orders[0].paymentClaims = [{ id: "pending-claim", amount: 1000, status: "pending", matchingPaymentId: "not-verified" }];
  });
  const before = await s.readPersistedState(); const r = await s.write({ amount: 1000.01 }); denied(r);
  assert.equal(r.body.code, "ORDER_REFUND_EXCEEDS_RECEIPTS"); assert.match(r.body.error, /1000\.00/);
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.write({ id: "pending-income-refund", amount: 1000 }));
  const after = await s.readPersistedState(); assert.equal(after.orders[0].payments.at(-1).verificationStatus, "pending");
  denied(await s.write({ amount: 0.01 })); assert.deepEqual(await s.readPersistedState(), after);
});

test("registered income minus all registered refunds counts verified refund once and reserves pending refund", async t => {
  const s = await setup(t, state => { state.orders[0].payments = [receipt("confirmed", 100), receipt("pending-receipt", 500, "pending"),
    refund("verified-refund", 30, "verified"), refund("pending-refund", 20)]; });
  const before = await s.readPersistedState();
  const excess = await s.write({ id: "too-much", amount: 550.01 }); denied(excess); assert.match(excess.body.error, /550\.00/);
  assert.deepEqual(await s.readPersistedState(), before);
  const accepted = await s.write({ id: "remaining-550", amount: 550 }); ok(accepted); assert.equal(accepted.body.order.payments.at(-1).amount, 550);
  assert.equal(accepted.body.order.payments.at(-1).refundStage, "before_shipment");
  const after = await s.readPersistedState(); denied(await s.write({ id: "over-remaining", amount: 0.01 }));
  const duplicate = await s.write({ id: "remaining-550", amount: 550 }); denied(duplicate); assert.match(duplicate.body.error, /已存在/);
  assert.deepEqual(await s.readPersistedState(), after);
});

test("concurrent distinct refund requests cannot overspend the verified receipt balance", async t => {
  const s = await setup(t, state => { state.orders[0].payments = [receipt("received", 100)]; });
  const results = await Promise.all(["refund-a", "refund-b"].map(id => s.write({ id, amount: 60 })));
  assert.deepEqual(results.map(r => r.response.status).sort(), [200, 409]);
  const order = (await s.readPersistedState()).orders[0]; assert.equal(order.payments.filter(p => p.type === "refund").length, 1);
});

test("cancelled order and unauthorized user cannot register actual refunds", async t => {
  const cancelled = await setup(t, state => { state.orders[0].status = "cancelled"; }); const before = await cancelled.readPersistedState();
  const r = await cancelled.write({ amount: 10 }); denied(r); assert.match(r.body.error, /已取消/); assert.deepEqual(await cancelled.readPersistedState(), before);
  const s = await setup(t); const initial = await s.readPersistedState();
  const forbidden = await s.write({ amount: 10 }, "viewer"); denied(forbidden); assert.match(forbidden.body.error, /权限/); assert.deepEqual(await s.readPersistedState(), initial);
});
