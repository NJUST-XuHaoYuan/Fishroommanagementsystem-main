import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { crossSiteFulfillmentFixture } from "./test-support/cross-site-fulfillment-fixture.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";
import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";

const route = "/api/stock/off-tank-treatment";
const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const rejected = result => assert.ok(result.response.status >= 400 && result.response.status < 500, JSON.stringify(result.body));
const conflict = (result, code = "OFF_TANK_STALE") => {
  assert.equal(result.response.status, 409, JSON.stringify(result.body)); assert.equal(result.body.code, code);
};
const byId = (state, id = "follower") => state.stock.find(item => item.id === id);
const audits = (state, id = "follower") => state.bioRecords.filter(record => record.stockItemId === id && record.sourceType === "offTankTreatment");
let sequence = 0;

function fixture() {
  const data = structuredClone(stockPricingFixture), base = { ...data.state.stock[0], status: "sick" };
  Object.assign(data.state, {
    orders: [], shipments: [{ id: "already-out", siteId: "nanjing", orderId: "old-order", status: "outbound", itemStockIds: ["outbound"] }],
    logs: [], checks: [], bioRecords: [], operationLogs: [],
    stock: [
      { ...base }, { ...base, id: "follower-stale", code: "SECOND" }, { ...base, id: "third", code: "THIRD" },
      { ...base, id: "healthy", status: "healthy" }, { ...base, id: "lost", lost: true },
      { ...base, id: "never-entered", neverEnteredTank: true },
      { ...base, id: "transit", tankTransfer: { id: "transfer-old", status: "in_transit", fromSubTankId: "tank-n" } },
      { ...base, id: "outbound", sold: true }, { ...base, id: "sold-held", sold: true },
      { ...base, id: "foreign", code: "PRIVATE_JY_FISH", siteId: "jiangyin", subTankId: "tank-j", batchId: "batch-j" },
    ],
  });
  data.state.personnel.find(person => person.id === "pricing-editor").permissions.lossRecords = { create: true, update: true };
  return data;
}

async function setup(t, data = fixture()) {
  const s = await startMutableRouteServer(data); t.after(s.stop);
  const tokens = {};
  for (const role of ["admin", "editor", "viewer"]) tokens[role] = await s.login(`pricing-${role}`, PRICING_TEST_PASSWORD);
  const post = (path, body, role = "editor") => s.request(path, { token: tokens[role], body });
  const save = (body, role = "editor") => post(route, body, role);
  const inspect = (id = "follower", role = "editor") => s.request(`${route}?stockItemId=${encodeURIComponent(id)}`, { token: tokens[role] });
  const bodyFor = async (id = "follower", action = "start", bucketNo = "B-01", extra = {}) => {
    const item = byId(await s.readPersistedState(), id);
    return { stockItemId: id, action, bucketNo, expectedRevision: item.offTankTreatmentRevision || "",
      expectedSubTankId: item.subTankId, clientMutationId: `offtank-route-${++sequence}`, ...extra };
  };
  const start = async (id = "follower", bucket = "B-01", extra = {}, role = "editor") => save(await bodyFor(id, "start", bucket, extra), role);
  const writeStock = async (patch, id = "follower") => {
    const state = await s.readPersistedState(), change = { upsert: [{ ...byId(state, id), ...patch }], deleteIds: [] };
    return post("/api/stock/save", { ...change, ...buildStockMutationExpectation(state, change) }, "admin");
  };
  return { ...s, tokens, post, save, inspect, bodyFor, start, writeStock };
}

