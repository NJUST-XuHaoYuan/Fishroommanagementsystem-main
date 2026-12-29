import assert from "node:assert/strict";
import test from "node:test";
import { prepareMaintenanceMutation, maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { assertBucketRecordMembers, currentTreatmentBuckets, latestWholeBucketTimes, recentBucketRecords } from "./treatment-bucket-records.mjs";

const fish = (id, bucketNo = "01", siteId = "nanjing") => ({
  id, siteId, subTankId: "tank-" + id, status: "healthy", offTankTreatmentRevision: "rev-" + id,
  offTankTreatment: { id: "t-" + id, revision: "rev-" + id, bucketNo, siteId },
});
const context = { stockSiteId: item => item.siteId, isInTank: item => !item.lost && !item.out };
const a = fish("a"), b = fish("b");
const target = { kind: "观察", scope: "all", siteId: "nanjing", bucketNo: "01" };
const request = {
  mode: "record", itemIds: [a.id, b.id], expectedItems: [a,b].map(maintenanceExpectedStockSnapshot),
  treatmentBucket: target, clientMutationId: "x", recordDate: "2026-09-01T01:01", recordText: "正常进食",
};

test("a batch binds each fish to exactly one normalized bucket and includes it in retry identity", () => {
  const groups = [
    { bucketNo: "Ｂ-０２", scope: "selected", itemIds: ["b"] },
    { bucketNo: "01", scope: "all", itemIds: ["a"] },
  ];
  const prepare = (buckets, extra = {}, recordText = "填写治疗记录") => prepareMaintenanceMutation({
    ...request, recordText, treatmentBucket: { kind: "治疗", scope: "batch", siteId: "nanjing", buckets, ...extra },
  });
  const { change, digest } = prepare(groups);
  assert.equal(change.recordText, "【治疗】填写治疗记录");
  const [one, two] = change.treatmentBucket.buckets;
  assert.equal(two.bucketNo, "B-02");
  assert.equal(prepare([one, two], {}, "【治疗】 填写治疗记录").digest, digest);
  assert.notEqual(prepare([{ ...one, scope: "selected" }, two]).digest, digest);
  assert.notEqual(prepare([{ ...one, itemIds: ["b"] }, { ...two, itemIds: ["a"] }]).digest, digest);
  for (const bad of [null, [], [one], [one, null], [one, { ...two, siteId: "jiangyin" }], [one, { ...two, bucketNo: "０１" }], [one, { ...two, scope: "batch" }],
    [one, { ...two, itemIds: ["c"] }], [one, { ...two, itemIds: ["a", "b"] }], [one, { ...two, itemIds: [] }]]) {
    assert.throws(() => prepare(bad), { statusCode: 400 });
  }
  for (const bad of [{ siteId: "all" }, { kind: "维护" }, { bucketNo: "01" }, { scope: "all" }]) {
    assert.throws(() => prepare(groups, bad), { statusCode: 400 });
  }
  assert.throws(() => prepare(groups, {}, "【治疗】  【维护】 "), { statusCode: 400 });
  const stock = [a, fish("b", "B-02"), fish("unselected", "B-02")];
  assertBucketRecordMembers(change.treatmentBucket, change.itemIds, stock, context);
  for (const mismatch of [[a,b], [a, fish("b", "B-02", "jiangyin")], [...stock, fish("new")], [a, { ...stock[1], lost: true }]]) {
    assert.throws(() => assertBucketRecordMembers(change.treatmentBucket, change.itemIds, mismatch, context),
      { statusCode: 409, code: "MAINTENANCE_STALE" });
  }
});

test("bucket record intent binds scope, normalizes the label once and requires explicit current placements", () => {
  const prepared = prepareMaintenanceMutation(request);
  assert.equal(prepared.change.recordText, "【观察】正常进食");
  assert.equal(prepareMaintenanceMutation({ ...request, recordText: " 【观察】 正常进食 " }).digest, prepared.digest);
  const change = patch => prepareMaintenanceMutation({ ...request, treatmentBucket: { ...target, ...patch } });
  assert.equal(change({ bucketNo: "０１" }).digest, prepared.digest);
  for (const patch of [{ kind: "维护" }, { scope: "selected" }, { bucketNo: "1" }, { siteId: "jiangyin" }]) {
    assert.notEqual(change(patch).digest, prepared.digest);
  }
  for (const patch of [{ siteId: "all" }, { scope: "any" }, { kind: "水质" }, { bucketNo: "../" }]) {
    assert.throws(() => change(patch), { statusCode: 400 });
  }
  for (const recordText of [0, [], "", "  ", "【维护】", "【观察】  【观察】", "字".repeat(9997)]) {
    assert.throws(() => prepareMaintenanceMutation({ ...request, recordText }), { statusCode: 400 });
  }
  assert.throws(() => prepareMaintenanceMutation({ ...request, expectedItems: request.expectedItems.map(item =>
    ({ ...item, offTankTreatmentRevision: " " })) }), { statusCode: 400 });
});

test("only present occupants at the right site count; selected targets need not share their original tank", () => {
  const stock = [a, b, fish("other", "01", "jiangyin"), fish("separate", "1"), fish("bad", "/"),
    { ...fish("never"), neverEnteredTank: true }, { ...fish("out"), out: true }, { ...fish("lost"), lost: true },
    { ...fish("moved"), siteId: "jiangyin" }];
  const groups = currentTreatmentBuckets(stock, target.siteId, context);
  assert.deepEqual([...groups.keys()], ["01", "1"]);
  assert.deepEqual(groups.get("01"), [a, b]);
  assertBucketRecordMembers(target, ["a","b"], stock, context);
  assertBucketRecordMembers({ ...target, scope: "selected" }, ["b"], stock, context);
  for (const ids of [["a"], ["a","separate"], ["a","moved"], ["a","b","out"]]) {
    assert.throws(() => assertBucketRecordMembers(target, ids, stock, context), { statusCode: 409 });
  }
});

const entry = (item, operation, date, kind = "维护") => ({
  id: item.id + operation, stockItemId: item.id, siteId: "nanjing", bucketNo: "01", sourceType: "manual",
  bucketRecordId: operation, bucketRecordScope: "all", bucketRecordKind: kind, date,
  offTankTreatmentRevision: item.offTankTreatmentRevision,
});

test("a whole-bucket timestamp requires one submission covering all current placements", () => {
  const groups = new Map([["01", [a, b]]]);
  const records = [entry(a, "A", "2026-09-01"), entry(b, "A", "2026-09-01"),
    entry(a, "B", "2026-09-02", "观察"), entry(b, "B", "2026-09-02", "观察"),
    entry(a, "C", "2026-09-03"), entry(b, "D", "2026-09-03"),
    { ...entry(b, "C", "2026-09-03"), siteId: "jiangyin" }, { ...entry(a, "D", "2026-09-03"), bucketRecordScope: "selected" }];
  assert.deepEqual(latestWholeBucketTimes(records, "nanjing", groups).get("01"),
    { lastCareAt: "2026-09-01", lastObservationAt: "2026-09-02" });
  const returned = { ...a, offTankTreatmentRevision: "returned" };
  assert.equal(latestWholeBucketTimes(records, "nanjing", new Map([["01", [returned, b]]])).size, 0);
});

test("history keeps complete batches at the limit and never infers a past site or bucket from current stock", () => {
  const records = [entry(a, "A", "2026-09-01"), entry(b, "A", "2026-09-01"),
    { ...entry(a, "B", "2026-09-02"), bucketRecordId: undefined, clientMutationId: "do-not-return" },
    entry(b, "C", "2026-08-31"), { ...entry(a, "D", "2026-09-03"), bucketNo: "" },
    { ...entry(b, "E", "2026-09-04"), siteId: "jiangyin" }, { ...entry(b, "F", "2026-09-05"), bucketNo: "A/B" },
    { ...entry(a, "G", "2026-09-06"), sourceType: "offTankTreatment" }];
  const history = recentBucketRecords(records, "nanjing", "01", new Map([["a", a]]), new Map(), 2);
  assert.deepEqual(history.map(item => item.id), ["aB", "bA", "aA"]);
  assert.ok(history.every(item => !Object.hasOwn(item, "clientMutationId")));
});
