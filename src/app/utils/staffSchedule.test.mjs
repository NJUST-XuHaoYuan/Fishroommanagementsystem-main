import assert from "node:assert/strict";
import test from "node:test";
import { canChooseNext, firstVisibleDate, monday, offsetDate, pendingRest, restChanges, restDays, restPreview, restSlots, toggleRest, scheduleBoards, shiftOn, siteMembers, staffColumns, timelineStart, timelineWeeks, visibleWeek, weekRange } from "./staffSchedule.ts";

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

test("the date jump puts yesterday first and follows the second row across a week, month and year", () => {
  for (const [day, first, week] of [
    ["2026-12-30", "2026-12-29", "2026-12-28"],
    ["2027-01-01", "2026-12-31", "2026-12-28"],
    ["2027-01-03", "2027-01-02", "2026-12-28"],
    ["2027-01-04", "2027-01-03", "2027-01-04"],
    ["2028-03-01", "2028-02-29", "2028-02-28"],
  ]) {
    assert.equal(firstVisibleDate(day), first);
    assert.equal(visibleWeek(first), week);
    assert.equal(firstVisibleDate(day, "week"), week);
    assert.equal(visibleWeek(week), week);
  }
  assert.equal(firstVisibleDate("2000-01-03"), "2000-01-03");
});

test("the scrolling range keeps a week behind and three ahead without exceeding the date limits", () => {
  const start = timelineStart("2027-01-03");
  assert.equal(start, "2026-12-21");
  assert.equal(offsetDate(start, 7 * timelineWeeks - 1), "2027-01-24");
  assert.equal(timelineStart("2027-01-04"), "2026-12-28");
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

test("multiple rest days stay chronological, preserve shift exceptions and support clearing the entire selection", () => {
  const day = "2026-12-31", next = "2027-01-01";
  const member = {shift:"early",days:{[day]:"late"},restDate:day};
  assert.deepEqual(restDays(member), [day]);
  const dates = toggleRest([next], day);
  assert.deepEqual(dates, [day, next]);
  const both = {...member, restDates: dates};
  assert.equal(shiftOn(both, day), "rest");
  assert.equal(shiftOn(both, next), "rest");
  const working = {...both, restDates: toggleRest(toggleRest(dates, day), next)};
  assert.equal(shiftOn(working, day), "late");
  assert.equal(shiftOn(working, next), "early");
  assert.deepEqual(restChanges(dates, [next, "2027-01-02"]), { addDates:["2027-01-02"], removeDates:[day] });
  assert.deepEqual(restChanges(dates, []), {addDates:[],removeDates:dates});
});

test("the second and subsequent selected days consume capacity at their own site", () => {
  const cap = { nanjing:{limit:2,joiningLimit:3} };
  const week = "2027-01-04", day = "2027-01-06";
  const rows = ["a","b","c"].map((id, i) => ({id,siteId:"nanjing",restDates:i<2?[week,day]:[]}));
  rows.push({id:"d",siteId:"jiangyin",restDates:[week,day]});
  assert.equal(restSlots(rows, rows[2], "nanjing", cap, week)[2].full,true);
  assert.equal(restSlots(rows, rows[1], "nanjing", cap, week)[2].full,false);
  assert.equal(restSlots(rows, rows[3], "nanjing", cap, week)[2].full,false);
  assert.deepEqual(restSlots(rows, rows[2], "nanjing", cap, week)[2].others.map(row=>row.id),["a","b"]);
});

test("selection previews split cross-month changes and include carry exactly once", () => {
  const member = {id:"a",restDates:["2026-12-28","2027-01-01"]};
  const balances = [
    {personId:"a",month:"2027-01",remaining:6},
    {personId:"b",month:"2026-12",remaining:9},
    {personId:"a",month:"2026-12",remaining:2},
  ];
  const remaining = selected => restPreview(balances, member, "2026-12-28", selected).map(entry=>entry.after);
  assert.deepEqual(remaining(member.restDates), [2,6]);
  assert.deepEqual(remaining([]), [3,8]);
  assert.deepEqual(remaining(["2027-01-01","2027-01-02"]), [3,6]);
  assert.deepEqual(remaining(["2026-12-28","2026-12-29","2026-12-30","2026-12-31"]), [-1,4]);
});

test("the server cutoff and admin lock route employees to approval, with only their own pending week shown", () => {
  const week = "2027-01-04", mine = {personId:"a",week,status:"pending"};
  const board = {nextClosed:false,me:"a",applications:[{...mine,personId:"b"},{...mine,status:"approved"},mine]};
  assert.equal(canChooseNext(board,{source:"self"}), true);
  assert.equal(canChooseNext(board,{source:"admin"}), false);
  assert.equal(canChooseNext({...board,nextClosed:true},{source:"self"}), false);
  assert.equal(pendingRest(board,week),mine);
  assert.equal(pendingRest(board,"2026-12-28"),undefined);
});