test("save and reopen retain normalized bucket, original tank and authenticated private audit", async t => {
  const s = await setup(t), before = await s.readPersistedState();
  const result = await s.start("follower", "  ｂ-０１  ", { operator: "forged", startedAt: "1900-01-01", siteId: "jiangyin",
    subTankId: "tank-j", offTankTreatment: { id: "forged", bucketNo: "BAD" } }); ok(result);
  const reopened = await s.inspect(); ok(reopened);
  const item = reopened.body.stockItem, treatment = reopened.body.treatment;
  assert.equal(treatment.bucketNo, "B-01"); assert.equal(treatment.siteId, "nanjing"); assert.equal(treatment.originSubTankId, "tank-n");
  assert.equal(treatment.operator, "pricing-editor"); assert.notEqual(treatment.id, "forged"); assert.notEqual(treatment.startedAt, "1900-01-01");
  assert.equal(treatment.revision, reopened.body.revision); assert.equal(item.offTankTreatmentRevision, treatment.revision);
  assert.equal(item.subTankId, "tank-n"); assert.equal(item.siteId, "nanjing"); assert.equal(item.status, "sick");
  assert.equal(result.body.bioRecord.sourceType, "offTankTreatment"); assert.equal(result.body.bioRecord.publicHidden, true);
  assert.equal(result.body.bioRecord.operator, "pricing-editor"); assert.equal(result.body.operationLog.operator, "pricing-editor");
  const after = await s.readPersistedState();
  assert.deepEqual(byId(after).offTankTreatment, treatment); assert.equal(audits(after).length, 1);
  for (const key of ["orders", "shipments", "batches", "tankGroups"]) assert.deepEqual(after[key], before[key]);
});

test("bucket occupancy is site scoped, normalized, requires exact confirmation and keeps 01 distinct from 1", async t => {
  const s = await setup(t); ok(await s.start());
  const body = await s.bodyFor("follower-stale", "start", "ｂ-０１");
  const warned = await s.save(body); conflict(warned, "OFF_TANK_BUCKET_OCCUPIED");
  assert.equal(warned.body.bucketNo, "B-01"); assert.deepEqual(warned.body.occupants.map(row => row.stockItemId), ["follower"]);
  assert.equal(warned.body.occupants[0].productName, "联动价格测试");
  ok(await s.save({ ...body, acknowledgedOccupantIds: ["follower"] }));
  ok(await s.start("foreign", "B-01", {}, "admin"));
  const nanjing = await s.inspect(); ok(nanjing); assert.doesNotMatch(JSON.stringify(nanjing.body.buckets), /PRIVATE_JY_FISH|foreign/);
  assert.deepEqual(nanjing.body.buckets[0].occupants.map(row => row.stockItemId).sort(), ["follower", "follower-stale"]);
  const jiangyin = await s.inspect("foreign", "admin"); ok(jiangyin); assert.deepEqual(jiangyin.body.buckets[0].occupants.map(row => row.stockItemId), ["foreign"]);
  ok(await s.save(await s.bodyFor("follower", "changeBucket", "01")));
  ok(await s.start("third", "1"));
  assert.deepEqual((await s.inspect()).body.buckets.map(row => row.bucketNo).sort(), ["01", "1", "B-01"]);
});

test("occupants changing after a warning require renewed confirmation, including a newly empty bucket", async t => {
  const s = await setup(t); ok(await s.start());
  const waiting = await s.bodyFor("third"); conflict(await s.save(waiting), "OFF_TANK_BUCKET_OCCUPIED");
  ok(await s.start("follower-stale", "B-01", { acknowledgedOccupantIds: ["follower"] }));
  const stale = await s.save({ ...waiting, acknowledgedOccupantIds: ["follower"] }); conflict(stale, "OFF_TANK_OCCUPANCY_CHANGED");
  assert.deepEqual(stale.body.occupants.map(row => row.stockItemId).sort(), ["follower", "follower-stale"]);
  ok(await s.save(await s.bodyFor("follower", "end"))); ok(await s.save(await s.bodyFor("follower-stale", "end")));
  const empty = await s.save({ ...waiting, acknowledgedOccupantIds: ["follower", "follower-stale"] }); conflict(empty, "OFF_TANK_OCCUPANCY_CHANGED");
  assert.deepEqual(empty.body.occupants, []);
  ok(await s.save({ ...waiting, acknowledgedOccupantIds: [] }));
  assert.equal(audits(await s.readPersistedState(), "third").length, 1);
});

test("concurrent first occupants cannot silently share an empty bucket and normalized no-op changes add no history", async t => {
  const s = await setup(t), first = await s.bodyFor(), second = await s.bodyFor("follower-stale");
  const results = await Promise.all([s.save(first), s.save(second)]);
  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
  const winner = results.find(result => result.response.status === 200).body.stockItem.id;
  const warned = results.find(result => result.response.status === 409); assert.equal(warned.body.code, "OFF_TANK_BUCKET_OCCUPIED");
  assert.deepEqual(warned.body.occupants.map(item => item.stockItemId), [winner]);
  const before = await s.readPersistedState();
  rejected(await s.save(await s.bodyFor(winner, "changeBucket", "  ｂ-０１  ")));
  assert.deepEqual(await s.readPersistedState(), before);
});

