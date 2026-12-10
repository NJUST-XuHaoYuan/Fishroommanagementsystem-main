import assert from "node:assert/strict";
import test from "node:test";
import { formatMaintenanceSummaryTime as format } from "./maintenanceSummaryTime.ts";

test("Shanghai midnight uses calendar days and preserves minute precision", () => {
  const now = new Date("2026-12-10T00:01:20+08:00");
  assert.deepEqual(format("2026-12-10T00:00:59", now), { dateLabel: "今天", timeLabel: "00:00", tone: "today", fullLabel: "2026-12-10 00:00" });
  assert.deepEqual(format("2026-12-09 23:59:59", now), { dateLabel: "昨天", timeLabel: "23:59", tone: "yesterday", fullLabel: "2026-12-09 23:59" });
  assert.equal(format("2026-12-08T08:05", now).dateLabel, "前天");
  assert.equal(format("2026-12-07T08:05", now).dateLabel, "2026-12-07");
});

test("relative days cross a year boundary and leap day correctly", () => {
  const newYear = Date.parse("2027-01-01T12:00:00+08:00");
  assert.equal(format("2026-12-31 11:09", newYear).tone, "yesterday");
  assert.equal(format("2026-12-30", newYear).tone, "dayBefore");
  assert.equal(format("2024-02-29T19:15", new Date("2024-03-01T10:00:00+08:00")).tone, "yesterday");
});

test("UTC and offset instants are converted to Shanghai before labelling", () => {
  const now = Date.parse("2026-12-10T00:05:00+08:00");
  for (const value of ["2026-12-09T16:03:59.987Z", "2026-12-10T01:03:59+09:00", "2026-12-09T11:03:59-0500"]) {
    assert.deepEqual(format(value, now), { dateLabel: "今天", timeLabel: "00:03", tone: "today", fullLabel: "2026-12-10 00:03" });
  }
  assert.equal(format("2026-12-09T15:59:59Z", now).tone, "yesterday");
});

test("date-only records never acquire an invented midnight time", () => {
  const now = Date.parse("2026-12-10T12:00:00+08:00");
  assert.deepEqual(format("2026-12-10", now), { dateLabel: "今天", timeLabel: "", tone: "today", fullLabel: "2026-12-10" });
  assert.deepEqual(format("2026-12-01", now), { dateLabel: "2026-12-01", timeLabel: "", tone: "older", fullLabel: "2026-12-01" });
});

test("future dates and same-day future times use concrete dates", () => {
  const now = Date.parse("2026-12-10T12:00:00+08:00");
  for (const value of ["2026-12-11", "2026-12-10T12:01", "2026-12-10T04:00:00.001Z"]) {
    const result = format(value, now);
    assert.equal(result.tone, "older"); assert.match(result.dateLabel, /^2026-12-/);
  }
  assert.equal(format("2026-12-10T12:00:00", now).tone, "today");
});

test("invalid dates and malformed values safely return null instead of rolling over", () => {
  for (const value of ["", " ", "not a date", "2026-02-29", "2024-02-30", "2026-04-31T08:00Z", "0000-01-01", "2026-13-01", "2026-12-00", "2026-12-10T24:00", "2026-12-10T12:60", "2026-12-10T12:00:60", "2026-12-10T12:00+24:00", "2026-12-10T12:00+08:60", "2026-12-10junk", null, undefined]) {
    assert.equal(format(value), null, String(value));
  }
  assert.equal(format("2026-12-10", new Date("invalid")), null);
  assert.equal(format("2026-12-10", Infinity), null);
});

test("results do not depend on the computer timezone", () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["UTC", "America/Los_Angeles", "Asia/Shanghai"]) {
      process.env.TZ = zone;
      assert.deepEqual(format("2026-12-10 00:05", Date.parse("2026-12-09T16:10:00Z")), { dateLabel: "今天", timeLabel: "00:05", tone: "today", fullLabel: "2026-12-10 00:05" });
    }
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});
