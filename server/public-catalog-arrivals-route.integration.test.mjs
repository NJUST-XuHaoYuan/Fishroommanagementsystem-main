import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { publicCatalogStockWithArrivalDates, PUBLIC_BATCH_ARRIVALS_SQL } from "./public-catalog-arrivals.mjs";

const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
function fixture() {
  const value = structuredClone(stockPricingFixture);
  const fish = (id, extra = {}) => ({ ...value.state.stock[0], id, code: "", inDate: "2026-09-02", ...extra });
  Object.assign(value.state, {
    _publicCatalogPolicySchemaVersion: 1,
    publicCatalogPolicy: { hiddenStockIds: ["hidden"] }, orders: [], shipments: [], bioRecords: [],
    batches: [
      { ...value.state.batches[0], publicArrivalDate: "2026-10-01", supplier: "PRIVATE SUPPLIER", bioFee: 4321.23 },
      { ...value.state.batches[1], arrivalDate: "2026-09-05" },
    ],
    stock: [fish("nj-first"), fish("nj-later", { inDate: "2026-09-03" }),
      fish("moved-j", { subTankId: "tank-j", inDate: "2026-09-04" }),
      fish("legacy-j", { siteId: "jiangyin", subTankId: "tank-j", batchId: "batch-j", inDate: "2026-09-06" }),
      fish("orphan", { batchId: "missing", inDate: "2026-09-07" }),
      fish("sold", { sold: true }), fish("sick", { status: "sick" }), fish("hidden"),
      fish("in-transit", { tankTransfer: { id: "transfer-one", status: "in_transit" } }),
    ],
  });
  return value;
}
async function setup(t) {
  const data = fixture(), s = await startMutableRouteServer(data); t.after(() => s.stop());
  return { ...s, data, catalog: (site = "all") => s.request(`/api/public/catalog?siteId=${site}`) };
}

test("public projection uses batch display dates across current sites and does not publish actual or private batch fields", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const result = await s.catalog(); ok(result);
  const { catalog } = result.body, byId = new Map(catalog.stock.map(item => [item.id, item]));
  assert.deepEqual([...byId.keys()].sort(), ["nj-first", "nj-later", "moved-j", "legacy-j", "orphan"].sort());
  for (const id of ["nj-first", "nj-later", "moved-j"]) assert.equal(byId.get(id).inDate, "2026-10-01");
  assert.equal(byId.get("legacy-j").inDate, "2026-09-05", "legacy batch defaults to actual arrival, not later intake");
  assert.equal(byId.get("orphan").inDate, "2026-09-07", "unmapped legacy fish retain existing fallback");
  assert.equal(byId.get("moved-j").siteId, "jiangyin");
  assert.equal(catalog.batches, undefined);
  assert.doesNotMatch(JSON.stringify(catalog), /PRIVATE SUPPLIER|4321\.23|2026-09-01|2026-09-02|2026-09-03|2026-09-04|publicArrivalDate|arrivalDate/);
  for (const site of ["nanjing", "jiangyin"]) {
    const scoped = await s.catalog(site); ok(scoped);
    assert.deepEqual(scoped.body.catalog.stock, catalog.stock.filter(item => item.siteId === site));
  }
  assert.deepEqual((await s.readPersistedState()).stock, before.stock, "public projection is read-only");
  assert.deepEqual((await s.readPersistedState()).batches, before.batches);
});

test("public grouping and existing Mini Program arrival labels use the same display date", async t => {
  const s = await setup(t), result = await s.catalog(); ok(result);
  const stock = result.body.catalog.stock;
  assert.ok(stock.find(item => item.id === "nj-first").specimenGroupKey);
  assert.equal(stock.find(item => item.id === "nj-first").specimenGroupKey, stock.find(item => item.id === "nj-later").specimenGroupKey);
  const source = await readFile(new URL("../wechat-miniprogram/utils/catalog.js", import.meta.url), "utf8");
  class FixedDate extends Date { static now() { return Date.parse("2026-10-11T00:00:00Z"); } }
  const context = { Date: FixedDate, module: { exports: {} }, require: name => {
    assert.equal(name, "./api"); return { getApiBaseUrl: () => "https://test.example" };
  } };
  vm.runInNewContext(source, context);
  const model = context.module.exports.buildViewModel(result.body.catalog);
  const fish = model.specimens.find(item => item.id === "nj-first");
  assert.equal(fish.inDate, "2026-10-01");
  assert.match(fish.arrivalDate, /2026.*10.*01/);
  assert.equal(fish.daysInStore, 10, "existing arrival-duration display follows the public date");
  assert.equal(model.speciesCards[0].latestArrival, "2026-10-01");
  const timeline = context.module.exports.normalizeTimeline([{ id: "care", date: "2026-09-25", text: "观察" }], fish);
  assert.equal(timeline[0].date, "2026-10-01", "the public arrival event follows the display date");
  assert.equal(timeline[1].date, "2026-09-25", "real maintenance history retains its original time");
  assert.equal(context.module.exports.groupSpecimens(model.specimens).some(group => group.quantity === 2), true);
});

test("editing and resetting display date invalidates cached public catalog without changing stock, actual arrival or cost", async t => {
  const s = await setup(t), token = await s.login("pricing-admin", PRICING_TEST_PASSWORD);
  const before = await s.readPersistedState(); ok(await s.catalog());
  for (const [index, date, expected] of [[0, "2099-01-01", "2099-01-01"], [1, "", "2026-09-01"]]) {
    const batch = (await s.readPersistedState()).batches.find(item => item.id === "batch-n");
    const saved = await s.request("/api/batches/save", { token, body: {
      siteId: "nanjing", batchId: batch.id, expectedRevision: batch.costingRevision || 0,
      expectedLossCount: 0, expectedReceivingRevision: 0, clientMutationId: `public-date-${index}`, mode: "legacy",
      batch: { batchNo: batch.batchNo, supplier: batch.supplier, arrivalDate: batch.arrivalDate, publicArrivalDate: date },
    } }); ok(saved);
    const current = await s.catalog(); ok(current);
    assert.equal(current.body.catalog.stock.find(item => item.id === "nj-first").inDate, expected);
    assert.equal(current.body.catalog.stock.find(item => item.id === "moved-j").inDate, expected);
  }
  const after = await s.readPersistedState(), batch = after.batches.find(item => item.id === "batch-n");
  assert.equal(batch.arrivalDate, "2026-09-01"); assert.equal(batch.bioFee, 4321.23);
  assert.deepEqual(after.stock, before.stock);
});

test("arrival mapping is detached, permits legacy fallback and projects only required batch columns", () => {
  const stock = [{ id: "one", batchId: "known", inDate: "2026-09-20" }, { id: "two", inDate: "2026-09-21" }];
  const copy = structuredClone(stock);
  const result = publicCatalogStockWithArrivalDates(stock, [{ id: "known", arrivalDate: "2026-09-01", publicArrivalDate: "2026-10-01" }]);
  assert.deepEqual(result.map(item => item.inDate), ["2026-10-01", "2026-09-21"]);
  assert.deepEqual(stock, copy); assert.notEqual(result[0], stock[0]);
  assert.match(PUBLIC_BATCH_ARRIVALS_SQL, /'id'.*batch_item ->> 'id'/);
  assert.doesNotMatch(PUBLIC_BATCH_ARRIVALS_SQL, /supplier|bioFee|procurement|jsonb_agg\(batch_item\)/);
});
