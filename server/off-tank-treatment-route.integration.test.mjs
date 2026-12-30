import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { crossSiteFulfillmentFixture } from "./test-support/cross-site-fulfillment-fixture.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";
import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";

const route = "/api/stock/off-tank-treatment";
const bucketPath = "/api/maintenance/treatment-buckets";
const batchPath = "/api/maintenance/save";
const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const rejected = result => assert.ok(result.response.status >= 400 && result.response.status < 500, JSON.stringify(result.body));
const conflict = (result, code = "OFF_TANK_STALE") => {
  assert.equal(result.response.status, 409, JSON.stringify(result.body)); assert.equal(result.body.code, code);
};
const byId = (state, id = "follower") => state.stock.find(item => item.id === id);
const audits = (state, id = "follower") => state.bioRecords.filter(record => record.stockItemId === id && record.sourceType === "offTankTreatment");
const bioPath = "/api/bio-records/save";
const date = "2026-11-01T10:00:00";
const manual = (id, extra = {}) => ({ id, date, text: "观察：游动正常", photos: [], videos: [], ...extra });
const conditionSnapshot = fish => ({
  status: fish.status, feeding: stockFeeding(fish), feedingType: stockFeedingType(fish), diseaseNote: stockDiseaseNote(fish),
});
const assertInBucket = (record, placement) => {
  assert.equal(record.bucketNo, placement.bucketNo);
  assert.equal(record.treatmentId, placement.id);
  assert.equal(record.originSubTankId, placement.originSubTankId);
  assert.equal(record.offTankTreatmentRevision, placement.revision);
  assert.ok(!record.subTankId && !record.tankGroupId, "bucket records must not be assigned to the original tank");
};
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
  const buckets = (query = { siteId: "nanjing" }, role = "editor") =>
    s.request(`${bucketPath}?${new URLSearchParams(query)}`, { token: tokens[role] });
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
  return { ...s, tokens, post, save, inspect, bodyFor, start, writeStock, buckets };
}

const bucketRecord = (items, extra = {}) => ({
  mode: "record", clientMutationId: `bucket-record-${++sequence}`,
  itemIds: items.map(item => item.id), expectedItems: items.map(maintenanceExpectedStockSnapshot),
  recordDate: date, recordText: "已换水", recordPhotos: [], recordVideos: [],
  treatmentBucket: { siteId: "nanjing", bucketNo: "B-01", scope: "all", kind: "维护", ...extra },
});

