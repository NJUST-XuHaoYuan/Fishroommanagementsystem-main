import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { paymentProofFixture, PRICING_TEST_PASSWORD } from "./test-support/payment-proof-fixture.mjs";
import { captureOrderSalesAmount } from "./order-sales-snapshots.mjs";

const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const denied = result => assert.ok(result.response.status >= 400 && result.response.status < 500, JSON.stringify(result.body));
const time = "2026-11-30T12:00:00+08:00";
const originalReceipt = { id: "historical-receipt", type: "balance", amount: 1000, time: "2026-07-31T10:00:00+08:00", verificationStatus: "verified" };

async function setup(t, { source, status = "completed", legacyMethod = false } = {}) {
  const fixture = paymentProofFixture();
  const order = fixture.state.orders[0];
  Object.assign(order, { createdAt: "2026-07-31T09:00:00+08:00", date: "2026-07-31", status, payments: [structuredClone(originalReceipt)] });
  if (source) order.source = source; else delete order.source;
  if (!legacyMethod) for (const field of ["paymentMethodId", "paymentMethodName", "paymentChannel", "paymentAccount"]) delete order[field];
  fixture.state.orders[0] = captureOrderSalesAmount(order, "2026-07-31T09:00:00+08:00", "created");
  fixture.state.shipments = [{ id: "historical-delivered", orderId: order.id, siteId: "nanjing", status: "delivered",
    shipMethod: source === "线下" ? "pickup" : "express", shippedAt: "2026-07-31T10:00:00+08:00", deliveredAt: "2026-07-31T11:00:00+08:00",
    actualShippingFee: 0, packingProof: ["one", "two"], itemStockIds: ["proof-fish"] }];
  fixture.state.systemSettings.paymentMethods.push({ id: "disabled-bank", channel: "bank", name: "停用银行", account: "测试停用账户", enabled: false },
    { id: "empty-account", channel: "alipay", name: "空账户", account: "", enabled: true });
  const server = await startMutableRouteServer(fixture); t.after(server.stop);
  const ownerToken = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  const financeToken = await server.login("finance-reviewer", PRICING_TEST_PASSWORD);
  const write = body => server.request("/api/orders/refund", { token: ownerToken, body: { orderId: order.id, time, ...body } });
  return { ...server, write, financeToken };
}

for (const source of [undefined, "平台下单", "线下", "私域线上"]) {
  for (const status of ["shipped", "completed"]) {
    test(`historical ${source || "unknown-source"}/${status} delivered order can select this refund's configured method without rewriting history`, async t => {
      const s = await setup(t, { source, status });
      const before = await s.readPersistedState();
      const missing = await s.write({ amount: 200 }); denied(missing); assert.equal(missing.body.code, "ORDER_REFUND_METHOD_REQUIRED");
      const empty = await s.write({ amount: 200, paymentMethodId: "" }); denied(empty); assert.equal(empty.body.code, "ORDER_REFUND_METHOD_REQUIRED");
      assert.deepEqual(await s.readPersistedState(), before);
      const paymentMethodId = source === "平台下单" ? "pm-douyin" : "pm-wechat";
      const result = await s.write({ id: "historical-partial", amount: 200, paymentMethodId, channel: "forged", account: "forged", verifiedBy: "forged", verificationStatus: "verified" }); ok(result);
      const recorded = result.body.order.payments.at(-1);
      assert.equal(recorded.channel, source === "平台下单" ? "douyin" : "wechat");
      assert.equal(recorded.account, source === "平台下单" ? "抖店账户" : "合成微信收款账户");
      assert.equal(recorded.paymentMethodId, paymentMethodId);
      assert.equal(recorded.verificationStatus, "pending"); assert.equal(recorded.refundStage, "after_shipment");
      ok(await s.request("/api/orders/payment", { token: s.financeToken, body: { orderId: "proof-order", action: "verify", paymentId: "historical-partial" } }));
      const after = await s.readPersistedState();
      assert.deepEqual(after.orders[0].payments[0], originalReceipt);
      assert.deepEqual({ ...after.orders[0], payments: before.orders[0].payments }, before.orders[0]);
      assert.equal(after.orders[0].payments.at(-1).verificationStatus, "verified");
      assert.deepEqual(after.stock, before.stock); assert.deepEqual(after.shipments, before.shipments);
      assert.equal(after.stockStatusHistory, before.stockStatusHistory);
    });
  }
}

test("historical explicit refund method must exist, be enabled, have an account and match the order source", async t => {
  for (const source of [undefined, "平台下单", "线下", "私域线上"]) {
    const s = await setup(t, { source }); const before = await s.readPersistedState();
    for (const paymentMethodId of ["", "forged", "disabled-bank", "empty-account", source === "平台下单" ? "pm-wechat" : "pm-douyin"]) {
      denied(await s.write({ id: `reject-${paymentMethodId}`, amount: 20, paymentMethodId, channel: "wechat", account: "forged" }));
    }
    assert.deepEqual(await s.readPersistedState(), before);
  }
});

test("valid legacy channel/account calls remain compatible and explicit method changes only this refund", async t => {
  const s = await setup(t, { source: "私域线上", legacyMethod: true }); const before = await s.readPersistedState();
  const legacy = await s.write({ id: "old-client-refund", amount: 100 }); ok(legacy);
  assert.equal(legacy.body.order.payments.at(-1).channel, "wechat");
  const legacyEmptyId = await s.write({ id: "old-client-empty-method", amount: 100, paymentMethodId: "" }); ok(legacyEmptyId);
  assert.equal(legacyEmptyId.body.order.payments.at(-1).channel, "wechat");
  assert.equal(legacyEmptyId.body.order.payments.at(-1).account, "合成微信收款账户");
  const selected = await s.write({ id: "explicit-cash-refund", amount: 100, paymentMethodId: "pm-cash" }); ok(selected);
  assert.equal(selected.body.order.payments.at(-1).channel, "cash");
  assert.equal(selected.body.order.payments.at(-1).account, "合成现金账户");
  const after = await s.readPersistedState();
  assert.deepEqual({ ...after.orders[0], payments: before.orders[0].payments }, before.orders[0]);
  assert.deepEqual(after.orders[0].payments[0], originalReceipt);
});
