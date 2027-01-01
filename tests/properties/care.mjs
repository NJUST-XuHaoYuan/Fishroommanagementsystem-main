import assert from "node:assert/strict";
import { normalizeWaterQualityRecord, formatWaterQualityMeasurements } from "../../server/water-quality-rules.mjs";
import { property } from "./check.mjs";
import { ui } from "./client.mjs";
import { applyStockCondition, preserveLegacyStockCondition } from "../../server/stock-condition.mjs";
import { soldFishConditionNotifications } from "../../server/sold-fish-condition-notifications.mjs";
import { fishRecordLocation, endOffTankTreatment, normalizeTreatmentBucket, preserveServerOwnedOffTankTreatment } from "../../server/off-tank-treatment.mjs";
import { currentTreatmentBuckets, assertBucketRecordMembers, normalizeBucketRecordTarget, latestWholeBucketTimes } from "../../server/treatment-bucket-records.mjs";
import { assertMaintenanceExpectedItems } from "../../server/maintenance-save-rules.mjs";
import { planMaintenancePublicVisibility } from "../../server/maintenance-public-visibility.mjs";
import { maintenanceRecordLocation } from "../../server/maintenance-scope-rules.mjs";
import { duplicateMaintenancePlans } from "../../server/maintenance-plan-duplicates.mjs";
import { formatWaterQualityValue } from "../../server/water-quality-value.mjs";
import { formatMaintenanceSummaryTime } from "../../src/app/utils/maintenanceSummaryTime.ts";

const { mobileFishHealthChange, mobileFishFeedingChange, mobileRecordContentError } = await ui("mobileFishStatus");
const { batchTreatmentChange, bucketRecordChange, toggleTreatmentFish } = await ui("treatmentBuckets");
const { freezeMobileLossItems, mobileLossRequest, mobileLossValidation } = await ui("mobileLoss");
const { mobileWaterDisplayValue, mobileWaterMeasurement } = await ui("mobileWaterQuality");
const { latestWaterQualityMeasurements } = await ui("latestWaterQualityMeasurements");
const at = "2026-12-08T15:55:23+08:00";
const initial = { id: "fish", siteId: "a", subTankId: "tank", status: "healthy", feeding: false, feedingType: "", diseaseNote: "" };
const owner = { id: "p", username: "seller", accountEnabled: true };

property("M01", "手机与管理端健康、开口独立，选填说明随对应状态清除，售后变化只通知实际负责人一次", ({ array, int, pick, bool }) =>
  array(int(1, 14), () => [pick(["health", "feeding", "loss"]), bool(), bool()]),
steps => {
  let fish = { ...initial, sold: true }, sick = false, eating = false, note = "", type = "";
  let notifications = [];
  for (const [i, [kind, on, annotate]] of steps.entries()) {
    const previous = fish;
    if (kind === "health") {
      sick = on;
      note = sick && annotate ? "观察记录" : "";
      fish = applyStockCondition(fish, mobileFishHealthChange(fish, sick ? "sick" : "healthy", " " + note).details);
    } else if (kind === "feeding") {
      eating = on;
      type = eating && annotate ? "颗粒" : "";
      fish = applyStockCondition(fish, mobileFishFeedingChange(fish, eating, type + " ").details);
    } else fish = { ...fish, lost: true };
    assert.deepEqual([fish.status, fish.feeding, fish.feedingType, fish.diseaseNote],
      [sick ? "sick" : eating ? "feeding" : "healthy", eating, type, note]);
    const legacy = preserveLegacyStockCondition({ ...fish, feeding: !eating, diseaseNote: "旧值", feedingType: "旧值" }, fish);
    assert.deepEqual([legacy.feeding, legacy.feedingType, legacy.diseaseNote], [eating, type, note]);
    const order = { id: "active", items: [{ stockItemId: fish.id }], contactPersonnelId: owner.id };
    const changed = previous.status !== fish.status || previous.feeding !== fish.feeding || !!previous.lost !== !!fish.lost;
    const send = () => soldFishConditionNotifications({
      state: { personnel: [owner], notifications, orders: [order, { ...order, id: "cancel", status: "cancelled" },
        { ...order, id: "returned", items: [{ stockItemId: fish.id, inventoryRemovedAt: at }] }] },
      before: [previous], after: [fish], account: { id: "op", username: "operator" }, eventId: "e" + i, changedAt: at,
    });
    const sent = send();
    assert.deepEqual(sent.added.map(n => [n.recipientUsername, n.orderId, n.stockItemId]), changed ? [["seller", "active", "fish"]] : []);
    notifications = sent.notifications;
    assert.equal(send().added.length, 0);
    if (fish.lost) break;
  }
}, [[["feeding", true, true], ["health", true, true], ["health", false, false], ["feeding", false, false], ["loss", true, false]]]);

