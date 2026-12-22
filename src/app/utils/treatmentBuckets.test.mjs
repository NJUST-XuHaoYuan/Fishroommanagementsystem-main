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

const { bucketMatches, bucketHistory, bucketRecordChange } = await import("./treatmentBuckets.ts");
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
