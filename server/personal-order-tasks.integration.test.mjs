import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

const path = "/api/orders/my-tasks";
const age = days => new Date(Date.now() - days * 86_400_000).toISOString();

function fixture() {
  const data = structuredClone(stockPricingFixture);
  const state = data.state;
  state.personnel.push({ ...state.personnel[1], id: "fin", username: "fin", accessRole: "finance", name: "财务兼销售" });
  const sale = { ...state.orders[0], createdAt: age(11), date: age(11).slice(0, 10), contactPersonnelId: "pricing-editor",
    customerId: "c", notes: "DO_NOT_LEAK_NOTES", shippingAddress: "DO_NOT_LEAK_ADDRESS", status: "shipped",
    items: [{ stockItemId: "follower", productId: "price-product", price: 100 }], shippingFeeMode: "collect",
    payments: [{ id: "p", time: age(10), type: "balance", amount: 100, verificationStatus: "verified",
      proof: ["/uploads/DO_NOT_LEAK_PROOF.jpg"] }] };
  state.customers = [{ id: "c", name: "模拟客户", phone: "DO_NOT_LEAK_PHONE" }];
  state.orders = [
    { ...sale, id: "one", orderNo: "SO-ONE" },
    { ...sale, id: "admin-only", orderNo: "SO-ADMIN", contactPersonnelId: "pricing-admin", siteId: "jiangyin" },
    { ...sale, id: "finance", orderNo: "SO-FIN", contactPersonnelId: "fin" },
    { ...sale, id: "hidden", orderNo: "SO-HIDDEN", siteId: "jiangyin" },
    { ...sale, id: "past", status: "completed" },
  ];
  state.shipments = [{ id: "s1", orderId: "one", siteId: "nanjing", itemStockIds: ["follower"], status: "delivered",
    shipMethod: "express", shippedAt: age(8), deliveredAt: age(7), actualShippingFee: 0, trackingNo: "DO_NOT_LEAK_TRACK" }];
  return data;
}

test("home tasks ignore spoofed selectors, recheck visible sites each read, remain private, and manual close removes the task", async t => {
  const server = await startMutableRouteServer(fixture());
  t.after(() => server.stop());
  const { login, request, patchTestPersonnel, readPersistedState } = server;
  const anonymous = await request(path);
  assert.equal(anonymous.response.status, 401);
  assert.match(anonymous.response.headers.get("cache-control"), /no-store/);
  const staff = await login("pricing-editor", PRICING_TEST_PASSWORD);
  const admin = await login("pricing-admin", PRICING_TEST_PASSWORD);
  const finance = await login("fin", PRICING_TEST_PASSWORD);
  const before = await readPersistedState();
  for (const [token, id] of [[staff, "one"], [admin, "admin-only"], [finance, "finance"]]) {
    const result = await request(path + "?personnelId=pricing-admin&siteId=jiangyin&includeOthers=1", { token });
    assert.equal(result.response.status, 200, JSON.stringify(result.body));
    assert.match(result.response.headers.get("cache-control"), /no-store/);
    assert.doesNotMatch(JSON.stringify(result.body), /DO_NOT_LEAK|personnel|paymentClaims|proof|SO-HIDDEN/i);
    assert.deepEqual(result.body.rows.map(o => o.orderId), [id]);
    assert.equal(result.body.rows[0].customer, "模拟客户");
    if (token === staff) assert.ok(result.body.rows[0].completeAt);
  }
  assert.deepEqual(await readPersistedState(), before);
  const complete = await request("/api/orders/complete", { token: staff, body: { orderId: "one" } });
  assert.equal(complete.response.status, 200, JSON.stringify(complete.body.error));
  assert.equal(complete.body.order.status, "completed");
  assert.deepEqual((await request(path, { token: staff })).body.rows, []);
  await patchTestPersonnel("fin", { visibleSiteIds: ["jiangyin"] });
  assert.deepEqual((await request(path, { token: finance })).body.rows, []);
  await patchTestPersonnel("fin", { accountEnabled: false });
  assert.ok([401, 403].includes((await request(path, { token: finance })).response.status));
});