const placement = (id, bucketNo, siteId = "a", sick = false) => ({
  ...initial, id, siteId, status: sick ? "sick" : "healthy", offTankTreatmentRevision: "rev-" + id,
  offTankTreatment: { siteId, id: "t-" + id, originSubTankId: "tank", bucketNo, revision: "rev-" + id },
});
const context = { isInTank: item => !item.lost, stockSiteId: item => item.siteId };
const entry = { text: "记录", date: at, photos: [], videos: [] };

property("M02", "健康与疾病均可按治疗桶记，跨场地同桶号独立，回缸后不沿用旧桶", ({ int, bool, pick }) => ({
  number: int(1, 999), sick: bool(), kind: pick(["维护", "观察"]),
}), ({ number, sick, kind }) => {
  const bucketNo = normalizeTreatmentBucket(" ａ-" + number + " ");
  assert.equal(bucketNo, "A-" + number);
  const fish = placement("a1", bucketNo, "a", sick);
  const stock = [fish, placement("b1", bucketNo, "b"), { ...placement("lost", bucketNo), lost: true }];
  const groups = currentTreatmentBuckets(stock, "a", context);
  assert.deepEqual(groups.get(bucketNo), [fish]);
  assert.equal(fishRecordLocation(fish).bucketNo, bucketNo);
  assert.equal(fishRecordLocation(fish).subTankId, undefined);
  const bucket = { siteId: "a", bucketNo, items: [fish] };
  const change = bucketRecordChange(bucket, { ...entry, scope: "all", kind, selectedIds: [] });
  const target = normalizeBucketRecordTarget(change.treatmentBucket, change.itemIds);
  assert.doesNotThrow(() => assertBucketRecordMembers(target, change.itemIds, stock, context));
  assert.throws(() => assertBucketRecordMembers(target, change.itemIds, [...stock, placement("new", bucketNo)], context), { code: "MAINTENANCE_STALE" });
  const { stockItem, bioRecord } = endOffTankTreatment(fish, { operator: "op", now: at, createId: prefix => prefix + "-end" });
  assert.equal(bioRecord.publicHidden, true);
  assert.deepEqual(fishRecordLocation(stockItem), { subTankId: "tank" });
  assert.equal(currentTreatmentBuckets([stockItem], "a", context).size, 0);
  assert.equal(endOffTankTreatment(stockItem).bioRecord, null);
  assert.deepEqual(fishRecordLocation(preserveServerOwnedOffTankTreatment(fish, stockItem)), { subTankId: "tank" });
  assert.equal(mobileRecordContentError(kind, "记录", [], []), "");
});

property("M03", "跨桶批量记录严格覆盖选鱼集合，重复、遗漏、换桶后回原桶都要重新核对", ({ array, int, bool }) =>
  array(int(2, 6), () => array(int(1, 6), i => i === 0 || bool())), selected => {
  const buckets = selected.map((rows, i) => ({ bucketNo: "B" + i, siteId: "a",
    items: rows.map((_, j) => placement(i + "-" + j, "B" + i, "a", j % 2 === 0)) }));
  const stock = buckets.flatMap(b => b.items);
  let ids = [];
  for (const [i, b] of buckets.entries()) ids = toggleTreatmentFish(ids, b.items.filter((_, j) => selected[i][j]));
  const change = batchTreatmentChange("a", buckets, { ...entry, kind: "治疗", scope: "batch", selectedIds: [...ids].reverse() });
  const target = normalizeBucketRecordTarget(change.treatmentBucket, change.itemIds);
  assert.deepEqual(target.buckets.flatMap(b => b.itemIds).sort(), [...ids].sort());
  assert.deepEqual(target.buckets.map(b => b.scope), selected.map(group => group.every(Boolean) ? "all" : "selected"));
  assert.doesNotThrow(() => assertBucketRecordMembers(target, ids, stock, context));
  assert.doesNotThrow(() => assertMaintenanceExpectedItems({ ...change, currentItems: stock }));
  assert.throws(() => normalizeBucketRecordTarget(target, [...ids, "unknown"]));
  assert.throws(() => normalizeBucketRecordTarget({ ...target, buckets: [...target.buckets, target.buckets[0]] }, ids));
  const moved = stock.map(f => f.id === ids[0] ? { ...f, offTankTreatmentRevision: "returned" } : f);
  assert.throws(() => assertMaintenanceExpectedItems({ ...change, currentItems: moved }), { code: "MAINTENANCE_STALE" });
  const records = stock.map(f => ({ stockItemId: f.id, siteId: f.siteId, bucketRecordScope: "all", bucketRecordId: "entry",
    bucketRecordKind: "治疗", date: at, bucketNo: f.offTankTreatment.bucketNo, offTankTreatmentRevision: f.offTankTreatmentRevision }));
  const latest = items => latestWholeBucketTimes(records, "a", currentTreatmentBuckets(items, "a", context));
  assert.equal(latest(stock).size, buckets.length);
  assert.equal(latest(moved).has("B0"), false);
  assert.equal(latest(moved).size, buckets.length - 1);
}, [[[true, false], [true, true]]]);

