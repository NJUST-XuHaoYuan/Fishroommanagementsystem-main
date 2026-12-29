import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addDays } from "./schedule-calendar.mjs";
import { scheduleTransaction, settleScheduleWeek } from "./staff-schedule.mjs";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";

const skip = !process.env.FISHROOM_TEST_REAL_POSTGRES;
const api = "/api/schedule";
const at = time => Date.parse("2027-03-"+time+"+08:00");
const siteId="nanjing";
async function setup(t) {
  const { pool,login,request }=await startRosterFixture(t,undefined,at("01T08:00"));
  const [admin,me,peer]=await Promise.all([0,1,2].map(login));
  const ok=(reply,status)=>{
    assert.equal(reply.status,status,reply.body.error);
    return reply.body;
  };
  const get=async (who=me,params="")=>ok(await request(api+params,who),200);
  const send=async (who,body,status=200)=>ok(await request(api,who,{requestId:randomUUID(),...body}),status);
  return {admin,me,peer,pool,get,send};
}
const target=rows=>rows.find(row=>row.id==="p1");
const personal=board=>board.balances.find(row=>row.personId==="p1" && row.month==="2027-03");

test("staffing and assignments are scoped, versioned, and atomically saved with a plan", {skip}, async t=>{
  const {admin,me,peer,get,send}=await setup(t);
  const initial=await get();
  const week=initial.nextWeek;
  const defaults={action:"standards",week:initial.currentWeek,siteId,early:5,late:null,
    expected:initial.standards.nanjing.version};
  await send(me,defaults,403);
  await send(admin,defaults);
  await send(admin,defaults,409);
  const next=async()=>get(me,"?week="+week+"&weeks=1");
  const updated=await next();
  assert.equal(updated.coverage[week].needs.length,7);
  assert.ok(updated.coverage[week].needs.every(row=>row.siteId===siteId && row.early===5 && row.late===null));
  const expected=updated.coverage[week].needs[0].version;
  const plan={action:"savePlan",requestId:randomUUID(),week,siteId,kind:"arrival",shift:"early",date:week,
    note:"到货清点",assigneeIds:["p1"],demand:{early:6,late:0,expected},planId:"",expected:""};
  await send(me,plan,403);
  await send(admin,{...plan,assigneeIds:["p7"]},409);
  await send(admin,{...plan,demand:{...plan.demand,personId:"p1"}},400);
  await send(admin,plan);
  assert.equal((await send(admin,plan)).replayed,true);
  await send(admin,{...plan,requestId:randomUUID(),note:"并行写入"},409);
  const current=await next();
  assert.equal(current.plans.length,1);
  assert.equal(current.plans[0].id,plan.requestId);
  assert.deepEqual(current.plans[0].assignees,[{id:"p1",name:"小林"}]);
  assert.ok(current.coverage[week].needs[0].custom);
  assert.equal(current.coverage[week].needs[0].early,6);
  assert.equal(current.coverage[week].needs[1].early,5);
  const choose={action:"choose",siteId,week,shift:"early",restDates:[week],expected:target(current.rows).version};
  await send(me,choose,409);
  const signal={action:"signal",week,wishDates:[week],flexDates:[],expected:choose.expected};
  await send(me,{...signal,personId:"p2"},400);
  await send(me,{...signal,restDates:[week]},400);
  await send(me,signal);
  const visible=await get(peer);
  assert.deepEqual(target(visible.nextRows).wishDates,[week]);
  assert.deepEqual(target(visible.nextRows).restDates,[]);
  assert.equal(personal(visible),undefined);
  assert.deepEqual(personal(await get()),personal(current));
  assert.ok(!JSON.stringify(visible).includes("PRIVATE_"));
  const other=await get(me,"?week=2027-05-03&weeks=1");
  assert.equal(other.coverage[week].plans[0].note,plan.note);
  const selected=addDays(week,1);
  await send(me,{...choose,expected:target(visible.nextRows).version,restDates:[selected],flexDates:[selected]});
  const booked=await get();
  assert.equal(personal(booked).available,personal(initial).available-1);
  assert.deepEqual(target(booked.nextRows).flexDates,[selected]);
  assert.deepEqual(target(booked.nextRows).wishDates,[week]);
});

