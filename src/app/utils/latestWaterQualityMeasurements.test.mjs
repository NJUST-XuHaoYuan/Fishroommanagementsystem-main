import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { maintenanceSummaryTimestamp } from "./maintenanceSummaryTime.ts";

let vite, latest;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] } });
  ({ latestWaterQualityMeasurements: latest } = await vite.ssrLoadModule("/src/app/utils/latestWaterQualityMeasurements.ts"));
});
after(async () => { await vite?.close(); });
const value = (parameterId, number, snapshot = {}) => ({ parameterId, value: number, parameterName: parameterId, unit: "", precision: 2, ...snapshot });
const record = (id, measuredAt, values) => ({ id, measuredAt, values, tankGroupId: "group-a", operator: "tester", notes: "" });

test("today's pH does not hide yesterday's latest temperature and salinity", () => {
  const records = [record("today", "2026-12-10T09:00", [value("ph", 8.05)]),
    record("yesterday", "2026-12-09T19:00", [value("ph", 8.1), value("temperature", 25.6), value("salinity", 35)]),
    record("older", "2026-12-08T19:00", [value("temperature", 25.1)])];
  const before = structuredClone(records);
  const results = latest(records, ["temperature", "salinity", "ph"]);
  assert.deepEqual(results.map(row => [row.measurement.parameterId, row.measurement.value, row.recordId, row.measuredAt]), [
    ["temperature", 25.6, "yesterday", "2026-12-09T19:00"], ["salinity", 35, "yesterday", "2026-12-09T19:00"], ["ph", 8.05, "today", "2026-12-10T09:00"],
  ]);
  assert.deepEqual(records, before);
});

test("mixed offsets, seconds and milliseconds choose the true latest instant regardless of input order", () => {
  const records = [record("latest", "2026-12-10T00:00:00.101Z", [value("ph", 8.03)]),
    record("earlier-ms", "2026-12-10 08:00:00.100", [value("ph", 8.02)]),
    record("earlier-second", "2026-12-10T09:00:00.099+09:00", [value("ph", 8.01)]),
    record("earlier-day", "2026-12-09T23:59:59+08:00", [value("ph", 7.9)])];
  assert.equal(latest(records)[0].recordId, "latest");
  assert.equal(latest(records.toReversed())[0].recordId, "latest");
  assert.equal(maintenanceSummaryTimestamp("2026-12-10 08:00:00.100"), Date.parse("2026-12-10T00:00:00.100Z"));
  assert.equal(maintenanceSummaryTimestamp("2026-12-10"), Date.parse("2026-12-09T16:00:00Z"));
});

test("equal instants preserve the first record supplied", () => {
  const first = record("first", "2026-12-10T08:00:00+08:00", [value("ph", 8)]);
  const second = record("second", "2026-12-10T00:00:00Z", [value("ph", 9)]);
  assert.equal(latest([first, second])[0].recordId, "first");
  assert.equal(latest([second, first])[0].recordId, "second");
});

test("zero and small decimals survive while invalid measurements and timestamps are ignored", () => {
  const records = [record("valid", "2026-12-09T08:00", [value("ammonia", 0), value("nitrite", 0.004)]),
    record("bad-values", "2026-12-10T08:00", [value("ammonia", NaN), value("nitrite", Infinity), value("ph", "8.1"), value("", 5), value(" ", 6), null]),
    record("bad-date", "2026-02-30T08:00", [value("ammonia", 5)]),
    record("", "2026-12-10T09:00", [value("ammonia", 7)])];
  assert.deepEqual(latest(records).map(row => [row.measurement.parameterId, row.measurement.value]), [["ammonia", 0], ["nitrite", 0.004]]);
});

test("historical names, units, precision and methods stay intact, including removed parameters", () => {
  const snapshot = value("retired", 0.04, { parameterName: "旧硝酸盐名称", unit: "mg/L", precision: 3, testMethod: "旧试剂法" });
  const rows = latest([record("historical", "2026-12-09T08:00", [snapshot, value("orp", -150), value("ph", 8.1)])], ["ph", "ph", "renamed-parameter"]);
  assert.deepEqual(rows.map(row => row.measurement.parameterId), ["ph", "retired", "orp"]);
  assert.strictEqual(rows[1].measurement, snapshot);
  assert.deepEqual(rows[1].measurement, snapshot);
});

test("deleting the latest record falls back per parameter, and separate calls never share group data", () => {
  const old = record("old-a", "2026-12-09T08:00", [value("ph", 8.0)]);
  const recent = record("new-a", "2026-12-10T08:00", [value("ph", 8.1)]);
  const other = { ...record("only-b", "2026-12-10T09:00", [value("salinity", 34)]), tankGroupId: "group-b" };
  assert.equal(latest([old, recent])[0].recordId, "new-a");
  assert.deepEqual(latest([other]).map(row => row.recordId), ["only-b"]);
  assert.equal(latest([old])[0].recordId, "old-a");
  assert.deepEqual(latest([]), []);
});
