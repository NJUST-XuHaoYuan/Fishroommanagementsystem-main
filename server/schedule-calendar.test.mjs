import assert from "node:assert/strict";
import test from "node:test";
import { addDays, restLimit, scheduleCalendar, startOfWeek } from "./schedule-calendar.mjs";

test("the signup window rolls over at China Monday midnight, including across New Year", () => {
  const monday = Date.parse("2027-01-03T16:00:00Z");
  const before = scheduleCalendar(null, monday - 1);
  assert.equal(before.today, "2027-01-03");
  assert.equal(before.currentWeek, "2026-12-28");
  assert.equal(before.nextWeek, "2027-01-04");
  assert.equal(scheduleCalendar(null, monday).currentWeek, before.nextWeek);
  assert.equal(scheduleCalendar(null, monday).nextWeek, "2027-01-11");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(startOfWeek("2028-03-05"), "2028-02-28");
  for (const value of ["2027-02-29", "2027-01-03", "2026-12-28T00:00", [], "", "invalid"]) {
    assert.throws(() => scheduleCalendar(value), /周一/);
  }
});

test("daily rest capacity increments per seven people, independently at each site", () => {
  assert.deepEqual([0,1,6,7,8,13,14,15,21,22].map(restLimit), [0,2,2,2,3,3,3,4,4,5]);
});