property("M04", "共享水体只在缸组记一次，子缸是录入位置，按鱼周期计划跟鱼不跟原缸", ({ pick, int }) => ({
  kind: pick(["观察", "下药", "测水质", "换水", "喂食"]), days: [int(1, 3), int(4, 7)],
}), ({ kind, days }) => {
  const group = { id: "group", subTanks: [{ id: "a" }, { id: "b" }] };
  const saved = maintenanceRecordLocation({ scope: "sub", subTankId: "a", action: kind }, { group });
  assert.deepEqual(saved, { scope: "group", recordedFromSubTankId: "a" });
  assert.throws(() => maintenanceRecordLocation({ subTankId: "foreign" }, { group }), { statusCode: 404 });
  assert.throws(() => maintenanceRecordLocation({ subTankId: "b" }, { group, current: { ...saved, tankGroupId: "group" } }), { statusCode: 409 });
  const plan = { enabled: true, siteId: "a", targetType: "fish", stockItemId: "f", tankId: "group",
    type: kind, frequency: "weekly", weekdays: days };
  const moved = { ...plan, tankId: "other", weekdays: [...days].reverse() };
  assert.equal(duplicateMaintenancePlans([plan], [moved]).length, 1);
  assert.equal(duplicateMaintenancePlans([plan], [{ ...moved, stockItemId: "other" }]).length, 0);
  assert.equal(duplicateMaintenancePlans([{ ...plan, enabled: false }], [moved]).length, 0);
});

property("M05", "单条养护隐藏仅同步该条派生记录，开关可重试且不会覆盖原始内容", ({ int, bool }) => ({
  count: int(1, 15), viaFish: bool(), hidden: bool(),
}), ({ count, viaFish, hidden }) => {
  const log = { id: "log", siteId: "a", operator: "operator", publicHidden: !hidden, notes: "原文", date: at };
  const tied = Array.from({ length: count }, (_, i) => ({ id: "r" + i, sourceType: "dailyLog", sourceLogId: log.id,
    siteId: "a", publicHidden: !hidden, text: "记录" + i, operator: "op", photos: ["/uploads/x.png"] }));
  const other = { ...tied[0], id: "extra", sourceLogId: "another" };
  const state = { logs: [log], bioRecords: [...tied, other] };
  const snapshot = structuredClone(state);
  const change = { kind: viaFish ? "bio" : "daily", recordId: viaFish ? tied[0].id : "log", hidden, expectedHidden: !hidden };
  const result = planMaintenancePublicVisibility(state, change);
  assert.deepEqual(result.logs, [{ ...log, publicHidden: hidden }]);
  assert.deepEqual(result.bioRecords, [...tied.map(r => ({ ...r, publicHidden: hidden })), other]);
  assert.equal(planMaintenancePublicVisibility(result, change).idempotent, true);
  const reversed = planMaintenancePublicVisibility(result, { ...change, expectedHidden: hidden, hidden: !hidden });
  assert.deepEqual(reversed.bioRecords, snapshot.bioRecords);
  assert.deepEqual(state, snapshot);
});

