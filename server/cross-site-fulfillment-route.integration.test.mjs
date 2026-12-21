import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { crossSiteFulfillmentFixture, FULFILLMENT_TEST_PASSWORD } from "./test-support/cross-site-fulfillment-fixture.mjs";

const ok = (result) => assert.equal(result.response.status, 200, JSON.stringify(result.body));
async function setup(t, options = {}) {
  const fixture = crossSiteFulfillmentFixture(options);
  const owner = fixture.state.personnel.find(person => person.id === (options.owner || "dual-editor"));
  Object.assign(fixture.state.orders[0], { contactPersonnelId: owner.id, contactPerson: owner.name });
  const server = await startMutableRouteServer(fixture); t.after(() => server.stop());
  const admin = await server.login("pricing-admin", FULFILLMENT_TEST_PASSWORD);
  const dual = await server.login("dual-editor", FULFILLMENT_TEST_PASSWORD);
  return { ...server, fixture, admin, dual };
}

for (const [origin, destination] of [["nanjing", "jiangyin"], ["jiangyin", "nanjing"]]) {
  for (const method of ["express", "pickup"]) {
    test(`${origin} order with fish moved to ${destination}: existing edit and ${method} fulfillment preserve financial ownership`, async (t) => {
      const s = await setup(t, { origin, destination, method });
      const original = (await s.readPersistedState()).orders[0];
      const edited = await s.request("/api/orders/update", { token: s.dual, body: { ...original, orderId: original.id, notes: "更新出货备注" } }); ok(edited);
      assert.equal(edited.body.order.siteId, origin);
      assert.equal(edited.body.order.items[0].price, 188);
      const before = await s.readPersistedState();
      const out = await s.request("/api/shipments/outbound", { token: s.dual, body: {
        orderId: original.id, selectedItemIds: ["moved-fish"], shipMethod: method, carrier: "顺丰", shipDate: "2026-09-28",
      } }); ok(out);
      assert.equal(out.body.shipment.siteId, origin, "shipment retains order/accounting ownership");
      assert.equal(out.body.shipment.status, "outbound");
      assert.deepEqual(out.body.inventoryProjection.outStockIds, ["moved-fish"]);
      const after = await s.readPersistedState();
      assert.equal(after.orders[0].siteId, origin);
      assert.deepEqual(after.orders[0].items, before.orders[0].items);
      assert.deepEqual(after.orders[0].payments, before.orders[0].payments);
      assert.deepEqual(after.stock, before.stock);
    });
  }
}

test("authorized editors can add a destination fish without reassigning the order or the previous sale", async (t) => {
  const s = await setup(t);
  const original = (await s.readPersistedState()).orders[0];
  const update = (extra) => s.request("/api/orders/update", { token: s.admin, body: { ...original, orderId: original.id, ...extra } });
  assert.equal((await update({ siteId: "jiangyin" })).response.status, 400);
  const result = await update({ items: [...original.items, {
    stockItemId: "unrelated-fish", saleSiteId: "nanjing", productId: "price-product", price: 200,
  }] });
  ok(result);
  const { order } = result.body;
  assert.equal(order.siteId, "nanjing");
  assert.equal(order.items[0].saleSiteId, undefined, "historic sale uses its original order site");
  assert.equal(order.items[1].saleSiteId, "jiangyin");
  assert.equal(order.salesAmountCurrent.itemPrices[1].saleSiteId, "jiangyin");
  assert.equal(order.salesAmountCurrent.amount, 388);
});

test("original-site-only editor cannot change a retained fish now in an unauthorized physical site", async (t) => {
  const s = await setup(t, { owner: "pricing-editor" }); const staff = await s.login("pricing-editor", FULFILLMENT_TEST_PASSWORD);
  const before = await s.readPersistedState(); const order = before.orders[0];
  const result = await s.request("/api/orders/update", { token: staff, body: {
    ...order, orderId: order.id, items: order.items.map((item) => ({ ...item, price: 999 })),
  } });
  assert.equal(result.response.status, 403, JSON.stringify(result.body));
  assert.equal(result.body.code, "STOCK_SITE_FORBIDDEN");
  const after = await s.readPersistedState(); assert.deepEqual(after.orders, before.orders); assert.deepEqual(after.stock, before.stock);
});

test("authorized cross-site fulfillment records unpaid private-online value as credit without old approval", async (t) => {
  const fixture = crossSiteFulfillmentFixture();
  Object.assign(fixture.state.orders[0], { source: "私域线上", customerId: "fulfillment-customer", paymentChannel: "cash", shippingAddress: "测试地址" });
  const s = await startMutableRouteServer(fixture); t.after(() => s.stop());
  const token = await s.login("pricing-admin", FULFILLMENT_TEST_PASSWORD);
  const before = await s.readPersistedState();
  const result = await s.request("/api/shipments/outbound", { token, body: {
    orderId: "moved-order", selectedItemIds: ["moved-fish"], shipMethod: "express", carrier: "顺丰", shipDate: "2026-09-28",
    expectedStockLocations: { "moved-fish": { siteId: "jiangyin", subTankId: "tank-j" } },
  } });
  ok(result);
  assert.equal(result.body.shipment.paymentEvidenceSnapshot.status, "credit_sale");
  assert.equal(result.body.shipment.paymentEvidenceSnapshot.creditAmount, 188);
  const after = await s.readPersistedState();
  assert.equal(after.shipments.length, before.shipments.length + 1); assert.deepEqual(after.stock, before.stock);
  assert.deepEqual(after.orders[0].items, before.orders[0].items);
  assert.deepEqual(after.orders[0].payments, before.orders[0].payments);
});