test("change/end use CAS, retries return current state, and the tombstone prevents empty-revision ABA", async t => {
  const s = await setup(t), initial = await s.bodyFor(); ok(await s.save(initial));
  const original = (await s.inspect()).body.treatment;
  const replay = await s.save(initial); ok(replay); assert.equal(replay.body.idempotent, true);
  const change = await s.bodyFor("follower", "changeBucket", "B-02");
  const concurrent = await Promise.all([s.save(change), s.save({ ...change, bucketNo: "B-03", clientMutationId: "another-change" })]);
  assert.deepEqual(concurrent.map(row => row.response.status).sort(), [200, 409]);
  const changed = (await s.inspect()).body.treatment;
  assert.equal(changed.id, original.id); assert.equal(changed.startedAt, original.startedAt); assert.notEqual(changed.revision, original.revision);
  ok(await s.save(await s.bodyFor("follower", "end")));
  const ended = await s.inspect(); ok(ended); assert.equal(ended.body.treatment, null); assert.ok(ended.body.revision);
  assert.deepEqual(ended.body.buckets, []);
  conflict(await s.save({ ...initial, clientMutationId: "aba-empty-revision" }));
  const oldReplay = await s.save(initial); ok(oldReplay); assert.equal(oldReplay.body.idempotent, true); assert.equal(oldReplay.body.stockItem.offTankTreatment, null);
  assert.equal(audits(await s.readPersistedState()).length, 3);
  ok(await s.start()); assert.equal(audits(await s.readPersistedState()).length, 4);
  conflict(await s.save({ ...initial, bucketNo: "DIFFERENT" }));
});

test("validation rejects malformed requests and fish outside physical stock without side effects", async t => {
  const s = await setup(t), before = await s.readPersistedState(), valid = await s.bodyFor();
  for (const bucketNo of [null, 1, [], {}, "", " ", "A B", "A/B", "x".repeat(33)]) rejected(await s.save({ ...valid, bucketNo }));
  for (const extra of [{ action: "remove" }, { expectedRevision: undefined }, { expectedRevision: 0 }, { expectedSubTankId: undefined },
    { expectedSubTankId: "tank-j" }, { clientMutationId: "" }, { acknowledgedOccupantIds: "follower" }, { acknowledgedOccupantIds: [1] }]) rejected(await s.save({ ...valid, ...extra }));
  for (const id of ["healthy", "lost", "transit", "outbound", "never-entered"]) conflict(await s.start(id));
  conflict(await s.save(await s.bodyFor("follower", "changeBucket"))); conflict(await s.save(await s.bodyFor("follower", "end")));
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.start("sold-held"));
});

test("fresh permissions, site scope and disabled accounts guard both requests and idempotent retries", async t => {
  const s = await setup(t), body = await s.bodyFor();
  assert.equal((await s.request(route, { body })).response.status, 401);
  assert.equal((await s.save(body, "viewer")).response.status, 403); assert.equal((await s.inspect("follower", "viewer")).response.status, 403);
  assert.equal((await s.start("foreign")).response.status, 403); assert.equal((await s.inspect("foreign")).response.status, 403);
  ok(await s.save(body)); const before = await s.readPersistedState();
  await s.patchTestPersonnel("pricing-editor", { permissions: {} });
  assert.equal((await s.save(body)).response.status, 403); assert.equal((await s.inspect()).response.status, 403);
  await s.patchTestPersonnel("pricing-editor", { permissions: { daily: { update: true } }, visibleSiteIds: ["jiangyin"] });
  assert.equal((await s.save(body)).response.status, 403);
  await s.patchTestPersonnel("pricing-editor", { visibleSiteIds: ["nanjing"], accountEnabled: false });
  assert.ok([401, 403].includes((await s.save(body)).response.status));
  assert.deepEqual((await s.readPersistedState()).stock, before.stock); assert.deepEqual((await s.readPersistedState()).bioRecords, before.bioRecords);
});

