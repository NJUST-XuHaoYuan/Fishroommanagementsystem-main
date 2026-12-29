import assert from "node:assert/strict";
import test from "node:test";
import { addDays, restCutoffTime, restLimit, scheduleCalendar } from "./schedule-calendar.mjs";
import {
  allocateRest, changeSchedule, checkRestCapacity, digest, restDatesOf, rowVersion, scheduleProfiles, scheduleRows, updateProfiles, withRestDates,
} from "./schedule-rules.mjs";
import { projectWeek } from "./staff-schedule.mjs";

const week = "2027-01-04";
const beforeCutoff = Date.parse("2026-12-31T08:30:00+08:00");
const next = scheduleCalendar(week, beforeCutoff);
const current = scheduleCalendar(week, Date.parse(week + "T00:00:00+08:00"));
const group = (count, siteId = "nanjing") => Array.from({ length: count }, (_, i) =>
  ({ id: siteId + i, name: "同名员工", siteId, shift: i % 2 === 0 ? "early" : "late" }));
const choose = (rows, i, day, siteId = "nanjing") => changeSchedule(rows, next, { id:rows[i].id, accessRole:"staff" }, {
  action:"choose", week, shift:"early", siteId, restDate:day, expected:rowVersion(week,rows[i]),
}, beforeCutoff);

test("defaults use one unambiguous work site, not login permissions, and exclude disabled accounts", () => {
  const staff = [[], ["jiangyin"], ["nanjing","jiangyin"], ["nanjing"], ["nanjing"]].map((siteIds,i) =>
    ({ id:"id"+i, name:"同名员工", username:"u"+i, siteIds, visibleSiteIds:["nanjing"] }));
  staff[3].accountEnabled = false;
  staff[4].employmentStatus = "resigned";
  assert.equal(scheduleProfiles([{...staff[0],siteIds:["nanjing","beijing"]}],[])[0].siteId,"");
  const profiles = scheduleProfiles(staff, []);
  assert.deepEqual(profiles.map(r=>r.siteId), ["","jiangyin",""]);
  const changes = [{ id:"id0", siteId:"nanjing", shift:"late" }];
  const saved = updateProfiles(profiles,[],{ changes,expected:digest(profiles) });
  const updated = scheduleProfiles(staff,saved);
  assert.equal(updated[0].shift,"late");
  assert.equal(updated[0].siteId,"nanjing");
  assert.throws(()=>updateProfiles(profiles,[],{ changes:[...changes,...changes], expected:digest(profiles) }), /重复/);
  assert.throws(()=>updateProfiles(updated,saved,{ changes,expected:digest(profiles) }), /已更新/);
  const selected = choose(scheduleRows(profiles),0,week,"jiangyin");
  assert.deepEqual(scheduleRows(updated,selected,{applyDefaults:true})[0],selected[0]);
});

test("all growth thresholds rotate one rest per person, never reuse tomorrow's choices or exceed either site's limit", () => {
  for (let size=1;size<=35;size++) {
    const people = [...group(size),...group(15,"jiangyin"),...group(1,"")];
    const unconfirmed = projectWeek(people,{ rows:[],settled:false },next);
    assert.equal(unconfirmed.some(person=>person.restDate),false);
    const allocated = projectWeek(people,{ rows:unconfirmed,settled:false },current);
    assert.equal(allocated.at(-1).restDate,"");
    assert.equal(allocated.filter(row=>row.restSource==="auto").length,size+15);
    assert.deepEqual(allocateRest(allocated,week),allocated);
    checkRestCapacity(allocated);
    const rotated = allocateRest(scheduleRows(people),addDays(week,7),allocated);
    for (const [i,member] of allocated.slice(0,-1).entries()) {
      assert.ok(next.dates.includes(member.restDate));
      const desired = addDays(member.restDate, member.restDate === next.dates[6] ? 1 : 8);
      assert.equal(rotated[i].restDate,desired);
    }
    const occupied = next.dates.map(day=>allocated.filter(p=>p.siteId==="nanjing" && p.restDate===day).length);
    assert.ok(Math.max(...occupied)<=restLimit(size));
    assert.ok(Math.max(...occupied)-Math.min(...occupied)<=1);
  }
});