test("two-date move keeps both original days until approval, which rechecks live duty needs", {skip}, async t=>{
  const {admin,me,peer,get,send}=await setup(t);
  const full=await get();
  const week=full.currentWeek;
  const date=full.dates.find(d=>!target(full.rows).restDates.includes(d));
  // This legacy seven-person week starts with both slots taken on all days.
  const cover=full.rows.find(r=>r.siteId===siteId && r.restDates.includes(date));
  await send(admin,{action:"assign",week,personId:cover.id,expected:cover.version,
    siteId,shift:cover.shift,days:{},allowChanges:true,restDates:cover.restDates.filter(d=>d!==date)});
  const initial=await get();
  const member=target(initial.rows);
  const original=member.restDates[0];
  const working=initial.rows.filter(r=>r.siteId===siteId&&!r.restDates.includes(date)).length;
  const selected=[date,...member.restDates.slice(1)].sort();
  const shift={action:"requestRest",week,expected:member.version,requestId:randomUUID(),restDates:selected,reason:"临时换一天"};
  await send(me,shift);
  await send(me,{action:"signal",week,expected:member.version,wishDates:[date],flexDates:[original]},409);
  const pending=await get(peer);
  assert.equal(pending.applications.length,0);
  assert.deepEqual(target(pending.rows).restDates,member.restDates);
  const needs={action:"needs",siteId,week,date,custom:true,early:working,late:null,expected:""};
  await send(peer,needs,403);
  await send(admin,needs);
  const decision={action:"reviewRest",week,applicationId:shift.requestId,approve:true};
  await send(admin,decision,409);
  const blocked=await get();
  assert.deepEqual(target(blocked.rows).restDates,member.restDates);
  assert.equal(blocked.applications[0].status,"pending");
  assert.deepEqual(personal(blocked),personal(initial));
  const expected=blocked.coverage[week].needs.find(r=>r.date===date).version;
  await send(admin,{...needs,expected,custom:false,early:null});
  await send(admin,decision);
  const moved=await get();
  assert.equal(moved.applications[0].status,"approved");
  assert.deepEqual(target(moved.rows).restDates,selected);
  assert.deepEqual(personal(moved),personal(initial));
});

test("Saturday settlement protects assigned work and wishes, and withdrawing a signal never allocates new days", {skip},async t=>{
  const {admin,me,get,send,pool}=await setup(t);
  const initial=await get();
  const week=initial.nextWeek;
  await send(me,{action:"signal",week,wishDates:[week],flexDates:[],expected:target(initial.nextRows).version});
  await send(admin,{action:"needs",week,date:week,siteId,early:7,late:0,expected:"",custom:true});
  const options={pool,stateId:"main",now:()=>at("06T12:00")};
  const atCutoff=body=>scheduleTransaction({...options,req:{},refreshAuth:(_,s)=>s.personnel[1],requestedWeek:week,body});
  await Promise.all([settleScheduleWeek(options),settleScheduleWeek(options)]);
  const after=await atCutoff();
  assert.ok(after.nextClosed);
  assert.ok(after.rows.filter(p=>p.siteId===siteId).every(r=>!r.restDates.includes(week)));
  assert.deepEqual(target(after.rows).restDates,[]);
  assert.ok(after.rows.some(r=>r.siteId===siteId && r.restSource==="auto"));
  await atCutoff({action:"signal",week,requestId:randomUUID(),expected:target(after.rows).version,wishDates:[],flexDates:[]});
  await settleScheduleWeek(options);
  const refreshed=await atCutoff();
  assert.deepEqual(target(refreshed.rows).restDates,[]);
  assert.deepEqual(personal(refreshed),personal(after));
  const monday=await scheduleTransaction({...options,now:()=>at("08T09:00"),req:{},refreshAuth:(_,s)=>s.personnel[1]});
  assert.deepEqual(target(monday.rows).restDates,[]);
});