test("a recovered fish can end treatment; recovery does not silently release its occupied bucket", async t => {
  const s = await setup(t); ok(await s.start()); const fish = byId(await s.readPersistedState());
  ok(await s.post("/api/bio-records/save", { action: "saveDetails", stockItemId: fish.id, expectedSubTankId: fish.subTankId,
    expectedDetails: { status: fish.status, feeding: stockFeeding(fish), feedingType: stockFeedingType(fish), diseaseNote: stockDiseaseNote(fish) }, details: { healthStatus: "healthy" } }));
  const recovered = await s.inspect(); ok(recovered); assert.equal(recovered.body.stockItem.status, "healthy"); assert.equal(recovered.body.treatment.bucketNo, "B-01");
  ok(await s.save(await s.bodyFor("follower", "end"))); assert.equal((await s.inspect()).body.treatment, null);
});

test("ordinary stock forms cannot forge, erase or revive server-owned treatment placement", async t => {
  const s = await setup(t); ok(await s.start()); const active = byId(await s.readPersistedState());
  ok(await s.writeStock({ offTankTreatment: undefined, offTankTreatmentRevision: undefined, notes: "旧表单保存" }));
  assert.deepEqual(byId(await s.readPersistedState()).offTankTreatment, active.offTankTreatment);
  ok(await s.writeStock({ offTankTreatment: { ...active.offTankTreatment, bucketNo: "FORGED" }, offTankTreatmentRevision: "forged", notes: "注入测试" }));
  assert.deepEqual(byId(await s.readPersistedState()).offTankTreatment, active.offTankTreatment);
  const state = await s.readPersistedState(), forged = state.stock.map(item => item.id === active.id ? { ...item, offTankTreatment: null, offTankTreatmentRevision: "" } : item);
  const legacy = await s.post("/api/state/patch", { patch: { stock: forged }, basePatch: { stock: state.stock } }, "admin");
  if (legacy.response.status !== 200) rejected(legacy);
  assert.deepEqual(byId(await s.readPersistedState()).offTankTreatment, active.offTankTreatment);
  ok(await s.save(await s.bodyFor("follower", "end"))); const ended = byId(await s.readPersistedState());
  ok(await s.writeStock({ offTankTreatment: active.offTankTreatment, offTankTreatmentRevision: active.offTankTreatmentRevision, notes: "结束后旧表单保存" }));
  assert.equal(byId(await s.readPersistedState()).offTankTreatment, null); assert.equal(byId(await s.readPersistedState()).offTankTreatmentRevision, ended.offTankTreatmentRevision);
  ok(await s.writeStock({ offTankTreatment: active.offTankTreatment, offTankTreatmentRevision: active.offTankTreatmentRevision, notes: "伪造治疗测试" }, "third"));
  assert.equal(byId(await s.readPersistedState(), "third").offTankTreatment, undefined);
});

test("generated treatment history cannot be edited or deleted through manual-record routes", async t => {
  const s = await setup(t); ok(await s.start()); const before = await s.readPersistedState(), record = audits(before)[0];
  for (const action of ["delete", "updateTime"]) {
    const result = await s.post("/api/bio-records/save", { action, stockItemId: "follower", recordId: record.id, expectedRecord: record, record: { date: "2020-01-01T10:00:00" } }, "admin");
    rejected(result); assert.equal(result.body.code, "SYSTEM_BIO_RECORD_IMMUTABLE");
  }
  assert.deepEqual((await s.readPersistedState()).bioRecords, before.bioRecords);
});

test("new tank-group maintenance excludes bucket fish while edits retain already-synced historical targets", async t => {
  const data = fixture();
  data.state.logs = [{ id: "historical-log", siteId: "nanjing", tankGroupId: "group-n", date: "2026-11-01T10:00:00", action: "换水", notes: "原养护", operator: "original", syncedStockItemIds: ["follower", "follower-stale"] }];
  data.state.bioRecords = ["follower", "follower-stale"].map(id => ({ id: `history-${id}`, stockItemId: id, siteId: "nanjing", date: "2026-11-01T10:00:00", text: "原养护", photos: [], videos: [], sourceType: "dailyLog", sourceLogId: "historical-log", operator: "original" }));
  const s = await setup(t, data); ok(await s.start());
  ok(await s.post("/api/daily-logs/save", { log: { id: "new-group-log", siteId: "nanjing", tankGroupId: "group-n", date: "2026-12-10T10:00:00", action: "换水", notes: "本次换水" } }));
  let state = await s.readPersistedState();
  assert.equal(state.bioRecords.some(record => record.sourceLogId === "new-group-log" && record.stockItemId === "follower"), false);
  assert.equal(state.bioRecords.some(record => record.sourceLogId === "new-group-log" && record.stockItemId === "follower-stale"), true);
  ok(await s.post("/api/daily-logs/save", { log: { ...state.logs.find(log => log.id === "historical-log"), notes: "补充原记录" } }));
  state = await s.readPersistedState();
  assert.deepEqual(state.bioRecords.filter(record => record.sourceLogId === "historical-log").map(record => record.stockItemId).sort(), ["follower", "follower-stale"]);
});