property("M06", "水质精度是最少显示位数，小数、零和负值在手机录入、保存、回显往返一致", ({ int }) => ({
  raw: (int(-999999, 999999) / 1e7).toFixed(7), precision: int(0, 4),
}), ({ raw, precision }) => {
  const parameter = { id: "nitrate", name: "硝酸盐", unit: "mg/L", precision, testMethods: ["仪器"] };
  const m = mobileWaterMeasurement(parameter, raw, "仪器");
  const save = (values, param = parameter, existingRecord) => normalizeWaterQualityRecord({ values, measuredAt: at, subTankId: "tank" },
    { group: { id: "g", siteId: "a", subTanks: [{ id: "tank" }] }, parameters: [param], existingRecord, now: Date.parse(at) });
  const record = save([m]);
  assert.equal(record.scope, "group");
  assert.equal(record.values[0].value, Number(raw));
  assert.equal(record.values[0].testMethod, "仪器");
  const displayed = mobileWaterDisplayValue(m.value, precision);
  assert.equal(displayed, formatWaterQualityValue(m.value, precision));
  assert.equal(Number(displayed), Number(raw));
  assert.doesNotMatch(displayed, /[eE]/);
  assert.ok((displayed.split(".")[1] || "").length >= precision);
  assert.equal(formatWaterQualityMeasurements(record.values), "硝酸盐 " + displayed + " mg/L");
  assert.deepEqual(save([m], { ...parameter, name: "已更名", unit: "ppm", testMethods: [] }, record).values, record.values);
  assert.throws(() => save([m, m]));
  assert.throws(() => save([{ ...m, testMethod: "未配置方法" }]));
}, ["0", "0.05", "0.01", "0.099", "0.0000001", "-0.0000001"].map(raw => ({ raw, precision: 1 })));

property("M07", "每项水质取各自最近有效测量及时间，跨日标签按上海日历显示至分", ({ int, array, pick }) => ({
  keys: array(int(1, 21), () => pick(["ph", "nitrate", "salinity", "temperature"])), age: int(0, 12),
}), ({ keys, age }) => {
  const records = keys.map((parameterId, i) => ({ id: "m" + i, measuredAt: new Date(Date.parse(at) + i * 1000).toISOString(),
    values: [{ parameterId, value: i }] }));
  const invalid = { id: "bad", measuredAt: "无效时间", values: [{ parameterId: keys[0], value: 999 }] };
  const order = [...new Set(keys)].sort();
  const expected = order.map(key => {
    const i = keys.lastIndexOf(key);
    return [key, i, records[i].measuredAt];
  });
  for (const input of [records, [...records].reverse()]) {
    const latest = latestWaterQualityMeasurements([invalid, ...input], order);
    assert.deepEqual(latest.map(v => [v.measurement.parameterId, v.measurement.value, v.measuredAt]), expected);
  }
  const midnight = Date.parse("2027-01-01T00:00:00+08:00");
  const instant = midnight - 86400000 * age + (age === 0 ? 0 : 86399000);
  const calendar = new Date(instant + 28800000).toISOString().slice(0, 10);
  const label = formatMaintenanceSummaryTime(new Date(instant).toISOString(), midnight);
  assert.equal(label.dateLabel, ["今天", "昨天", "前天"][age] || calendar);
  assert.equal(label.tone, ["today", "yesterday", "dayBefore"][age] || "older");
  assert.equal(label.timeLabel, age === 0 ? "00:00" : "23:59");
}, [0, 1, 2, 3].map(age => ({ keys: ["ph", "salinity", "ph"], age })));

property("M08", "手机报损拍照前冻结鱼只，必有图、原因可补，移缸后不得沿用旧选择",
  ({ int, bool }) => ({ count: int(1, 18), sold: bool() }), ({ count, sold }) => {
    const date = "2026-12-08";
    const current = Array.from({ length: count }, (_, i) => ({ ...initial, id: "f" + i, sold, inDate: date }));
    const skip = [{ lost: true }, { tankTransfer: { status: "in_transit" } }, { subTankId: "another" }, {}]
      .map((item, i) => ({ ...initial, ...item, id: "skip" + i }));
    const frozen = freezeMobileLossItems([...current, ...skip], "tank", new Set(["skip3"]), f => f.id, () => "");
    assert.deepEqual(frozen.map(f => f.expected.id), current.map(f => f.id));
    const photos = ["/uploads/proof.jpg"];
    assert.match(mobileLossValidation(frozen, date, date, []), /照片/);
    assert.match(mobileLossValidation(frozen, "2026-12-07", date, photos), /早于/);
    assert.match(mobileLossValidation(frozen, "2026-12-09", date, photos), /晚于/);
    assert.equal(mobileLossValidation(frozen, date, date, photos), "");
    const req = mobileLossRequest("qa-loss", frozen, date, "  ", photos);
    assert.equal(req.lossReason, "");
    assertMaintenanceExpectedItems({ ...req, currentItems: current });
    current[0].subTankId = "another";
    photos.pop();
    assert.equal(req.expectedItems[0].subTankId, "tank");
    assert.deepEqual(req.lossProof, ["/uploads/proof.jpg"]);
    assert.throws(() => assertMaintenanceExpectedItems({ ...req, currentItems: current }), { code: "MAINTENANCE_STALE" });
  });