test("reselecting releases the old day, switching sites must keep both capacities valid", () => {
  let rows = scheduleRows([...group(8), ...group(7,"jiangyin")]);
  for (const i of [0,1,2]) rows = choose(rows,i,week);
  assert.throws(()=>choose(rows,3,week),/名额已满/);
  assert.throws(()=>choose(rows,3,week,"jiangyin"),/南京.*上限 2/);
  rows = choose(rows,2,addDays(week,1));
  rows = choose(rows,3,week,"jiangyin");
  rows = choose(rows,8,week,"jiangyin");
  rows = choose(rows,9,week,"jiangyin");
  assert.throws(()=>choose(rows,10,week,"jiangyin"),/江阴.*上限 3/);
  const settled=allocateRest(rows,week);
  for (const member of rows.filter(row=>row.restDate)) assert.deepEqual(settled.find(r=>r.id===member.id),member);
  checkRestCapacity(settled);
  assert.ok(settled.every(row=>row.restDate));
});

test("weekly exceptions survive a rest edit, locked schedules reject self edits, historical weeks keep their staff", () => {
  const people = group(7);
  const start = scheduleRows(people);
  const admin = {id:"manager",accessRole:"admin"};
  const setDay = allowChanges => changeSchedule(start,next,admin,{
    action:"assign", week, siteId:"nanjing", shift:"early", personId:start[0].id, days:{[week]:"late"},
    expected:rowVersion(week,start[0]), restDate:next.dates[1],allowChanges,
  });
  assert.throws(()=>choose(setDay(false),0,next.dates[2]),/管理员已安排/);
  const changed = choose(setDay(true),0,next.dates[2]);
  assert.equal(changed[0].days[week],"late");
  const frozen = allocateRest(changed,week);
  const historical = scheduleCalendar(week,Date.parse("2027-01-11"));
  assert.deepEqual(projectWeek([], {rows:frozen,settled:true}, historical),frozen);
  assert.throws(()=>changeSchedule(frozen,historical,admin,{action:"assign"}),/历史排班/);
});

test("a late joiner gets no retroactive day and never displaces a full last day", () => {
  const last = next.dates[6];
  const rows = scheduleRows(group(7));
  const sunday = allocateRest(rows,week,[],last);
  assert.deepEqual(sunday.map(p=>p.restDate).filter(Boolean),[last,last]);
  checkRestCapacity(sunday);
});

test("weekly multi-selection validates every date, retains shift exceptions and closes exactly at Saturday noon", () => {
  const initial = scheduleRows(group(7));
  initial[0].days[next.dates[1]] = "late";
  const select = (rows, dates, fields = {}, now = beforeCutoff) =>
    changeSchedule(rows, next, { id: rows[0].id, accessRole: "staff" }, {
      action: "choose", week, shift: "late", siteId: "jiangyin",
      expected: rowVersion(week, rows[0]), restDates: dates, ...fields,
    }, now);
  const chosen = select(initial, [next.dates[6], next.dates[1], week]);
  assert.deepEqual(chosen[0].restDates, [week, next.dates[1], next.dates[6]]);
  assert.equal(chosen[0].restDate, week);
  assert.equal(chosen[0].restChosen, true);
  assert.deepEqual(chosen[0].days, initial[0].days);
  assert.deepEqual(initial[0].restDates, []);
  assert.throws(() => select(initial, [week, week]), /重复/);
  assert.throws(() => select(initial, [week, addDays(week, 7)]), /本周/);
  assert.throws(() => select(initial, null), /本周/);
  assert.throws(() => select(initial, [week], { restDate: week }), /同时/);
  assert.throws(() => select(initial, [week], { restChosen: true }), /参数/);
  assert.throws(() => choose(chosen, 0, week), /刷新/);
  const reselection = select(chosen, [next.dates[2]], {}, restCutoffTime(week) - 1);
  assert.equal(reselection[0].restDate, next.dates[2]);
  const release = select(reselection, []);
  assert.equal(release[0].restChosen, false);
  assert.equal(release[0].restDate, "");
  assert.throws(() => select(chosen, [], {}, restCutoffTime(week)), /截止/);
  assert.throws(() => select(initial, [week], {}, restCutoffTime(week) + 1), /截止/);
});

