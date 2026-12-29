import assert from "node:assert/strict";
import test from "node:test";
import { dayRoster, firstEditable, offsetDate, restPreview, scheduleBoards } from "./staffSchedule.ts";
import { blockReason,clickDate,coordinationDays,dayStaffing,makeTrial,trialResult,workOf } from "./rosterCoordination.ts";

const week="2026-12-28";
const dates=Array.from({length:7},(_,i)=>offsetDate(week,i));
const row={id:"my",name:"小林",siteId:"nanjing",shift:"early",days:{},restDates:[dates[3]],flexDates:[dates[3]]};
const p={...row,id:"p",name:"小徐",restDates:[dates[2]],flexDates:[]};
const peer={...p,id:"q",name:"小夏",shift:"late"};
const board={
  week,dates,me:"my",today:dates[1],rows:[row,p,peer],
  capacity:{nanjing:{limit:2},jiangyin:{limit:0}},
  balances:[{personId:"my",month:"2026-12",remaining:2,available:2},{personId:"my",month:"2027-01",remaining:5,available:3}],
  coverage:{[week]:{needs:[{siteId:"nanjing",date:dates[3],early:2,late:1}]}},
  plans:[{id:"a",date:dates[5],kind:"arrival",siteId:"nanjing",shift:"early",assignees:[{id:row.id,name:row.name}]}],
};

test("a single-week response and the continuous board protect the same duty even with vacant leave places",()=>{
  const [same]=scheduleBoards({...board,weeks:[board]});
  for(const b of [board,same]){
    assert.match(blockReason(b,row,dates[5]),/到货需交接/);
    assert.match(blockReason(b,row,dates[2]),/休息已满/);
    const first=makeTrial(b,row,"choose");
    const wish=clickDate(b,row,clickDate(b,row,first,dates[2]),dates[5]);
    assert.deepEqual(wish.dates,row.restDates);
    assert.deepEqual(wish.wishes,[dates[2],dates[5]]);
    const result=trialResult(b,row,wish);
    assert.equal(result.changed,true);
    assert.deepEqual(result.affected,[]);
    assert.deepEqual(result.preview.map(m=>m.bookableAfter),[2,5]);
    assert.deepEqual(clickDate(b,row,first,dates[0]),first);
  }
});

test("two-day trial previews headcount, carries into January once, and undo restores the original intent",()=>{
  const first=makeTrial(board,row,"request");
  const removed=clickDate(board,row,first,dates[3]);
  assert.deepEqual(removed.flex,[]);
  const undo=clickDate(board,row,removed,dates[3]);
  assert.deepEqual(undo.flex,row.flexDates);
  assert.equal(trialResult(board,row,undo).changed,false);
  const newDay=clickDate(board,row,removed,dates[4]);
  const result=trialResult(board,row,newDay);
  assert.deepEqual(result.affected,[dates[3],dates[4]]);
  assert.deepEqual(row.restDates,[dates[3]]);
  assert.deepEqual(result.preview.map(m=>m.bookableAfter),[3,5]);
  const work=workOf(board,week);
  assert.equal(dayStaffing(result.rows,work,row.siteId,dates[3]).short.early,0);
  assert.equal(dayStaffing(result.rows,work,row.siteId,dates[4]).early.length,1);
  assert.equal(clickDate(board,row,first,dates[2]),first);
});

test("signed previews ignore downstream reservations and count a released carry once",()=>{
  const held=board.balances.map(m=>({...m,remaining:0,available:0}));
  const extra=clickDate(board,row,makeTrial(board,row,"request"),dates[1]);
  assert.equal(trialResult({...board,balances:held},row,extra).overdrawn,true);
  const sameTotal=restPreview(held,row,week,[dates[4]]);
  assert.deepEqual(sameTotal.map(m=>m.bookableAfter),[1,0]);
  assert.deepEqual(restPreview(held,row,week,[]).map(m=>m.bookableAfter),[1,1]);
});

test("a volunteer must cover the short shift, and an employee can also be available on a daily exception",()=>{
  const early=coordinationDays(board,"nanjing")[0];
  assert.equal(early.date,dates[3]);
  assert.equal(early.canHelp,true);
  assert.deepEqual(early.candidates.map(r=>r.id),["my"]);
  const changed={...row,days:{[dates[3]]:"late"}};
  const wrong=coordinationDays({...board,rows:[changed,p,peer]},"nanjing")[0];
  assert.equal(wrong.canHelp,false);
  assert.deepEqual(wrong.candidates,[]);
  assert.deepEqual(coordinationDays(board,"jiangyin"),[]);
  const signal=makeTrial(board,row,"signal");
  const wished=clickDate(board,row,signal,dates[6]);
  assert.deepEqual(wished.dates,row.restDates);
  assert.deepEqual(wished.wishes,[dates[6]]);
});

test("work without any on-duty person is visible even before management sets a numeric minimum",()=>{
  const blank={...board,rows:[],coverage:{},plans:[],forecast:[{date:dates[6],siteId:"nanjing",orders:2,fish:3}]};
  assert.equal(coordinationDays(blank,"jiangyin").length,0);
  const alerts=coordinationDays(blank,"nanjing");
  assert.equal(alerts.length,1);
  assert.match(alerts[0].summary,/无人在岗/);
  const late={...blank,rows:[p],forecast:[],plans:[{...board.plans[0],shift:"late",assignees:[]}]};
  assert.match(coordinationDays(late,"nanjing")[0].summary,/晚班有计划/);
});

test("the split-week archive never spills into other weeks or accepts pre-cutover edits",()=>{
  const earlier={until:"2027-01-01",rows:[peer],capacity:board.capacity};
  const split={...board,earlier,rotaStart:earlier.until};
  const other={...board,week:"2027-01-04"};
  const [first,next]=scheduleBoards({...split,weeks:[split,other]});
  assert.equal(firstEditable(first),"2027-01-01");
  assert.deepEqual(dayRoster(first,"2026-12-31").rows,[peer]);
  assert.equal(dayRoster(first,"2027-01-01"),first);
  assert.equal(next.earlier,undefined);
  const trial=makeTrial(first,row,"request");
  assert.equal(clickDate(first,row,trial,"2026-12-31"),trial);
});
