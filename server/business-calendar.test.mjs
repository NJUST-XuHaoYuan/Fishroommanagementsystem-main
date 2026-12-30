import assert from "node:assert/strict";
import test from "node:test";
import { businessDate } from "./business-calendar.mjs";

test("entry, customer and stocktake dates follow the Beijing calendar across midnight, year-end and leap days", () => {
  for (const [utc, day] of [
    ["2026-12-31T15:59:59.999Z","2026-12-31"],
    ["2026-12-31T16:00:00.000Z","2027-01-01"],
    ["2028-02-28T16:00:00Z","2028-02-29"],
    ["2028-02-29T16:00:00Z","2028-03-01"],
  ]) assert.equal(businessDate(Date.parse(utc)), day);
});