test("second and later days consume site slots, including on a site transfer", () => {
  const rows = scheduleRows([...group(6), ...group(6, "jiangyin")]);
  const full = next.dates[3];
  rows[0] = withRestDates(rows[0], [week, full], "self");
  rows[1] = withRestDates(rows[1], [next.dates[2], full], "self");
  rows[6] = withRestDates(rows[6], [full], "self");
  checkRestCapacity(rows);
  const move = (person, selected) => changeSchedule(rows, next, { id: rows[person].id }, {
    action:"choose", week, siteId:"nanjing", shift:"early", restDates:selected, expected: rowVersion(week, rows[person]),
  }, beforeCutoff);
  assert.throws(() => move(2, [next.dates[1], full]), /南京.*上限 2/);
  assert.throws(() => move(6, [full]), /南京.*上限 2/);
  assert.doesNotThrow(() => move(6, [next.dates[1]]));
  assert.doesNotThrow(() => move(0, [full]));
});

test("automatic rounds keep old single-day selections, explicit no-rest weeks and both months' budgets", () => {
  const people = group(7);
  const split = "2026-12-28";
  const [a,b,c,d,e] = people;
  const rows = scheduleRows(people, [
    { ...a, source: "self", restDate: split, restSource: "self", days: {} },
    { ...b, source: "open", restDate: "", restSource: "admin", days: {} },
    withRestDates({ ...c, source: "open", days: {} }, [], "admin"),
    withRestDates({ ...d, source: "self", days: {} }, [], "approved"),
    withRestDates({ ...e, source: "self", days: {} }, [split, "2027-01-01"], "self"),
  ]);
  const budget = (row, month) => row.id === people[6].id ? 0 : month === "2026-12" ? 1 : 2;
  const allocated = allocateRest(rows, split, [], split, budget);
  assert.equal(allocated[0].restChosen, true);
  assert.deepEqual(allocated[0].restDates, [split]);
  assert.equal(allocated[1].restSource, "auto");
  assert.equal(allocated[2].restChosen, true);
  assert.equal(allocated[3].restChosen, true);
  assert.deepEqual(allocated.map(row => row.restDates.length), [1,3,0,0,2,3,0]);
  for (const i of [1,5]) {
    const dates = allocated[i].restDates;
    assert.equal(dates.filter(day => day.startsWith("2026-12")).length, 1);
    assert.equal(dates.filter(day => day.startsWith("2027-01")).length, 2);
    assert.equal(new Set(dates).size, 3);
    assert.equal(allocated[i].restDate, dates[0]);
  }
  assert.deepEqual(allocateRest(allocated, split, [], split, budget), allocated);
  assert.deepEqual(restDatesOf({ restDate: split }), [split]);
  assert.deepEqual(restDatesOf({ restDate: split, restDates: [] }), []);
  checkRestCapacity(allocated);
});

test("limited capacity gives one turn each before allocating anyone a second day", () => {
  const rows = scheduleRows(group(7));
  const allocated = allocateRest(rows, week, [], next.dates[3], () => 4);
  assert.ok(allocated.every(row => row.restDates.length >= 1));
  assert.equal(allocated.flatMap(row => row.restDates).length, 8);
  assert.equal(allocated.filter(row => row.restDates.length === 2).length, 1);
  checkRestCapacity(allocated);
});

test("administrator can schedule an explicit work week but cannot rewrite yesterday's day off", () => {
  const rows = scheduleRows(group(2));
  const assign = (calendar, restDates) => changeSchedule(rows, calendar, { accessRole:"admin" }, {
    week, action: "assign", personId: rows[0].id, siteId: "nanjing", shift:"early", allowChanges:true,
    expected:rowVersion(week,rows[0]), days:{}, restDates,
  }, restCutoffTime(week) + 1);
  const work = assign(current, []);
  assert.equal(work[0].restChosen, true);
  assert.equal(allocateRest(work, week)[0].restDate, "");
  const tuesday = scheduleCalendar(week, Date.parse(next.dates[1] + "T00:00:00+08:00"));
  assert.throws(() => assign(tuesday, [week]), /过去/);
  assert.doesNotThrow(() => assign(tuesday, [next.dates[1], next.dates[2]]));
});

test("default changes do not silently undo approvals or wipe past rest days", () => {
  const people = group(2);
  const [a,b] = scheduleRows(people);
  const saved = [withRestDates(a,[week],"approved"),withRestDates(b,[week],"auto")];
  const changed = people.map((p,i)=>({...p,siteId:i ? "" : "jiangyin"}));
  assert.deepEqual(scheduleRows(changed,saved,{applyDefaults:true}),saved);
});
