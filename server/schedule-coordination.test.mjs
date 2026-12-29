import assert from "node:assert/strict";
import test from "node:test";
import { addDays, scheduleCalendar } from "./schedule-calendar.mjs";
import { allocateRest, changePlans, changeSchedule, rowVersion, scheduleRows, signalSchedule, withRestDates } from "./schedule-rules.mjs";
import { changeNeeds, changeStandards, checkCoverage, dayNeed, standardsFor, workForWeek } from "./schedule-staffing.mjs";
import { coverageDay } from "./schedule-coverage.mjs";
import { allowanceBook } from "./schedule-allowance.mjs";

const time = Date.parse("2027-01-12T17:30+08:00");
const week = "2027-01-18";
const cal = scheduleCalendar(week,time);
const initial = () => scheduleRows(Array.from({length:7},(_,i)=>({id:"p"+i,name:"员工"+i,siteId:"nanjing",shift:i<4?"early":"late"})));
const choose = (rows,dates,extra={}) => changeSchedule(rows,cal,{id:"p0"},{
  action:"choose",siteId:"nanjing",shift:"early",expected:rowVersion(week,rows[0]),restDates:dates,...extra,
},time);
const config = {siteId:"nanjing",early:3,late:2};
const now = scheduleCalendar(null,time);
const baseline=changeStandards({},now,{...config,expected:standardsFor({},now.today).nanjing.version});
const plans=[];
const work=workForWeek(baseline,{plans},week);

test("recurring headcounts take effect today, daily overrides survive edits until explicitly reset",()=>{
  assert.equal(dayNeed(baseline,{},"nanjing","2027-01-11").early,null);
  assert.equal(dayNeed(baseline,{},"jiangyin",week).early,null);
  const override={...config,early:4,late:0,custom:true,date:week,expected:work.needs[0].version};
  const needs=changeNeeds(baseline,{},cal,override);
  assert.throws(()=>changeNeeds(baseline,{needs},cal,override),/变化/);
  const updated=changeStandards(baseline,now,{...config,early:6,expected:standardsFor(baseline,now.today).nanjing.version});
  assert.equal(dayNeed(updated,{needs},"nanjing",week).early,4);
  assert.equal(dayNeed(updated,{needs},"nanjing",cal.dates[1]).early,6);
  assert.deepEqual(changeNeeds(updated,{needs},cal,{...override,expected:dayNeed(updated,{needs},"nanjing",week).version,custom:false}),[]);
  for (const early of [-1,1000,0.5,"4",NaN,true,undefined]) assert.throws(()=>changeNeeds(baseline,{},cal,{...override,early}),/人数|整数/);
  assert.throws(()=>changeNeeds(baseline,{},cal,{...override,date:now.today}),/日期/);
});

test("wishes are public but do not consume allowance or headcount, flexibility is opt-in only",()=>{
  const rows=initial();
  const chosen=choose(rows,[week],{flexDates:[week],wishDates:[cal.dates[1]]});
  const first=chosen[0];
  assert.equal(coverageDay(chosen,work,"nanjing",week).early.length,3);
  assert.equal(coverageDay(chosen,work,"nanjing",cal.dates[1]).early.length,4);
  const signal={expected:rowVersion(week,first),wishDates:[],flexDates:[]};
  const cleared=signalSchedule(chosen,cal,"p0",signal);
  assert.deepEqual(cleared[0].restDates,[week]);
  assert.deepEqual(cleared[0].flexDates,[]);
  assert.throws(()=>signalSchedule(chosen,cal,"p0",{...signal,personId:"p1"}),/参数/);
  assert.throws(()=>signalSchedule(chosen,cal,"p0",{...signal,flexDates:[week,week]}));
  assert.throws(()=>signalSchedule(chosen,cal,"p0",{...signal,wishDates:[week]}));
  assert.throws(()=>signalSchedule(chosen,cal,"p0",{...signal,flexDates:[cal.dates[1]]}));
  assert.throws(()=>signalSchedule(cleared,cal,"p0",signal),/刷新/);
  assert.deepEqual(withRestDates(first,[cal.dates[1]],"approved").wishDates,[]);
  assert.deepEqual(withRestDates(first,[],"approved").flexDates,[]);
  const onlyWish=choose(rows,[],{wishDates:[week]});
  assert.deepEqual(allocateRest(onlyWish,week,[],week,()=>1,work)[0].restDates,[]);
});

