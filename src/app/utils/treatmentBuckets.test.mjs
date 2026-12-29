import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { bucketMatches, bucketHistory, bucketRecordChange, batchTreatmentChange, matchingBucketFish,
  selectedTreatmentGroups, toggleTreatmentFish } = await import("./treatmentBuckets.ts");
const { maintenanceMutationTicket } = await import("./maintenanceMutation.ts");

const bucket = {
  siteId: "nj", bucketNo: "A05",
  items: ["one", "two"].map(id => ({
    id, code: "F-" + id, status: "healthy", offTankTreatmentRevision: "rev-" + id,
    offTankTreatment: { siteId: "nj", bucketNo: "A05", id: "tx-" + id },
  })),
};
const draft = {
  scope: "all", kind: "维护", selectedIds: [], text: " 换水 ", date: "2026-12-22T10:09",
  photos: [], videos: [],
};

test("search by normalized bucket, product, code or inventory ID", () => {
  for (const key of [" ａ０５ ", "火焰", "F-TWO", "one", ""]) {
    assert.equal(bucketMatches(bucket, key, () => "火焰仙"), true);
  }
  assert.equal(bucketMatches(bucket, "B05", () => "火焰仙"), false);
});

test("batch selection across searches keeps previous fish and only toggles matching rows", () => {
  const name = fish => fish.id === "one" ? "火焰仙" : "黄金吊";
  const matching = q => matchingBucketFish(bucket, q, name);
  const start = ["elsewhere"];
  const one = toggleTreatmentFish(start, matching("火焰"));
  assert.deepEqual(one, ["elsewhere", "one"]);
  assert.deepEqual(toggleTreatmentFish(one, matching("Ｆ-ＯＮＥ")), start);
  const all = toggleTreatmentFish(one, matching("ａ０５"));
  assert.deepEqual(all, ["elsewhere", "one", "two"]);
  assert.deepEqual(toggleTreatmentFish(all, matching("")), start);
  assert.deepEqual(toggleTreatmentFish(all, matching("无结果")), all);
});

test("treatment groups, whole vs partial scope, media and expected snapshots follow the confirmed selection", () => {
  const fish = { ...bucket.items[0], id: "three", offTankTreatmentRevision: "latest",
    offTankTreatment: { siteId: "nj", bucketNo: "02", id: "other" } };
  const second = { siteId: "nj", bucketNo: "02", items: [fish] };
  const buckets = [bucket, second];
  const treatment = { ...draft, scope: "batch", kind: "治疗", selectedIds: ["three", "two"], photos: ["/uploads/f.jpg"], text: " 治疗记录 " };
  assert.deepEqual(selectedTreatmentGroups(buckets, treatment.selectedIds).map(g => g.items.map(i => i.id)), [["two"], ["three"]]);
  const prepare = (patch, data = buckets) => batchTreatmentChange("nj", data, { ...treatment, ...patch });
  const change = prepare();
  assert.deepEqual(change.treatmentBucket, { siteId: "nj", scope: "batch", kind: "治疗", buckets: [
    { bucketNo: "A05", scope: "selected", itemIds: ["two"] }, { bucketNo: "02", scope: "all", itemIds: ["three"] },
  ] });
  assert.deepEqual(change.recordPhotos, treatment.photos);
  assert.equal(change.recordText, "治疗记录");
  assert.deepEqual(change.itemIds, ["two", "three"]);
  assert.deepEqual(change.expectedItems.map(row => row.offTankTreatmentRevision), ["rev-two", "latest"]);
  const ticket = maintenanceMutationTicket(null, change, () => "first");
  assert.equal(maintenanceMutationTicket(ticket, prepare({ selectedIds: ["two", "three"] }), () => "retry"), ticket);
  assert.equal(maintenanceMutationTicket(ticket, prepare({ selectedIds: ["two"] }), () => "new").clientMutationId, "new");
  for (const selectedIds of [[], ["missing", "two"], ["two", "two"]]) assert.throws(() => prepare({ selectedIds }));
  assert.throws(() => prepare({ text: "  " }), /治疗内容/);
  assert.throws(() => prepare({ date: "" }), /记录时间/);
  assert.throws(() => prepare({}, [bucket, { ...second, siteId: "jy" }]), /场地/);
  assert.throws(() => prepare({}, [bucket, { ...second, bucketNo: "03" }]), /重新核对/);
});

test("one entry per submission without merging similar single fish records", () => {
  const rows = ["r1", "r2", "r3", "r4", "r5"].map((id, i) => ({
    id, text: "正常", bucketRecordId: ["x", "y", "x"][i],
  }));
  assert.deepEqual(bucketHistory(rows).map(group => group.map(row => row.id)), [["r1", "r3"], ["r2"], ["r4"], ["r5"]]);
});

test("whole bucket without original tanks carries every placement and retries use one ticket", () => {
  const change = bucketRecordChange(bucket, draft);
  assert.deepEqual(change.itemIds, ["one", "two"]);
  assert.deepEqual(change.expectedItems.map(item => item.offTankTreatmentRevision), ["rev-one", "rev-two"]);
  assert.equal(change.recordText, "换水");
  const attempt = maintenanceMutationTicket(null, change, () => "original");
  const retry = maintenanceMutationTicket(attempt, bucketRecordChange(bucket, draft), () => "unexpected");
  assert.equal(retry.clientMutationId, "original");
  const edited = bucketRecordChange(bucket, { ...draft, kind: "观察" });
  assert.equal(maintenanceMutationTicket(retry, edited, () => "edited").clientMutationId, "edited");
});

test("selected fish observation never falls back to whole bucket or silently drops stale fish", () => {
  const selected = { ...draft, scope: "selected", kind: "观察", selectedIds: ["two"], text: "活动正常" };
  const change = bucketRecordChange(bucket, selected);
  assert.deepEqual(change.treatmentBucket, { siteId: "nj", bucketNo: "A05", scope: "selected", kind: "观察" });
  assert.deepEqual(change.itemIds, ["two"]);
  assert.equal(change.expectedItems.length, 1);
  assert.equal(change.expectedItems[0].id, "two");
  assert.throws(() => bucketRecordChange(bucket, { ...selected, selectedIds: [] }), /请选择/);
  assert.throws(() => bucketRecordChange(bucket, { ...selected, selectedIds: ["one", "gone"] }), /重新核对/);
  assert.throws(() => bucketRecordChange({ ...bucket, siteId: "jy" }, selected), /重新核对/);
  assert.throws(() => bucketRecordChange({ ...bucket, bucketNo: "A06" }, selected), /重新核对/);
  assert.throws(() => bucketRecordChange(bucket, { ...selected, text: "  " }), /观察内容/);
});