test("treatment bucket list and detail isolate sites, include different origin tanks and preserve individual snapshots", async t => {
  const data = fixture();
  data.state.tankGroups.push({ id: "other-n", siteId: "nanjing", name: "南京第二缸", subTanks: [{ id: "tank-other-n", name: "N2" }] });
  Object.assign(byId(data.state, "third"), { subTankId: "tank-other-n", feeding: true, feedingType: "颗粒", diseaseNote: "观察中" });
  const s = await setup(t, data);
  ok(await s.start());
  ok(await s.start("third", "B-01", { acknowledgedOccupantIds: ["follower"] }));
  ok(await s.start("healthy", "B-02"));
  ok(await s.start("foreign", "B-01", {}, "admin"));
  const other = byId(await s.readPersistedState(), "foreign");
  ok(await s.post(batchPath, { ...bucketRecord([other], { siteId: "jiangyin" }), recordText: "PRIVATE_JY_RECORD" }, "admin"));

  const listed = await s.buckets(); ok(listed);
  assert.deepEqual(listed.body.buckets.map(b => b.bucketNo).sort(), ["B-01", "B-02"]);
  const query = { siteId: "nanjing", bucketNo: "B-01" };
  const detail = await s.buckets(query); ok(detail);
  assert.equal(detail.body.buckets.length, 1);
  const [{ items, siteId, bucketNo }] = detail.body.buckets;
  assert.equal(siteId, query.siteId); assert.equal(bucketNo, query.bucketNo);
  assert.deepEqual(items.map(item => item.id).sort(), ["follower", "third"]);
  const before = await s.readPersistedState();
  for (const item of items) {
    assert.deepEqual(maintenanceExpectedStockSnapshot(item), maintenanceExpectedStockSnapshot(byId(before, item.id)));
    assert.equal(item.basePrice, undefined, "recording maintenance does not require prices");
  }
  const all = { ...bucketRecord(items), operator: "forged", recordPhotos: ["/uploads/1.jpg"] };
  const saved = await s.post(batchPath, all); ok(saved);
  const rows = saved.body.bioRecordUpdates;
  assert.deepEqual(rows.map(row => row.stockItemId).sort(), ["follower", "third"]);
  assert.ok(rows[0].bucketRecordId);
  for (const row of rows) {
    assertInBucket(row, byId(before, row.stockItemId).offTankTreatment);
    assert.equal(row.bucketRecordId, rows[0].bucketRecordId);
    assert.equal(row.bucketRecordKind, "维护"); assert.equal(row.operator, "pricing-editor");
    assert.equal(row.publicHidden, true); assert.match(row.text, /^【维护】\s*已换水$/);
    assert.deepEqual(row.photos, all.recordPhotos);
  }
  const selected = { ...bucketRecord(items.filter(item => item.id === "third"), { scope: "selected", kind: "观察" }), recordText: "正常进食" };
  const observed = await s.post(batchPath, selected); ok(observed);
  const [record] = observed.body.bioRecordUpdates;
  assert.equal(observed.body.bioRecordUpdates.length, 1); assert.equal(record.stockItemId, "third");
  assert.equal(record.bucketRecordKind, "观察"); assert.match(record.text, /^【观察】\s*正常进食$/);
  assert.ok(record.bucketRecordId); assert.notEqual(record.bucketRecordId, rows[0].bucketRecordId);
  const after = await s.readPersistedState();
  for (const key of ["stock", "tankGroups", "logs", "orders", "shipments"]) assert.deepEqual(after[key], before[key]);
  assert.equal(after.bioRecords.length, before.bioRecords.length + 3);
  const history = await s.buckets(query); ok(history);
  assert.deepEqual(history.body.records.map(r => r.id).sort(), [...rows, record].map(r => r.id).sort());
  assert.doesNotMatch(JSON.stringify([listed.body, history.body]), /PRIVATE_JY_|foreign/);
  const mobile = async filter => {
    const result = await s.request("/api/mobile-maintenance/history?siteId=nanjing&" + filter, { token: s.tokens.editor });
    ok(result); return result.body.bioRecords;
  };
  assert.deepEqual((await mobile("stockItemId=third")).filter(r => r.bucketNo === "B-01" && r.sourceType !== "offTankTreatment")
    .map(r => r.id).sort(), [rows.find(r => r.stockItemId === "third").id, record.id].sort());
  for (const id of ["group-n", "other-n"]) assert.deepEqual(await mobile("tankGroupId=" + id), []);
});

const batchTreatment = (state, buckets) => ({
  ...bucketRecord(buckets.flatMap(group => group.itemIds.map(id => byId(state, id)))),
  treatmentBucket: { siteId: "nanjing", scope: "batch", kind: "治疗", buckets },
  recordText: "本次治疗已记录", recordPhotos: ["/uploads/sample.jpg"],
});

