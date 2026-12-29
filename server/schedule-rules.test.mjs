import assert from "node:assert/strict";
import test from "node:test";
import { addDays, restLimit, scheduleCalendar } from "./schedule-calendar.mjs";
import {
  allocateRest, changeSchedule, checkRestCapacity, digest, rowVersion, scheduleProfiles, scheduleRows, updateProfiles,
} from "./schedule-rules.mjs";
import { projectWeek } from "./staff-schedule.mjs";

const week = "2027-01-04";
const next = scheduleCalendar(week, Date.parse("2026-12-31T08:30:00+08:00"));
const current = scheduleCalendar(week, Date.parse(week + "T00:00:00+08:00"));
const group = (count, siteId = "nanjing") => Array.from({ length: count }, (_, i) =>
  ({ id: siteId + i, name: "同名员工", siteId, shift: i % 2 === 0 ? "early" : "late" }));
const choose = (rows, i, day, siteId = "nanjing") => changeSchedule(rows, next, { id:rows[i].id, accessRole:"staff" }, {
  action:"choose", week, shift:"early", siteId, restDate:day, expected:rowVersion(week,rows[i]),
});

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
