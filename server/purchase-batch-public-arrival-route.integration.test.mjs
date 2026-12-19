import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { batchPublicArrivalDate } from "./batch-public-arrival.mjs";

const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const emptyProcurement = () => ({ schemaVersion: 1, currency: "CNY", lines: [], boxes: [],
  fees: { internationalFreight: 0, documentFee: 0, domesticFreight: 0, miscFee: 0, importTax: 0 } });
async function setup(t) {
  const server = await startMutableRouteServer(structuredClone(stockPricingFixture)); t.after(server.stop);
  const tokens = {};
  for (const role of ["admin", "editor", "viewer"]) tokens[role] = await server.login(`pricing-${role}`, PRICING_TEST_PASSWORD);
  let sequence = 0;
  const batch = async id => (await server.readPersistedState()).batches.find(item => item.id === id);
  const body = async (id = "public-date-new", basic = {}, overrides = {}) => {
    const current = await batch(id);
    const mode = current && !current.procurement ? "legacy" : "draft";
    return { siteId: "nanjing", batchId: id, expectedRevision: current?.costingRevision ?? 0,
      clientMutationId: `public-date-${++sequence}`, mode,
      batch: { batchNo: current?.batchNo || "PUBLIC-DATE-NEW", supplier: current?.supplier || "日期测试供应商",
        arrivalDate: current?.arrivalDate || "2026-09-01", ...basic },
      ...(mode === "legacy" ? {} : { procurement: current?.procurement || emptyProcurement() }), ...overrides };
  };
  return { ...server, tokens, batch, body,
    post: (body, role = "editor") => server.request("/api/batches/save", { token: tokens[role], body }) };
}
const unchangedBusiness = (before, after) => {
  for (const key of ["stock", "products", "orders", "shipments", "lossRecords", "bioRecords"]) assert.deepEqual(after[key], before[key], key);
};

test("new batches default to actual arrival and allow a separate display date including future dates", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const create = await s.body(); ok(await s.post(create));
  let saved = await s.batch(create.batchId);
  assert.equal(batchPublicArrivalDate(saved), "2026-09-01");
  assert.equal(saved.publicArrivalDate, undefined);
  ok(await s.post(await s.body(create.batchId, { arrivalDate: "2026-08-30" })));
  assert.equal(batchPublicArrivalDate(await s.batch(create.batchId)), "2026-08-30");
  const change = await s.body(create.batchId, { publicArrivalDate: " 2099-02-28 " });
  assert.equal((await s.post(change)).response.status, 403);
  const result = await s.post(change, "admin"); ok(result);
  saved = await s.batch(create.batchId);
  assert.equal(saved.publicArrivalDate, "2099-02-28"); assert.equal(saved.arrivalDate, "2026-08-30");
  assert.equal(batchPublicArrivalDate(saved), "2099-02-28");
  assert.equal(result.body.operationLog.operator, "pricing-admin");
  assert(Number.isFinite(Date.parse(result.body.operationLog.time)));
  assert.deepEqual(result.body.operationLog.publicArrivalDateChange, {
    before: { value: "", effectiveDate: "2026-08-30", followsActual: true },
    after: { value: "2099-02-28", effectiveDate: "2099-02-28", followsActual: false },
  });
  const replay = await s.post(change, "admin"); ok(replay); assert.equal(replay.body.replayed, true);
  unchangedBusiness(before, await s.readPersistedState());
});