test("one treatment across buckets creates private per-fish records, grouped separately, exactly once", async t => {
  const s = await setup(t);
  ok(await s.start());
  ok(await s.start("third", "B-01", { acknowledgedOccupantIds: ["follower"] }));
  ok(await s.start("healthy", "B-02"));
  ok(await s.start("follower-stale", "B-02", { acknowledgedOccupantIds: ["healthy"] }));
  const before = await s.readPersistedState();
  const payload = batchTreatment(before, [
    { bucketNo: "B-01", scope: "selected", itemIds: ["third"] },
    { bucketNo: "B-02", scope: "all", itemIds: ["healthy", "follower-stale"] },
  ]);
  const results = await Promise.all([s.post(batchPath, payload), s.post(batchPath, payload)]);
  results.forEach(ok);
  assert.equal(results.filter(r => r.body.idempotent).length, 1);
  const rows = results.find(r => !r.body.idempotent).body.bioRecordUpdates;
  assert.deepEqual(rows.map(row => row.stockItemId).sort(), [...payload.itemIds].sort());
  assert.equal(new Set(rows.map(row => row.bucketRecordId)).size, 2);
  for (const row of rows) {
    assertInBucket(row, byId(before, row.stockItemId).offTankTreatment);
    assert.ok(row.bucketRecordId);
    assert.equal(row.bucketRecordScope, row.bucketNo === "B-01" ? "selected" : "all");
    assert.equal(row.bucketRecordKind, "治疗");
    assert.equal(row.operator, "pricing-editor");
    assert.equal(row.publicHidden, true);
    assert.equal(row.text, "【治疗】本次治疗已记录");
    assert.deepEqual(row.photos, payload.recordPhotos);
  }
  const after = await s.readPersistedState();
  assert.deepEqual(after.stock, before.stock);
  assert.equal(after.bioRecords.length, before.bioRecords.length + 3);
  assert.equal(after.operationLogs.length, before.operationLogs.length + 1);
  assert.ok(after.operationLogs.some(log => log.detail?.includes("B-01、B-02 添加治疗记录 3 条")));
  const list = await s.buckets(); ok(list);
  for (const bucket of list.body.buckets) {
    const { siteId, bucketNo } = bucket;
    assert.equal(bucket.lastTreatmentAt, bucketNo === "B-01" ? undefined : rows[0].date);
    assert.equal(bucket.lastObservationAt, undefined);
    assert.equal(bucket.lastCareAt, undefined);
    const history = await s.buckets({ siteId, bucketNo }); ok(history);
    assert.deepEqual(history.body.records.map(r => r.id).sort(), rows.filter(r => r.bucketNo === bucketNo).map(r => r.id).sort());
  }
  const mobile = await s.request("/api/mobile-maintenance/history?siteId=nanjing&stockItemId=healthy", { token: s.tokens.editor });
  ok(mobile);
  assert.ok(mobile.body.bioRecords.some(r => r.id === rows.find(row => row.stockItemId === "healthy").id && r.bucketNo === "B-02"));
  conflict(await s.post(batchPath, { ...payload, recordText: "内容有变化" }), "MAINTENANCE_MUTATION_ID_CONFLICT");
  assert.deepEqual(await s.readPersistedState(), after);
});

test("cross-bucket treatment rejects stale, unauthorized and wrong-bucket selections without a partial save", async t => {
  const s = await setup(t);
  ok(await s.start());
  ok(await s.start("healthy", "B-02"));
  ok(await s.start("foreign", "B-02", {}, "admin"));
  const before = await s.readPersistedState();
  const first = { bucketNo: "B-01", scope: "all", itemIds: ["follower"] };
  const second = { bucketNo: "B-02", scope: "all", itemIds: ["healthy"] };
  const request = batchTreatment(before, [first, second]);
  assert.equal((await s.post(batchPath, request, "viewer")).response.status, 403);
  const mixed = batchTreatment(before, [first, { ...second, itemIds: ["foreign"] }]);
  assert.equal((await s.post(batchPath, mixed)).response.status, 403);
  conflict(await s.post(batchPath, mixed, "admin"), "MAINTENANCE_STALE");
  conflict(await s.post(batchPath, batchTreatment(before, [first, { ...second, bucketNo: "B-03" }])), "MAINTENANCE_STALE");
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.start("third", "B-02", { acknowledgedOccupantIds: ["healthy"] }));
  const withNewFish = await s.readPersistedState();
  conflict(await s.post(batchPath, request), "MAINTENANCE_STALE");
  assert.deepEqual(await s.readPersistedState(), withNewFish);
  const selected = batchTreatment(withNewFish, [first, { ...second, scope: "selected" }]);
  ok(await s.save(await s.bodyFor("healthy", "end")));
  const returned = await s.readPersistedState();
  conflict(await s.post(batchPath, selected), "MAINTENANCE_STALE");
  assert.deepEqual(await s.readPersistedState(), returned);
});

