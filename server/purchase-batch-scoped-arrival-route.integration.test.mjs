import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

const fish = { scope: "fish", id: "follower" };
const product = { scope: "product", id: "price-product" };
const species = { scope: "species", id: "price-species" };
const siteId = "nanjing";
const primary = state => state.batches.find(batch => batch.id === "batch-n");
const ok = result => {
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
};

async function setup(t) {
  const fixture = structuredClone(stockPricingFixture);
  const { state } = fixture;
  // Same site and a shared product, plus a species found only in the second batch.
  state.batches.push({ ...primary(state), id: "second", batchNo: "SECOND", stockedCount: 2 });
  state.species.push({ id: "second-species", name: "蓝吊" });
  state.products.push({ ...state.products[0], id: "second-product", speciesId: "second-species", name: "蓝吊" });
  state.stock.push(
    { ...state.stock[0], id: "same-product-elsewhere", batchId: "second", code: "ELSE-1" },
    { ...state.stock[0], id: "second-fish", batchId: "second", productId: "second-product", code: "ELSE-2" },
  );
  const server = await startMutableRouteServer(fixture);
  t.after(server.stop);
  const admin = await server.login("pricing-admin", PRICING_TEST_PASSWORD);
  const editor = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  let seq = 0;
  const body = async (target, publicArrivalDate, batchId = "batch-n") => {
    const batch = (await server.readPersistedState()).batches.find(item => item.id === batchId);
    return { siteId, batchId, expectedRevision: batch.costingRevision ?? 0, expectedReceivingRevision: batch.receiving?.revision ?? 0,
      clientMutationId: `scope-date-${++seq}`, mode: "publicArrivalDate", batch: { publicArrivalDate }, ...(target ? { target } : {}) };
  };
  const post = (data, token = admin) => server.request("/api/batches/save", { token, body: data });
  const options = (token = admin, batchId = "batch-n") =>
    server.request(`/api/batches/arrival-options?siteId=${siteId}&batchId=${batchId}`, { token });
  return { ...server, admin, editor, body, post, options };
}

test("arrival options and writes are authorized per batch, even when products overlap on the same site", async t => {
  const s = await setup(t);
  assert.equal((await s.options(s.editor)).response.status, 403);
  assert.equal((await s.options(s.admin, "batch-j")).response.status, 404);
  const { targets } = ok(await s.options());
  assert.deepEqual(targets.species.map(item => item.id), [species.id]);
  assert.deepEqual(targets.product.map(item => item.id).sort(), ["other-product", product.id]);
  assert.ok(targets.fish.some(item => item.id === fish.id));
  assert.ok(!targets.fish.some(item => ["second-fish", "same-product-elsewhere", "PRIVATE_JY_FOLLOWER"].includes(item.id)));

  const before = await s.readPersistedState();
  for (const target of [species, product, fish]) {
    assert.equal((await s.post(await s.body(target, "2026-10-02"), s.editor)).response.status, 403);
  }
  for (const target of [{ scope: "species", id: "second-species" }, { scope: "product", id: "second-product" },
    { scope: "fish", id: "same-product-elsewhere" }, { scope: "fish", id: "PRIVATE_JY_FOLLOWER" }]) {
    const result = await s.post(await s.body(target, "2026-10-02"));
    assert.ok([400, 404, 409].includes(result.response.status), JSON.stringify(result.body));
  }
  assert.deepEqual(await s.readPersistedState(), before);
});

test("legacy batch keeps narrower overrides when updating defaults, and resets each scope independently", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const save = async (target, date) => ok(await s.post(await s.body(target, date)));
  await save(fish, "2026-11-04");
  await save(product, "2026-11-03");
  await save(species, "2026-11-02");
  await save(undefined, "2026-11-01");
  const { targets } = ok(await s.options());
  const scoped = [species, product, fish].map(target => targets[target.scope].find(option => option.id === target.id));
  assert.deepEqual(scoped.map(row => row.fallbackDate), ["2026-11-01", "2026-11-02", "2026-11-03"]);
  assert.deepEqual(scoped.map(row => row.fallbackScope), ["batch", "species", "product"]);
  assert.deepEqual(scoped.map(row => row.value), ["2026-11-02", "2026-11-03", "2026-11-04"]);
  assert.equal(targets.batch.preservedCount, targets.batch.count);
  assert.equal(scoped[0].preservedCount, scoped[1].count);
  assert.equal(scoped[1].preservedCount, 1);
  const persisted = await s.readPersistedState(), batch = primary(persisted);
  assert.equal(batch.publicArrivalDate, "2026-11-01");
  assert.equal(batch.arrivalDate, primary(before).arrivalDate);
  assert.equal(batch.publicArrivalOverrides.fish[fish.id], "2026-11-04");
  assert.equal(batch.publicArrivalOverrides.product[product.id], "2026-11-03");
  assert.equal(batch.publicArrivalOverrides.species[species.id], "2026-11-02");
  assert.deepEqual(persisted.batches.filter(item => item.id !== batch.id), before.batches.filter(item => item.id !== batch.id));
  assert.equal(persisted.operationLogs.length, before.operationLogs.length + 4);
  const audit = persisted.operationLogs.at(-1);
  assert.equal(audit.operator, "pricing-admin");
  assert.match(JSON.stringify(audit), /follower/);
  assert.match(JSON.stringify(audit), /2026-11-04/);
  for (const target of [fish, product, species]) {
    await save(target, "");
    const reset = primary(await s.readPersistedState());
    assert.equal(reset.publicArrivalOverrides?.[target.scope]?.[target.id], undefined);
    assert.equal(reset.publicArrivalDate, "2026-11-01");
  }
  assert.deepEqual((await s.readPersistedState()).stock, before.stock);
});

