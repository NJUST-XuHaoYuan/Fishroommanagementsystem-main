import test from "node:test";
import assert from "node:assert/strict";
import { addDays, startOfWeek, scheduleSites } from "./schedule-calendar.mjs";
import { nextMonth } from "./schedule-allowance.mjs";
import { ensureRotaMonths, planMonth } from "./schedule-month.mjs";
import { coverageDay } from "./schedule-coverage.mjs";
import { changeStandards, dayNeed, standardsFor, standardsKey } from "./schedule-staffing.mjs";
import { scheduleRows } from "./schedule-rules.mjs";

const profiles = [1,3,2,5,4,6,1,4,2,5,7].map((restWeekday,i)=>({
  id:"p"+(i+1),name:"member"+(i+1),siteId:i<6?"nanjing":"jiangyin",restWeekday,
  shift:[2,3,6,7].includes(i)?"early":"late"
}));

test("calendar rota preserves weekdays, both shifts and optimal daily balance through leap years",()=>{
  const docs = new Map(), last=new Map();
  for (let month="2027-01";month<"2031-01";month=nextMonth(month)) {
    const saved = structuredClone(docs);
    const weeks=planMonth(profiles,docs,month);
    assert.deepEqual(docs,saved);
    for (const [week,doc] of weeks) docs.set(week,doc);
    const byPerson=new Map(profiles.map(p=>[p.id,0])), daily=[[],[],[]];
    for (let d=month+"-01";d<nextMonth(month)+"-01";d=addDays(d,1)) {
      const {rows}=docs.get(startOfWeek(d));
      const weekday=new Date(d).getUTCDay()||7;
      for (const row of rows) {
        const off=row.restDates.includes(d);
        if (row.restWeekday===weekday) assert.ok(off,d+" "+row.id);
        if (!off) continue;
        assert.notEqual(last.get(row.id),addDays(d,-1));
        last.set(row.id,d);
        byPerson.set(row.id,byPerson.get(row.id)+1);
      }
      scheduleSites.forEach((site,i)=>{
        const day=coverageDay(rows,{},site,d);
        assert.ok(day.early.length>=1 && day.late.length>=1 && day.rest<=2);
        daily[i].push(day.rest);
      });
      daily[2].push(daily[0].at(-1)+daily[1].at(-1));
    }
    assert.deepEqual([...byPerson.values()],profiles.map(()=>6));
    for (const counts of daily) assert.ok(Math.max(...counts)-Math.min(...counts)<=1);
    if (month==="2027-01") assert.equal(daily[2].filter(n=>n===3).length,4);
  }
});

test("never fills over fixed duties, daily staffing and single shift coverage, even with unused days",()=>{
  const date="2027-01-04";
  const doc={rows:[],plans:[{id:"a",date,siteId:"nanjing",assignees:[profiles[0]]}],
    needs:[{siteId:"jiangyin",date,early:2,late:1}]};
  const records=new Map([[date,doc]]);
  const people=profiles.filter(p=>p.id!=="p4");
  const planned=planMonth(people,records,"2027-01");
  const rests=id=>[...planned.values()].flatMap(w=>w.rows.find(r=>r.id===id).restDates);
  assert.equal(rests("p1").length,6);
  assert.ok(!rests("p1").includes(date) && !rests("p7").includes(date));
  assert.deepEqual(rests("p3"),[]);
  const history={minimumFrom:"2027-01-01"};
  const standards=standardsFor(history,date);
  assert.equal(standards.nanjing.early,1);
  assert.equal(dayNeed(history,doc,"nanjing","2026-12-31").early,null);
  assert.throws(()=>changeStandards(history,{week:date,currentWeek:date,today:date},
    {siteId:"nanjing",early:0,late:0,expected:standards.nanjing.version}),/至少一人/);
});

test("month rollover never fills a deliberate cancellation or overwrites a split week",async()=>{
  const docs=new Map([["defaults",{cycle:{start:"2027-01-01"}}],[standardsKey,{minimumFrom:"2027-01-01"}]]);
  const save=(k,v)=>docs.set(k,v);
  await ensureRotaMonths(profiles,docs,"2026-12-30",save);
  assert.equal(docs.get("defaults").cycle.through,"2027-01");
  const edited=docs.get("2027-01-04").rows[0];
  Object.assign(edited,{restDates:[],restDate:"",restSource:"self",source:"self"});
  await ensureRotaMonths(profiles,docs,"2027-01-01",save);
  const split=docs.get("2027-02-22");
  assert.ok(split.rows.length);
  assert.equal(docs.get("2027-01-04").rows[0].restDates.length,0);
  await ensureRotaMonths(profiles,docs,"2027-01-02",()=>assert.fail("duplicate write"));
  const first="2027-03-29", custom=scheduleRows(profiles);
  custom[0].days[first]="early";
  Object.assign(custom[0],{source:"admin",restSource:"admin",restDates:["2027-03-30"]});
  docs.set(first,{rows:custom,plans:[]});
  await ensureRotaMonths(profiles,docs,"2027-02-01",save);
  await ensureRotaMonths(profiles,docs,"2027-03-01",save);
  const preserved=docs.get(first).rows[0];
  assert.deepEqual(preserved.restDates,["2027-03-30"]);
  assert.equal(preserved.days[first],"early");
});
