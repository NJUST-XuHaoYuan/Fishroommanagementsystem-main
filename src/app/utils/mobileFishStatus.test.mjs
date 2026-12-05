import assert from "node:assert/strict";
import test from "node:test";
import { mobileFishFeeding, mobileFishStatusChange, mobileFishStatusSummary, mobileRecordContentError } from "./mobileFishStatus.ts";

const fish = (status, feeding) => ({ id: "fish-a", subTankId: "sub-1", status, ...(feeding !== undefined ? { feeding } : {}) });

test("legacy healthy and feeding are known, legacy sick appetite stays unknown", () => {
  assert.equal(mobileFishFeeding(fish("healthy")), false);
  assert.equal(mobileFishFeeding(fish("feeding")), true);
  assert.equal(mobileFishFeeding(fish("sick")), null);
  assert.equal(mobileFishFeeding(fish("healthy", null)), null);
  assert.equal(mobileFishFeeding(fish("sick", true)), true);
});

test("health and appetite updates are separate, carry location and both concurrency guards", () => {
  const sick = fish("sick", true);
  assert.deepEqual(mobileFishStatusChange(sick, "health"), {
    action: "saveDetails", stockItemId: "fish-a", expectedSubTankId: "sub-1",
    expectedDetails: { status: "sick", feeding: true }, details: { healthStatus: "healthy" },
  });
  assert.deepEqual(mobileFishStatusChange(sick, "feeding").details, { feeding: false });
  assert.deepEqual(mobileFishStatusChange(fish("healthy"), "health").details, { healthStatus: "sick" });
  assert.deepEqual(mobileFishStatusChange(fish("sick"), "feeding"), {
    action: "saveDetails", stockItemId: "fish-a", expectedSubTankId: "sub-1",
    expectedDetails: { status: "sick", feeding: null }, details: { feeding: true },
  });
});

test("status history distinguishes unknown appetite from not feeding", () => {
  assert.equal(mobileFishStatusSummary(null, null), "初始状态");
  assert.equal(mobileFishStatusSummary("sick", null), "疾病 · 开口未记录");
  assert.equal(mobileFishStatusSummary("sick", false), "疾病 · 不开口");
  assert.equal(mobileFishStatusSummary("sick", true), "疾病 · 开口");
  assert.equal(mobileFishStatusSummary("feeding", true), "健康 · 开口");
});

test("observation and treatment accept text without media while photography requires media", () => {
  for (const kind of ["观察", "治疗", "其他"]) {
    assert.equal(mobileRecordContentError(kind, "观察到鱼鳍恢复，今日继续护理", [], []), "");
    assert.notEqual(mobileRecordContentError(kind, "  ", [], []), "");
  }
  assert.notEqual(mobileRecordContentError("拍照／视频", "只有文字", [], []), "");
  assert.equal(mobileRecordContentError("拍照／视频", "", ["/uploads/fish.jpg"], []), "");
  assert.equal(mobileRecordContentError("拍照／视频", "", [], ["/uploads/fish.mp4"]), "");
});