test("older-client omission preserves overrides; explicit empty restores actual date and received history records each change", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const first = await s.post(await s.body("batch-n", { publicArrivalDate: "2026-10-12" }), "admin"); ok(first);
  const firstBatch = await s.batch("batch-n");
  assert.equal(firstBatch.arrivalDate, "2026-09-01"); assert.equal(firstBatch.totalCost, 1000);
  const detail = await s.request("/api/batches/detail?siteId=nanjing&batchId=batch-n", { token: s.tokens.admin }); ok(detail);
  assert.equal(detail.body.batch.publicArrivalDate, "2026-10-12"); assert.equal(detail.body.batch.arrivalDate, "2026-09-01");
  assert.deepEqual(firstBatch.costRevisions[0].before.basic.publicArrivalDate, "");
  assert.equal(firstBatch.costRevisions[0].after.basic.publicArrivalDate, "2026-10-12");
  ok(await s.post(await s.body("batch-n", { notes: "old client omitted date" }), "admin"));
  assert.equal((await s.batch("batch-n")).publicArrivalDate, "2026-10-12");
  const reset = await s.post(await s.body("batch-n", { publicArrivalDate: " " }), "admin"); ok(reset);
  const saved = await s.batch("batch-n");
  assert.equal(saved.publicArrivalDate, ""); assert.equal(batchPublicArrivalDate(saved), "2026-09-01");
  assert.equal(saved.arrivalDate, "2026-09-01"); assert.equal(saved.totalCost, 1000);
  assert.equal(saved.bioFee, firstBatch.bioFee); assert.equal(saved.shippingFee, firstBatch.shippingFee);
  assert.equal(reset.body.operationLog.publicArrivalDateChange.before.effectiveDate, "2026-10-12");
  assert.equal(reset.body.operationLog.publicArrivalDateChange.after.followsActual, true);
  unchangedBusiness(before, await s.readPersistedState());
});

test("display dates reject malformed values without relaxing actual-arrival, site or received-admin restrictions", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  for (const value of [null, 20261207, [], {}, "2026-02-30", "2025-02-29", "2026-13-01", "26-12-07", "2026-12-07T00:00:00Z", "12/07/2026"]) {
    const result = await s.post(await s.body("batch-n", { publicArrivalDate: value }), "admin");
    assert.equal(result.response.status, 400, JSON.stringify(result.body));
    assert.equal(result.body.code, "BATCH_PUBLIC_ARRIVAL_INVALID");
  }
  assert.equal((await s.post(await s.body("batch-n", { publicArrivalDate: "2099-01-01", arrivalDate: "2099-01-01" }), "admin")).response.status, 400);
  assert.equal((await s.post(await s.body("batch-n", { publicArrivalDate: "2026-10-12" }))).response.status, 403);
  assert.equal((await s.post(await s.body(), "viewer")).response.status, 403);
  assert.equal((await s.post(await s.body("batch-j", { publicArrivalDate: "2026-10-12" }))).response.status, 404);
  assert.deepEqual((await s.readPersistedState()).batches, before.batches);
  assert.deepEqual((await s.readPersistedState()).operationLogs, before.operationLogs);
});

test("concurrent editors cannot overwrite display dates and old full-state patches cannot bypass the dedicated save", async t => {
  const s = await setup(t);
  const a = await s.body("batch-n", { publicArrivalDate: "2026-10-12" });
  const b = await s.body("batch-n", { publicArrivalDate: "2026-10-13" });
  const result = await Promise.all([s.post(a, "admin"), s.post(b, "admin")]);
  assert.deepEqual(result.map(row => row.response.status).sort(), [200, 409]);
  assert.equal((await s.batch("batch-n")).costRevisions.length, 1);
  const state = await s.readPersistedState();
  const patch = await s.request("/api/state/patch", { token: s.tokens.admin,
    body: { patch: { batches: state.batches.map(batch => batch.id === "batch-n" ? { ...batch, publicArrivalDate: "2026-10-14" } : batch) }, basePatch: { batches: state.batches } } });
  assert.equal(patch.response.status, 409);
  assert.equal(patch.body.code, "BATCH_COSTING_DEDICATED_REQUIRED");
  assert.deepEqual((await s.readPersistedState()).batches, state.batches);
});