test("invalid scoped requests cannot update the whole batch, inject fields or edit procurement data", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const valid = await s.body(product, "2026-10-02");
  for (const target of [null, [], {}, { scope: "all", id: "follower" }, { ...fish, id: " " },
    { ...fish, id: [fish.id] }, { ...fish, batchId: "second" }]) {
    assert.equal((await s.post({ ...valid, target })).response.status, 400, JSON.stringify(target));
  }
  for (const batch of [{ publicArrivalDate: "2026-02-29" }, { ...valid.batch, arrivalDate: "2026-09-02" },
    { ...valid.batch, publicArrivalOverrides: { product: { [product.id]: "2026-11-02" } } }]) {
    assert.equal((await s.post({ ...valid, batch })).response.status, 400);
  }
  const { batchNo, supplier, arrivalDate } = primary(before);
  assert.equal((await s.post({ ...valid, mode: "legacy", batch: { batchNo, supplier, arrivalDate, ...valid.batch } })).response.status, 400);
  const patch = { batches: before.batches.map(item => item.id === "batch-n"
    ? { ...item, publicArrivalOverrides: { fish: { [fish.id]: "2026-11-02" } } } : item) };
  assert.equal((await s.request("/api/state/patch", { token: s.admin,
    body: { patch, basePatch: { batches: before.batches } } })).response.status, 409);
  assert.deepEqual(await s.readPersistedState(), before);
});

test("received batch checks both revisions, replays safely and leaves procurement and fish costs intact", async t => {
  const s = await setup(t), batchId = "scoped-received";
  ok(await s.post({ siteId, batchId, expectedRevision: 0, clientMutationId: "scope-create", mode: "confirm",
    batch: { batchNo: "SCOPED", supplier: "测试供应商", arrivalDate: "2026-09-01" },
    procurement: { schemaVersion: 1, currency: "CNY",
      lines: [{ id: "line", productId: product.id, quantity: 2, unitPrice: 200, taxWeightPercent: 100 }],
      boxes: [{ id: "box", boxNo: "A", items: [{ id: "item", lineId: "line", quantity: 2, weightPercent: 100 }] }],
      fees: { internationalFreight: 30, documentFee: 1, domesticFreight: 2, miscFee: 3, importTax: 4 } } }));
  ok(await s.request("/api/batches/receive", { token: s.editor, body: {
    siteId, batchId, expectedRevision: 0, expectedCostingRevision: 1, clientMutationId: "scope-receive", date: "2026-09-02",
    entries: [{ boxId: "box", itemId: "item", stockedQuantity: 2, lostQuantity: 0, subTankId: "tank-n" }],
    proofPhotos: [], reason: "", notes: "",
  } }));
  const before = await s.readPersistedState();
  const request = await s.body(product, "2099-06-01", batchId);
  assert.equal((await s.post({ ...request, expectedReceivingRevision: 0 })).response.status, 409);
  assert.equal((await s.post({ ...request, expectedRevision: 0 })).response.status, 409);
  const saved = ok(await s.post(request));
  assert.deepEqual(saved.stockCostUpdates, []);
  const after = await s.readPersistedState();
  assert.equal(ok(await s.post(request)).replayed, true);
  assert.equal((await s.post({ ...request, target: species })).response.status, 409);
  assert.deepEqual(await s.readPersistedState(), after);
  const received = state => state.batches.find(batch => batch.id === batchId);
  for (const key of ["arrivalDate", "publicArrivalDate", "receiving", "procurement", "stockedCount", "lossCount", "bioFee", "shippingFee", "totalCost"]) {
    assert.deepEqual(received(after)[key], received(before)[key], key);
  }
  for (const key of ["stock", "products", "orders", "shipments", "lossRecords", "bioRecords"]) assert.deepEqual(after[key], before[key], key);
  const concurrent = await Promise.all([await s.body(product, "2026-10-01", batchId), await s.body(species, "2026-10-02", batchId)]
    .map(body => s.post(body)));
  assert.deepEqual(concurrent.map(result => result.response.status).sort(), [200, 409]);
});