test("auto rota respects work by shift and skips assigned staff without changing approved dates",()=>{
  const rows=initial();
  const job={date:week,siteId:"nanjing",kind:"maintenance",note:"上午巡缸",shift:"early",assigneeIds:["p0"],planId:"",expected:"",requestId:"new"};
  const list=changePlans([],cal,job,rows);
  const duties={...work,plans:list};
  assert.throws(()=>changePlans([],cal,{...job,assigneeIds:["p0","p0"]},rows),/重复/);
  assert.throws(()=>changePlans([],cal,{...job,assigneeIds:["p5"]},rows),/班次/);
  assert.throws(()=>checkCoverage(rows,choose(rows,[week]),duties,cal),/维护需交接/);
  const allocated=allocateRest(rows,week,[],week,()=>5,duties);
  assert.ok(!allocated[0].restDates.includes(week));
  for (const d of cal.dates) {
    const day=coverageDay(allocated,duties,"nanjing",d);
    assert.equal(day.missing.length,0);
    assert.deepEqual(day.short,{early:0,late:0});
    assert.ok(day.rest<=2);
  }
  const assigned=choose(rows,[week]);
  const shortage={needs:[{date:week,siteId:"nanjing",early:4,late:2}],plans:list};
  assert.equal(coverageDay(assigned,shortage,"nanjing",week).missing.length,1);
  assert.throws(()=>checkCoverage(rows,assigned,shortage,cal),/早班会缺/);
  assert.doesNotThrow(()=>checkCoverage(assigned,rows,shortage,cal));
  assert.deepEqual(allocateRest(assigned,week,[],week,()=>1,shortage)[0].restDates,[week]);
  const moved=choose(rows,[],{siteId:"jiangyin"});
  assert.throws(()=>checkCoverage(rows,moved,shortage,cal),/南京/);
});

test("separate elapsed, reserved and bookable balances include downstream commitments only once",()=>{
  const ledger={month:"2027-01",base:4,holidays:1,grants:[{personId:"a",carry:1,adjustment:0}]};
  const data=new Map([["2027-01-11",{rows:[{id:"a",restDates:["2027-01-11","2027-01-12","2027-01-13"]}]}],
    ["2027-02-01",{rows:[{id:"a",restDates:Array.from({length:7},(_,i)=>addDays("2027-02-01",i))}]}],
    ["2027-02-08",{rows:[{id:"a",restDates:["2027-02-08","2027-02-09"]}]}]]);
  const book=allowanceBook(data,ledger,now.today);
  const {taken,booked,used,remaining,unspent,available}=book.summary("a","2027-01");
  assert.deepEqual([taken,booked,used,remaining,unspent,available],[1,2,3,3,5,2]);
  assert.equal(book.summary("a","2027-02").remaining,2);
  assert.equal(book.summary("a","2027-02").taken,0);
});

test("automatic rounds leave the only usable day to staff with fixed duties",()=>{
  const people=initial().slice(0,3);
  const plans=cal.dates.slice(1).map((date,i)=>({id:String(i),siteId:"nanjing",date,
    kind:"arrival",shift:"early",assignees:people.slice(1).map(({id,name})=>({id,name}))}));
  const previous=people.map(row=>({...row,restDates:[addDays(week,-1)]}));
  const result=allocateRest(people,week,previous,week,()=>1,{plans,needs:[]});
  assert.deepEqual(result[1].restDates,[week]);
  assert.deepEqual(result[2].restDates,[week]);
  assert.equal(result[0].restDates.length,1);
  assert.ok(!result[0].restDates.includes(week));
  assert.ok(cal.dates.every(d=>coverageDay(result,{plans},"nanjing",d).missing.length===0));
});