test("treatment bucket last care and observation times only count whole-bucket records for current placements", async t => {
  const s = await setup(t);
  const lookup = async () => {
    const result = await s.buckets(); ok(result);
    return result.body.buckets.find(item => item.bucketNo === "B-01");
  };
  ok(await s.start());
  const first = await lookup();
  const initial = await s.post(batchPath, bucketRecord(first.items)); ok(initial);
  assert.equal((await lookup()).lastCareAt, initial.body.bioRecordUpdates[0].date);
  ok(await s.start("third", "B-01", { acknowledgedOccupantIds: ["follower"] }));
  const shared = await lookup();
  assert.equal(shared.lastCareAt, undefined, "the new fish was not present at the previous service");
  ok(await s.post(batchPath, bucketRecord(shared.items.slice(0, 1), { scope: "selected", kind: "观察" })));
  assert.equal((await lookup()).lastObservationAt, undefined);
  const care = await s.post(batchPath, bucketRecord(shared.items)); ok(care);
  const observation = await s.post(batchPath, { ...bucketRecord(shared.items, { kind: "观察" }),
    recordDate: "2026-11-01T11:00:00", recordText: "【观察】正常进食" });
  ok(observation);
  assert.equal(observation.body.bioRecordUpdates[0].text, "【观察】正常进食");
  const current = await lookup();
  assert.equal(current.lastCareAt, care.body.bioRecordUpdates[0].date);
  assert.equal(current.lastObservationAt, observation.body.bioRecordUpdates[0].date);
  ok(await s.save(await s.bodyFor("third", "changeBucket", "B-02")));
  ok(await s.save(await s.bodyFor("third", "changeBucket", "B-01", { acknowledgedOccupantIds: ["follower"] })));
  const returned = await lookup();
  assert.equal(returned.lastCareAt, undefined); assert.equal(returned.lastObservationAt, undefined);
});

test("treatment bucket saves reject stale occupancy, mixed targets and leave-and-return without partial writes", async t => {
  const s = await setup(t);
  ok(await s.start());
  const first = byId(await s.readPersistedState());
  const one = bucketRecord([first]);
  ok(await s.start("third", "B-01", { acknowledgedOccupantIds: ["follower"] }));
  ok(await s.start("healthy", "B-02"));
  const before = await s.readPersistedState();
  const both = bucketRecord([first, byId(before, "third")]);
  const mixed = bucketRecord([first, byId(before, "healthy")], { scope: "selected" });
  for (const body of [one, mixed, bucketRecord([first], { bucketNo: "B-02", scope: "selected" })]) {
    conflict(await s.post(batchPath, body), "MAINTENANCE_STALE");
  }
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.save(await s.bodyFor("third", "changeBucket", "C-03")));
  ok(await s.save(await s.bodyFor("third", "changeBucket", "B-01", { acknowledgedOccupantIds: ["follower"] })));
  const returned = await s.readPersistedState();
  conflict(await s.post(batchPath, both), "MAINTENANCE_STALE");
  assert.deepEqual(await s.readPersistedState(), returned);
});

test("treatment bucket retries and history retain the original bucket after moving a fish", async t => {
  const s = await setup(t); ok(await s.start());
  const item = byId(await s.readPersistedState());
  const payload = bucketRecord([item]);
  const pair = await Promise.all([s.post(batchPath, payload), s.post(batchPath, payload)]);
  pair.forEach(ok);
  assert.equal(pair.filter(result => result.body.idempotent).length, 1);
  const [saved] = pair[0].body.bioRecordUpdates;
  assert.equal(pair[1].body.bioRecordUpdates[0].id, saved.id);
  conflict(await s.post(batchPath, { ...payload, treatmentBucket: { ...payload.treatmentBucket, kind: "观察" } }), "MAINTENANCE_MUTATION_ID_CONFLICT");
  ok(await s.post(bioPath, { action: "create", stockItemId: item.id, expectedSubTankId: item.subTankId,
    expectedOffTankTreatmentRevision: item.offTankTreatmentRevision, record: manual("old-style-observation") }));
  ok(await s.save(await s.bodyFor(item.id, "changeBucket", "B-02")));
  ok(await s.start("third", "B-01"));
  const retry = await s.post(batchPath, payload); ok(retry);
  assert.equal(retry.body.idempotent, true); assertInBucket(retry.body.bioRecordUpdates[0], item.offTankTreatment);
  const prev = await s.buckets({ siteId: "nanjing", bucketNo: "B-01" }); ok(prev);
  assert.deepEqual(prev.body.buckets[0].items.map(entry => entry.id), ["third"]);
  assert.deepEqual(prev.body.records.map(entry => entry.id).sort(), [saved.id, "old-style-observation"].sort());
  const next = await s.buckets({ siteId: "nanjing", bucketNo: "B-02" }); ok(next);
  assert.deepEqual(next.body.records, []);
  assert.equal((await s.readPersistedState()).bioRecords.filter(record => record.bucketRecordId === saved.bucketRecordId).length, 1);
});

