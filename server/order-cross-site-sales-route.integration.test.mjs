import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { crossSiteFulfillmentFixture, FULFILLMENT_TEST_PASSWORD } from "./test-support/cross-site-fulfillment-fixture.mjs";

const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const ok = result => {
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
};
const siteFish = (id, price) => ({
  stockItemId: id, price, saleSiteId: "forged", saleStockItemId: "forged",
});
const draft = (siteId, items) => ({
  date, plannedShipDate: date, siteId, source: "平台下单", platformOrderNo: "synthetic-" + siteId,
  contactPersonnelId: "pricing-admin", orderFormSchemaVersion: 4, shippingFeeMode: "collect", items,
});

function makeFixture() {
  const fixture = crossSiteFulfillmentFixture();
  const { state } = fixture;
  state.orders = [];
  state.systemSettings = { orderPackagingFee: 0 };
  state.stock = ["N", "J", "J2", "J3"].map(id => ({
    ...state.stock[1], id, sold: false, code: id === "J3" ? "SINGLE" : "DUPLICATE",
    siteId: id === "N" ? "nanjing" : "jiangyin", subTankId: id === "N" ? "tank-n" : "tank-j",
  }));
  return fixture;
}

async function setup(t, fixture) {
  const s = await startMutableRouteServer(fixture);
  t.after(() => s.stop());
  const token = await s.login("pricing-admin", FULFILLMENT_TEST_PASSWORD);
  return {
    ...s,
    write: (path, body, by = token) => s.request(path, { token: by, body }),
    summary: async site => ok(await s.request(`/api/dashboard-summary?startDate=${date}&endDate=${date}&siteId=${site}`, { token })).summary,
    focus: async site => ok(await s.request(`/api/dashboard-focus?mode=product&id=price-product&siteId=${site}`, { token })).focus,
  };
}

async function checkSales(s, site, amount, count) {
  const summary = await s.summary(site);
  assert.equal(summary.dailyFinanceData[0].orderAmount, amount, site);
  assert.equal(summary.dailySalespersonData[0].total, amount, site);
  assert.equal(summary.dailySalespersonData[0].orderCount, 1);
  assert.equal(summary.dailySalespersonData[0].itemCount, count);
}

for (const origin of ["nanjing", "jiangyin"]) {
  test(`${origin} staff can sell fish in both authorized sites, with frozen sites through moves and edits`, async t => {
    const fixture = makeFixture();
    const s = await setup(t, fixture);
    const dual = await s.login("dual-editor", FULFILLMENT_TEST_PASSWORD);
    const created = ok(await s.write("/api/orders/create", {
      ...draft(origin, [siteFish("N", 100), siteFish("J", 300)]), contactPersonnelId: "dual-editor", discount: 20,
    }, dual)).order;
    assert.equal(created.siteId, origin);
    assert.deepEqual(created.items.map(row => row.saleSiteId), ["nanjing", "jiangyin"]);
    assert.ok(created.items.every(row => !row.saleStockItemId));
    await checkSales(s, "nanjing", 95, 1);
    await checkSales(s, "jiangyin", 285, 1);
    await checkSales(s, "all", 380, 2);
    const persisted = await s.readPersistedState();
    Object.assign(persisted.stock.find(row => row.id === "J"), { siteId: "nanjing", subTankId: "tank-n" });
    const moved = await setup(t, { ...fixture, state: persisted });
    const edited = ok(await moved.write("/api/orders/update", {
      ...created, orderId: created.id, items: [siteFish("N", 100), siteFish("J", 200), siteFish("J2", 100)],
    })).order;
    assert.deepEqual(edited.items.map(row => row.saleSiteId), ["nanjing", "jiangyin", "jiangyin"]);
    assert.deepEqual(edited.salesAmountCurrent.itemPrices.map(row => row.saleSiteId), ["nanjing", "jiangyin", "jiangyin"]);
    await checkSales(moved, "nanjing", 95, 1);
    await checkSales(moved, "jiangyin", 285, 2);
    await checkSales(moved, "all", 380, 3);
    assert.equal((await moved.focus("jiangyin")).metrics.salesAmount, 300);
  });
}

test("single-site access, duplicate lookup codes and occupied stock remain protected", async t => {
  const s = await setup(t, makeFixture());
  const staff = await s.login("pricing-editor", FULFILLMENT_TEST_PASSWORD);
  const create = (items, token) => s.write("/api/orders/create", { ...draft("nanjing", items), contactPersonnelId: token ? "pricing-editor" : "pricing-admin" }, token);
  const hidden = await create([siteFish("J", 200)], staff);
  assert.equal(hidden.response.status, 403, JSON.stringify(hidden.body));
  assert.equal(hidden.body.code, "STOCK_SITE_FORBIDDEN");
  const ambiguous = await create([{ fishCode: "DUPLICATE", price: 200 }]);
  assert.match(ambiguous.body.error, /点选具体鱼/);
  const same = await create([siteFish("N", 200), siteFish("N", 200)]);
  assert.match(same.body.error, /重复选择/);
  assert.equal((await s.readPersistedState()).orders.length, 0);
  const created = ok(await create([{ fishCode: "SINGLE", price: 200 }])).order;
  assert.equal(created.items[0].saleSiteId, "jiangyin");
  const duplicate = await s.write("/api/orders/create", draft("jiangyin", [siteFish("J3", 200)]));
  assert.match(duplicate.body.error, /占用/);
  assert.equal((await s.summary("nanjing")).dailyFinanceData[0].orderAmount, 0);
  await checkSales(s, "jiangyin", 200, 1);
  assert.equal((await s.summary("nanjing")).activeOrders, 1);
  assert.equal((await s.summary("jiangyin")).activeOrders, 0);
});

test("a shipment can contain both sites, and a cross-site replacement keeps its original sale", async t => {
  const fixture = makeFixture();
  const s = await setup(t, fixture);
  const created = ok(await s.write("/api/orders/create", draft("nanjing", [siteFish("N", 125), siteFish("J", 375)]))).order;
  const out = ok(await s.write("/api/shipments/outbound", {
    orderId: created.id, selectedItemIds: ["N", "J"], shipMethod: "express", carrier: "顺丰", shipDate: date,
  }));
  assert.deepEqual(new Set(out.shipment.itemStockIds), new Set(["N", "J"]));
  const state = await s.readPersistedState();
  Object.assign(state.shipments[0], { status: "shipped", trackingNo: "SYNTHETIC", shippedAt: date + "T09:00:00",
    packingProof: ["synthetic-1", "synthetic-2"] });
  state.orders[0].status = "shipped";
  const after = await setup(t, { ...fixture, state });
  const reship = ok(await after.write("/api/shipments/damage", {
    shipmentId: out.shipment.id, resolution: "reship", replacements: [{ originalStockItemId: "N", replacementStockItemId: "J2" }],
  }));
  assert.equal(reship.shipment.damageEvents.at(-1).replacements[0].originalSaleSiteId, "nanjing");
  const replacement = (await after.readPersistedState()).orders[0].items.find(item => item.stockItemId === "J2");
  assert.equal(replacement.saleStockItemId, "N");
  assert.equal(replacement.saleSiteId, "nanjing");
  await checkSales(after, "nanjing", 125, 1);
  await checkSales(after, "jiangyin", 375, 1);
  await checkSales(after, "all", 500, 2);
  assert.equal((await after.summary("nanjing")).dailyFinanceData[0].replacementAmount, 100);
  assert.equal((await after.summary("jiangyin")).dailyFinanceData[0].replacementAmount, 0);
});
