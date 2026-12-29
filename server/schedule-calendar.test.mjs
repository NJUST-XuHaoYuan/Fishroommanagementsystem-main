import assert from "node:assert/strict";
import test from "node:test";
import { addDays, isRestCutoff, restCutoffTime, restLimit, scheduleCalendar, scheduleCalendars, scheduleRange, startOfWeek } from "./schedule-calendar.mjs";

test("the calendar week rolls over at China Monday midnight, including across New Year", () => {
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

test("next week's choice cutoff includes Saturday noon in China even when the preceding Saturday is in December", () => {
  const week = "2028-01-03";
  const noon = Date.parse("2028-01-01T04:00:00Z");
  assert.equal(restCutoffTime(week), noon);
  assert.equal(isRestCutoff(week, noon - 1), false);
  assert.equal(isRestCutoff(week, noon), true);
  assert.equal(isRestCutoff(week, noon + 1), true);
  assert.equal(restCutoffTime("2029-01-01"), Date.parse("2028-12-30T12:00:00+08:00"));
});

test("daily rest capacity increments per seven people, independently at each site", () => {
  assert.deepEqual([0,1,6,7,8,13,14,15,21,22].map(restLimit), [0,2,2,2,3,3,3,4,4,5]);
});

test("continuous weeks start at an explicit Monday or a server-relative offset across the China week boundary", () => {
  const monday = Date.parse("2027-01-03T16:00:00Z");
  const range = query => scheduleRange(new URLSearchParams(query));
  const window = range("weeks=5&before=2");
  assert.equal(range("week=2027-01-04"), undefined);
  assert.deepEqual(range("weeks=1"), { count:1, before:0 });
  assert.deepEqual(range("weeks=5&before=4"), { count:5, before:4 });
  assert.deepEqual(scheduleCalendars(null,window,monday-1).map(item => item.week),
    ["2026-12-14","2026-12-21","2026-12-28","2027-01-04","2027-01-11"]);
  const current = scheduleCalendars(null,window,monday);
  assert.equal(current[2].week,"2027-01-04");
  assert.ok(current.every(item => item.today === current[2].week && item.nextWeek === "2027-01-11"));
  assert.deepEqual(current.flatMap(item => item.dates), Array.from({length:35}, (_,i)=>addDays("2026-12-21",i)));
  const explicit = scheduleCalendars("2028-02-28",range("weeks=2"),monday);
  assert.deepEqual(explicit.map(item=>item.week),["2028-02-28","2028-03-06"]);
  assert.throws(()=>scheduleCalendars("2099-12-28",range("weeks=2"),monday),/周一/);
});

test("continuous roster ranges reject ambiguous, non-integral and unbounded requests", () => {
  for (const input of ["weeks=", "weeks=0", "weeks=6", "weeks=-1", "weeks=2.0", "weeks=01", "weeks=2e0",
    "weeks=1%20", "weeks=2&weeks=2", "before=0", "weeks=3&before=", "weeks=1&before=1",
    "weeks=5&before=5", "weeks=5&before=01", "weeks=5&before=-1", "weeks=5&before=2&before=2",
    "weeks=3&week=2027-01-04&before=0", "weeks=3&week=2027-01-04&week=2027-01-11"]) {
    assert.throws(() => scheduleRange(new URLSearchParams(input)), {statusCode:400}, input);
  }
});