test("treatment bucket access, mutation replay and malformed requests cannot bypass role, site or revision checks", async t => {
  const s = await setup(t); ok(await s.start());
  const before = await s.readPersistedState(), payload = bucketRecord([byId(before)]);
  assert.equal((await s.request(bucketPath + "?siteId=nanjing")).response.status, 401);
  for (const query of [{}, { siteId: "all" }, { siteId: "" }, { siteId: "nanjing", bucketNo: "A/B" }]) rejected(await s.buckets(query));
  assert.equal((await s.buckets({ siteId: "nanjing" }, "viewer")).response.status, 403);
  assert.equal((await s.buckets({ siteId: "jiangyin", bucketNo: "B-01" })).response.status, 403);
  assert.equal((await s.post(batchPath, payload, "viewer")).response.status, 403);
  assert.equal((await s.post(batchPath, bucketRecord([byId(before)], { siteId: "jiangyin" }))).response.status, 403);
  rejected(await s.post(batchPath, { ...payload, treatmentBucket: null }));
  rejected(await s.post(batchPath, { ...payload, recordText: "  ", recordPhotos: ["/uploads/1.jpg"] }));
  for (const bad of [{ kind: "报损" }, { scope: "anything" }, { siteId: "" }, { bucketNo: "" }]) {
    rejected(await s.post(batchPath, { ...payload, treatmentBucket: { ...payload.treatmentBucket, ...bad } }));
  }
  for (const expectedItems of [undefined, [], [{ ...payload.expectedItems[0], offTankTreatmentRevision: undefined }]]) {
    rejected(await s.post(batchPath, { ...payload, expectedItems }));
  }
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.post(batchPath, payload));
  await s.patchTestPersonnel("pricing-editor", { visibleSiteIds: ["jiangyin"] });
  assert.equal((await s.post(batchPath, payload)).response.status, 403);
  assert.equal((await s.buckets()).response.status, 403);
});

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
  for (const id of ["lost", "transit", "outbound", "never-entered"]) conflict(await s.start(id));
  conflict(await s.save(await s.bodyFor("follower", "changeBucket"))); conflict(await s.save(await s.bodyFor("follower", "end")));
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.start("sold-held"));
});

test("healthy and feeding fish can share a bucket after confirmation; returning one leaves the other inside", async t => {
  const data = fixture();
  Object.assign(byId(data.state, "third"), { status: "feeding", feeding: true, feedingType: "颗粒" });
  const s = await setup(t, data);
  ok(await s.start("healthy"));
  conflict(await s.start("healthy", "B-02"));
  conflict(await s.start("third"), "OFF_TANK_BUCKET_OCCUPIED");
  ok(await s.start("third", "B-01", { acknowledgedOccupantIds: ["healthy"] }));
  ok(await s.save(await s.bodyFor("healthy", "end")));
  const returned = await s.inspect("healthy"); ok(returned);
  assert.equal(returned.body.treatment, null);
  assert.equal(returned.body.stockItem.subTankId, "tank-n");
  assert.deepEqual(returned.body.buckets[0].occupants.map(o => o.stockItemId), ["third"]);
  const current = await s.readPersistedState();
  for (const id of ["healthy", "third"]) {
    assert.deepEqual(conditionSnapshot(byId(current, id)), conditionSnapshot(byId(data.state, id)));
  }
  assert.equal(audits(current, "healthy").at(-1).treatmentAction, "end");
  assert.match(audits(current, "healthy").at(-1).text, /回.*缸/);
});