test("the dedicated display-date action preserves confirmed procurement, receipt history and fish costs byte-for-byte", async t => {
  const s = await setup(t);
  const procurement = { ...emptyProcurement(), lines: [{ id: "line-a", productId: "price-product", quantity: 1, unitPrice: 200, taxWeightPercent: 100 }],
    boxes: [{ id: "box-a", boxNo: "A", items: [{ id: "item-a", lineId: "line-a", quantity: 1, weightPercent: 100 }] }],
    fees: { internationalFreight: 30, documentFee: 1, domesticFreight: 2, miscFee: 3, importTax: 4 } };
  ok(await s.post(await s.body("public-date-new", {}, { mode: "confirm", procurement })));
  ok(await s.request("/api/batches/receive", { token: s.tokens.editor, body: {
    siteId: "nanjing", batchId: "public-date-new", expectedRevision: 0, expectedCostingRevision: 1,
    clientMutationId: "display-date-receipt", date: "2026-09-02",
    entries: [{ boxId: "box-a", itemId: "item-a", stockedQuantity: 1, lostQuantity: 0, subTankId: "tank-n" }],
    proofPhotos: [], reason: "", notes: "",
  } }));
  const before = await s.readPersistedState(), original = await s.batch("public-date-new");
  const request = { siteId: "nanjing", batchId: original.id, expectedRevision: original.costingRevision,
    expectedReceivingRevision: original.receiving.revision, clientMutationId: "display-only-one",
    mode: "publicArrivalDate", batch: { publicArrivalDate: "2099-02-28" } };
  assert.equal((await s.post(request)).response.status, 403);
  assert.equal((await s.post({ ...request, expectedReceivingRevision: 0 }, "admin")).response.status, 409);
  const saved = await s.post(request, "admin"); ok(saved);
  const persisted = await s.readPersistedState(), updated = await s.batch(original.id);
  for (const key of ["procurement", "receiving", "arrivalDate", "bioFee", "shippingFee", "totalCost", "stockedCount", "lossCount"]) assert.deepEqual(updated[key], original[key], key);
  unchangedBusiness(before, persisted);
  assert.equal(updated.publicArrivalDate, "2099-02-28");
  assert.deepEqual(saved.body.stockCostUpdates, []); assert.equal(saved.body.recalculationSummary.status, "unchanged");
  const replay = await s.post(request, "admin"); ok(replay); assert.equal(replay.body.replayed, true);
  assert.deepEqual(replay.body.stockCostUpdates, []); assert.deepEqual(await s.readPersistedState(), persisted);
  const audit = updated.costRevisions.at(-1);
  assert.deepEqual(audit.before.basic, { publicArrivalDate: "" }); assert.deepEqual(audit.after.basic, { publicArrivalDate: "2099-02-28" });
  assert.equal(audit.before.procurement, undefined); assert.equal(audit.after.procurement, undefined); assert.deepEqual(audit.fishChanges, []);
  const refreshed = { ...request, expectedRevision: updated.costingRevision, clientMutationId: "display-only-two", batch: { publicArrivalDate: "2026-10-12" } };
  const concurrent = await Promise.all([s.post(refreshed, "admin"), s.post({ ...refreshed, clientMutationId: "display-only-three", batch: { publicArrivalDate: "2026-10-13" } }, "admin")]);
  assert.deepEqual(concurrent.map(row => row.response.status).sort(), [200, 409]);
});

test("the dedicated display-date action rejects extra fields, creation and unauthorized updates", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const request = { siteId: "nanjing", batchId: "batch-n", expectedRevision: 0, expectedReceivingRevision: 0,
    clientMutationId: "display-only-invalid", mode: "publicArrivalDate", batch: { publicArrivalDate: "2026-10-12" } };
  for (const overrides of [{ batch: {} }, { batch: { ...request.batch, arrivalDate: "2026-08-01" } },
    { batch: { ...request.batch, bioFee: 1 } }, { procurement: emptyProcurement() }, { expectedLossCount: 0 }]) {
    assert.equal((await s.post({ ...request, ...overrides }, "admin")).response.status, 400);
  }
  assert.equal((await s.post({ ...request, batchId: "missing-batch" }, "admin")).response.status, 404);
  assert.equal((await s.post(request, "viewer")).response.status, 403);
  assert.deepEqual((await s.readPersistedState()).batches, before.batches);
  ok(await s.post(await s.body()));
  await s.patchTestPersonnel("pricing-editor", { permissions: { batches: { create: true, update: false } } });
  assert.equal((await s.post({ ...request, batchId: "public-date-new", expectedRevision: 1 })).response.status, 403);
  assert.equal((await s.batch("public-date-new")).publicArrivalDate, undefined);
});
