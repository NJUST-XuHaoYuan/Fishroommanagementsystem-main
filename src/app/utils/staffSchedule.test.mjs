import assert from "node:assert/strict";
import test from "node:test";
import { monday, offsetDate, restSlots, scheduleBoards, shiftOn, siteMembers, staffColumns, timelineStart, timelineWeeks, weekRange } from "./staffSchedule.ts";

test("PC roster keeps my own column first without changing the site's staff order", () => {
  const rows = [{id:"a",siteId:"nanjing"},{id:"b",siteId:"jiangyin"},{id:"c",siteId:"nanjing"},{id:"d",siteId:""}];
  assert.deepEqual(siteMembers(rows,"nanjing","c").map(row=>row.id),["c","a"]);
  assert.deepEqual(siteMembers(rows,"jiangyin","c").map(row=>row.id),["b"]);
  assert.deepEqual(rows.map(row=>row.id),["a","b","c","d"]);
});

test("the last free slot recalculates after joining, retaining, or changing a selection", () => {
  const day = "2026-12-28";
  const cap = { nanjing:{limit:2,joiningLimit:3} };
  const rows = Array.from({length:7},(_,id)=>({id:String(id),siteId:"nanjing",restDate:id<2?day:""}));
  assert.equal(restSlots(rows,rows[0],"nanjing",cap,day)[0].full,false);
  assert.equal(restSlots(rows,rows[2],"nanjing",cap,day)[0].full,true);
  const slots=restSlots(rows,{id:"visitor",siteId:""},"nanjing",cap,day);
  assert.equal(slots[0].full,false);
  assert.equal(slots[0].limit,3);
  assert.equal(slots[0].others.length,2);
  assert.equal(slots[6].date,"2027-01-03");
  assert.equal(monday(slots[6].date),day);
  assert.equal(weekRange(day),"2026 年 12 月 28 日 – 2027 年 1 月 3 日");
});

test("the rest day overrides daily shift exceptions, which override the weekly default", () => {
  const member = {shift:"early",days:{"2027-01-01":"late","2027-01-02":"late"},restDate:"2027-01-01"};
  assert.equal(shiftOn(member,"2027-01-01"),"rest");
  assert.equal(shiftOn(member,"2027-01-02"),"late");
  assert.equal(shiftOn(member,"2027-01-03"),"early");
});

test("the scrolling date range covers a Sunday and its following Monday and stays within supported weeks", () => {
  const start = timelineStart("2027-01-03");
  assert.equal(monday(start), start);
  assert.equal(offsetDate(start, 7 * timelineWeeks - 1), "2027-01-10");
  assert.equal(timelineStart("2000-01-05"), "2000-01-03");
  assert.equal(offsetDate(timelineStart("2099-12-31"), 7 * (timelineWeeks - 1)), "2099-12-28");
});

test("a cross-week view keeps the right people, sites, plans and next-week selection for each date", () => {
  const a = { id: "a", siteId: "nanjing" };
  const b = { id: "b", siteId: "nanjing" };
  const moved = { ...a, siteId: "jiangyin" };
  const next = { week: "2027-01-04", rows: [a,b], plans: ["到货"] };
  const later = { week: "2027-01-11", rows: [moved,b], plans: ["维护"] };
  const weeks = scheduleBoards({ ...next, weeks: [next,later], me: "b", nextWeek: next.week });
  assert.deepEqual(staffColumns(weeks, "nanjing"), [b,a]);
  assert.deepEqual(staffColumns(weeks, "jiangyin"), [moved]);
  assert.deepEqual(weeks[1].rows, later.rows);
  assert.deepEqual(weeks[1].nextRows, next.rows);
  assert.deepEqual(weeks[1].plans, later.plans);
  const past = scheduleBoards({ ...later, weeks:[later], me:"b", nextRows:next.rows });
  assert.deepEqual(past[0].nextRows, next.rows);
});