test("fish records follow the actual bucket until return; desktop and mobile keep old placements separate from tank history", async t => {
  const s = await setup(t);
  const stockItemId = "healthy";
  const save = body => s.post(bioPath, { stockItemId, expectedSubTankId: "tank-n", ...body });
  const get = async path => {
    const result = await s.request(path, { token: s.tokens.editor }); ok(result);
    return result.body;
  };
  const mobile = query => get("/api/mobile-maintenance/history?siteId=nanjing" + query);
  const fish = async () => byId(await s.readPersistedState(), stockItemId);
  const forged = { bucketNo: "FORGED", treatmentId: "fake", originSubTankId: "tank-j", offTankTreatmentRevision: "fake" };
  const first = await save({ action: "create", record: manual("before", forged), expectedOffTankTreatmentRevision: "" }); ok(first);
  assert.equal(first.body.bioRecord.bucketNo, undefined);
  ok(await s.start(stockItemId, "B-01"));
  const original = (await fish()).offTankTreatment;
  const stale = { action: "create", record: manual("stale"), expectedOffTankTreatmentRevision: "" };
  conflict(await save(stale));
  const observation = { action: "create", expectedOffTankTreatmentRevision: original.revision,
    record: manual("in-01", { ...forged, subTankId: "tank-j", photos: ["/uploads/1.jpg"], videos: ["/uploads/1.mp4"] }) };
  const saved = await save(observation); ok(saved); assertInBucket(saved.body.bioRecord, original);
  ok(await s.save(await s.bodyFor(stockItemId, "changeBucket", "B-02")));
  const second = (await fish()).offTankTreatment;
  const retry = await save(observation); ok(retry); assert.equal(retry.body.idempotent, true);
  assertInBucket(retry.body.bioRecord, original);
  conflict(await save({ ...stale, expectedOffTankTreatmentRevision: original.revision }));
  const details = { action: "saveDetails", details: { healthStatus: "sick" }, expectedDetails: conditionSnapshot(await fish()),
    record: manual("in-02", { text: "治疗：已记录" }) };
  conflict(await save({ ...details, expectedOffTankTreatmentRevision: original.revision }));
  const treated = await save({ ...details, expectedOffTankTreatmentRevision: second.revision });
  ok(treated); assertInBucket(treated.body.bioRecord, second);
  assert.equal((await fish()).status, "sick");
  ok(await s.save(await s.bodyFor(stockItemId, "end")));
  assert.equal((await fish()).status, "sick", "return to tank must not imply recovery");
  conflict(await save({ ...stale, expectedOffTankTreatmentRevision: second.revision }));
  const after = await save({ action: "create", record: manual("after", forged), expectedOffTankTreatmentRevision: (await fish()).offTankTreatmentRevision });
  ok(after); assert.equal(after.body.bioRecord.subTankId, "tank-n");
  const desktop = await get("/api/bio-records?stockItemId=healthy");
  const single = await mobile("&stockItemId=healthy");
  for (const history of [desktop, single, await mobile("")]) {
    const records = history.bioRecords.filter(r => r.sourceType === "manual");
    assert.deepEqual(records.map(r => r.id).sort(), ["after", "before", "in-01", "in-02"]);
    for (const id of ["before", "after"]) {
      const record = records.find(r => r.id === id);
      assert.equal(record.subTankId, "tank-n");
      assert.ok(!record.bucketNo && !record.treatmentId && !record.originSubTankId);
    }
    assertInBucket(records.find(r => r.id === "in-01"), original);
    assertInBucket(records.find(r => r.id === "in-02"), second);
    assert.doesNotMatch(JSON.stringify(records), /FORGED/);
  }
  for (const filter of ["&subTankId=tank-n", "&tankGroupId=group-n"]) {
    assert.deepEqual((await mobile(filter)).bioRecords.map(r => r.id).sort(), ["after", "before"]);
  }
  const statuses = await get("/api/stock/status-history?stockItemId=healthy");
  assert.deepEqual(statuses.records.map(r => r.bucketNo), ["B-02"]);
  assert.deepEqual(single.statusRecords.map(r => r.bucketNo), ["B-02"]);
  assert.deepEqual((await s.readPersistedState()).bioRecords.filter(r => r.id === "in-01"), [saved.body.bioRecord]);
});