test("loss ends bucket occupancy with audit and later inventory restoration does not revive treatment", async t => {
  const s = await setup(t); ok(await s.start()); const fish = byId(await s.readPersistedState());
  ok(await s.post("/api/maintenance/save", { mode: "loss", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)],
    clientMutationId: "offtank-loss", lossDate: "2026-12-10", lossReason: "测试损耗", lossProof: ["/uploads/loss.jpg"] }));
  const after = await s.readPersistedState(); assert.equal(byId(after).lost, true); assert.equal(byId(after).offTankTreatment, null);
  assert.ok(audits(after).some(record => record.treatmentAction === "end" && record.treatmentReason === "损耗"));
  assert.deepEqual((await s.inspect()).body.buckets, []);
  ok(await s.writeStock({ lost: false })); assert.equal(byId(await s.readPersistedState()).offTankTreatment, null);
});

test("transfer issue releases the bucket and receipt does not revive treatment", async t => {
  const s = await setup(t); ok(await s.start()); let fish = byId(await s.readPersistedState());
  ok(await s.post("/api/maintenance/save", { mode: "transferIssue", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)],
    clientMutationId: "offtank-transfer", moveNotes: "换缸测试" }));
  let state = await s.readPersistedState(); fish = byId(state);
  assert.equal(fish.tankTransfer.status, "in_transit"); assert.equal(fish.offTankTreatment, null);
  assert.ok(audits(state).some(record => record.treatmentReason === "移缸")); assert.deepEqual((await s.inspect()).body.buckets, []);
  ok(await s.post("/api/maintenance/save", { mode: "transferReceive", items: [{ stockItemId: fish.id, transferId: fish.tankTransfer.id }],
    targetSubTankId: "tank-n", clientMutationId: "offtank-receive" }));
  state = await s.readPersistedState(); assert.equal(byId(state).offTankTreatment, null); assert.equal(byId(state).tankTransfer.status, "received");
});

test("outbound snapshots identify the treatment bucket, release it, and cancellation cannot revive it", async t => {
  const data = crossSiteFulfillmentFixture({ origin: "nanjing", destination: "nanjing" }); data.state.stock[0].status = "sick";
  const s = await setup(t, data); ok(await s.start("moved-fish", "CARE-09"));
  const out = await s.post("/api/shipments/outbound", { orderId: "moved-order", selectedItemIds: ["moved-fish"], shipMethod: "express", carrier: "顺丰", shipDate: "2026-12-10" }, "admin"); ok(out);
  let state = await s.readPersistedState(); assert.equal(byId(state, "moved-fish").offTankTreatment, null);
  assert.ok(audits(state, "moved-fish").some(record => record.treatmentReason === "出库"));
  assert.match(JSON.stringify(out.body.shipment), /CARE-09/); assert.match(JSON.stringify(out.body.shipment), /"locationKind":"treatment"/);
  const preview = await s.request(`/api/shipments/cancel-preview?shipmentId=${encodeURIComponent(out.body.shipment.id)}`, { token: s.tokens.admin }); ok(preview);
  ok(await s.post("/api/shipments/cancel", { shipmentId: out.body.shipment.id, reviewToken: preview.body.reviewToken, confirmedPhysicalReturn: true,
    returnItems: [{ stockItemId: "moved-fish", subTankId: "tank-n" }] }, "admin"));
  state = await s.readPersistedState(); assert.equal(byId(state, "moved-fish").offTankTreatment, null);
  assert.deepEqual((await s.inspect("moved-fish")).body.buckets, []);
});