test("bulk notes and status changes use each fish's own bucket or tank, rejecting stale mixed submissions atomically", async t => {
  const s = await setup(t), itemIds = ["follower", "third", "follower-stale"];
  ok(await s.start("follower", "A-1")); ok(await s.start("third", "B-1"));
  const expectations = state => itemIds.map(id => maintenanceExpectedStockSnapshot(byId(state, id)));
  const old = expectations(await s.readPersistedState());
  ok(await s.save(await s.bodyFor("third", "changeBucket", "B-2")));
  const before = await s.readPersistedState();
  for (const change of [{ mode: "record", recordText: "观察", recordDate: date }, { mode: "status", healthStatus: "healthy" }]) {
    const body = { ...change, itemIds, clientMutationId: "bucket-bulk-" + change.mode };
    const previous = await s.readPersistedState();
    const stale = await s.post("/api/maintenance/save", { ...body, expectedItems: old });
    assert.equal(stale.response.status, 409, JSON.stringify(stale.body));
    assert.deepEqual(await s.readPersistedState(), previous);
    const valid = { ...body, expectedItems: expectations(before) };
    const result = await s.post("/api/maintenance/save", valid); ok(result);
    assert.equal(result.body.bioRecordUpdates.length, 3);
    for (const row of result.body.bioRecordUpdates) {
      const treatment = byId(before, row.stockItemId).offTankTreatment;
      if (treatment) assertInBucket(row, treatment);
      else assert.ok(!row.bucketNo && !row.treatmentId);
    }
    const retry = await s.post("/api/maintenance/save", valid); ok(retry); assert.equal(retry.body.idempotent, true);
  }
  const after = await s.readPersistedState();
  assert.equal(after.bioRecords.length, before.bioRecords.length + 6);
  assert.equal(after.stockStatusHistory.length, 3);
  for (const row of after.stockStatusHistory) {
    const treatment = byId(before, row.stockItemId).offTankTreatment;
    assert.equal(row.bucketNo, treatment?.bucketNo);
    assert.deepEqual(byId(after, row.stockItemId).offTankTreatment, treatment);
  }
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
  ok(await s.post(bioPath, { action: "saveDetails", stockItemId: fish.id, expectedSubTankId: fish.subTankId,
    expectedDetails: conditionSnapshot(fish), details: { healthStatus: "healthy" } }));
  const recovered = await s.inspect(); ok(recovered); assert.equal(recovered.body.stockItem.status, "healthy"); assert.equal(recovered.body.treatment.bucketNo, "B-01");
  const legacy = await s.post(bioPath, { action: "create", stockItemId: fish.id, record: manual("post-recovery") });
  ok(legacy); assertInBucket(legacy.body.bioRecord, fish.offTankTreatment);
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
  const [loss] = after.lossRecords;
  assertInBucket(loss, fish.offTankTreatment); assert.match(loss.tankName, /治疗桶.*B-01/);
  assertInBucket(after.bioRecords.find(r => r.id === loss.sourceBioRecordId), fish.offTankTreatment);
  assert.ok(audits(after).some(record => record.treatmentAction === "end" && record.treatmentReason === "损耗"));
  assert.deepEqual((await s.inspect()).body.buckets, []);
  const correction = await s.post("/api/stock-loss-records/reason", { recordId: loss.id, expectedReason: loss.reason, reason: "补充说明" });
  ok(correction);
  assertInBucket(correction.body.lossRecordUpdates[0], fish.offTankTreatment);
  assertInBucket(correction.body.bioRecordUpdates[0], fish.offTankTreatment);
  const mobile = await s.request("/api/mobile-maintenance/history?siteId=nanjing&kind=loss", { token: s.tokens.editor });
  ok(mobile); assertInBucket(mobile.body.lossRecords[0], fish.offTankTreatment);
  const group = await s.request("/api/mobile-maintenance/history?siteId=nanjing&kind=loss&tankGroupId=group-n", { token: s.tokens.editor });
  ok(group); assert.deepEqual(group.body.lossRecords, []);
  ok(await s.writeStock({ lost: false })); assert.equal(byId(await s.readPersistedState()).offTankTreatment, null);
});

test("transfer issue releases the bucket and receipt does not revive treatment", async t => {
  const s = await setup(t); ok(await s.start()); let fish = byId(await s.readPersistedState());
  ok(await s.post("/api/maintenance/save", { mode: "transferIssue", plannedSiteId: "nanjing", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)],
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
