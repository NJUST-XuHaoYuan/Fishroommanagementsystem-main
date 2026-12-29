import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { scheduleTransaction, settleScheduleWeek } from "./staff-schedule.mjs";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { addDays } from "./schedule-calendar.mjs";

const at = date => Date.parse(date + "+08:00");
const skip = !process.env.FISHROOM_TEST_REAL_POSTGRES;
const api = "/api/schedule";
const expect = (result, code=200) => {
  assert.equal(result.status,code,JSON.stringify(result.body.error));
  return result.body;
};

test("multi-day choices, noon closure, concurrent approvals, transactional inbox and balances", {skip}, async t => {
  const { pool, login, request } = await startRosterFixture(t, fixture=>{
    fixture.notifications=[];
    fixture.personnel[3].accessRole="admin";
  },at("2027-03-01T08:00"));
  const [admin,staff,finance,otherAdmin] = await Promise.all([0,1,2,3].map(login));
  const get = async token=>expect(await request(api,token));
  const post = async (token,cmd,code=200)=>expect(await request(api,token,{requestId:randomUUID(),...cmd}),code);
  const one=await get(staff);
  const week=one.nextWeek;
  const member=board=>board.nextRows.find(r=>r.id==="p1");
  const personal=board=>board.balances.find(b=>b.month==="2027-03" && b.personId==="p1");
  assert.ok(one.balances.every(b=>b.personId==="p1"));
  const choose=(board,restDates)=>({action:"choose",week,siteId:"nanjing",shift:"early",restDates,expected:member(board).version});
  await post(staff,choose(one,[week,addDays(week,1)]));
  const two=await get(staff);
  assert.equal(personal(two).remaining,1);
  await post(staff,choose(two,[week,addDays(week,1),addDays(week,2),addDays(week,3)]),409);
  await post(staff,choose(two,[addDays(week,1),addDays(week,2)]));
  const adjust={action:"adjustRest",week:one.week,personId:"p1",month:"2027-03",delta:2,reason:"补休",expected:personal(two).version};
  await post(finance,adjust,403);
  await post(admin,{...adjust,delta:-2},409);
  await post(admin,adjust);
  await post(admin,adjust,409);
  assert.equal(personal(await get(staff)).remaining,3);
  await post(admin,{...adjust,delta:-1,expected:personal(await get(staff)).version});
  const before=await get(staff);
  assert.equal(personal(before).remaining,2);
  const old=before.rows.find(r=>r.id==="p1");
  const day=old.restDates[0];
  const submit={week:one.week,action:"requestRest",expected:old.version,restDates:[],reason:"私有申请说明",requestId:randomUUID()};
  await post(staff,{...submit,personId:"p2"},400);
  await post(staff,submit);
  assert.equal((await post(staff,submit)).replayed,true);
  await post(staff,{...submit,requestId:randomUUID()},409);
  assert.equal(personal(await get(staff)).remaining,2);
  assert.deepEqual((await get(finance)).applications,[]);
  const notices=async token=>expect(await request("/api/notifications",token)).notifications.filter(n=>n.type==="schedule_rest_approval");
  assert.equal((await notices(admin)).length,1);
  assert.equal((await notices(otherAdmin)).length,1);
  assert.equal((await notices(finance)).length,0);
  const approve={action:"reviewRest",week:one.week,applicationId:submit.requestId,approve:true};
  await post(staff,approve,403);
  await pool.query("ALTER TABLE app_schedule_events ADD CONSTRAINT deny_review CHECK(action <> 'reviewRest') NOT VALID");
  await post(admin,approve,500);
  assert.equal((await get(admin)).applications[0].status,"pending");
  assert.equal((await notices(admin))[0].status,"pending");
  assert.equal(personal(await get(staff)).remaining,2);
  await pool.query("ALTER TABLE app_schedule_events DROP CONSTRAINT deny_review");
  const race=await Promise.all([admin,otherAdmin].map(token=>request(api,token,{...approve,requestId:randomUUID()})));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const after=await get(staff);
  assert.equal(personal(after).remaining,3);
  assert.deepEqual(after.rows.find(r=>r.id==="p1").restDates,[]);
  assert.equal(after.applications[0].status,"approved");
  assert.equal((await notices(staff)).length,1);
  const second={...submit,requestId:randomUUID(),restDates:[day],expected:after.rows.find(r=>r.id==="p1").version};
  await post(staff,second);
  await post(admin,{...approve,approve:false,applicationId:second.requestId});
  assert.equal(personal(await get(staff)).remaining,3);
  const third={...second,requestId:randomUUID()};
  await post(staff,third);
  await post(otherAdmin,{...approve,applicationId:third.requestId});
  assert.equal(personal(await get(staff)).remaining,2);

  const clock=()=>at("2027-03-06T12:00");
  const run=()=>settleScheduleWeek({pool,stateId:"main",now:clock});
  const asStaff=body=>scheduleTransaction({pool,stateId:"main",now:clock,req:{},refreshAuth:(_,state)=>state.personnel[1],
    requestedWeek:body?.week,body});
  await Promise.all([run(),run()]);
  const closed=await asStaff();
  assert.equal(closed.nextClosed,true);
  assert.deepEqual(member(closed).restDates,[addDays(week,1),addDays(week,2)]);
  assert.ok(closed.nextRows.filter(row=>row.siteId).every(row=>row.restDates.length>=1));
  await assert.rejects(asStaff({...choose(closed,[]),requestId:randomUUID()}), /截止/);
  await asStaff({...submit,requestId:randomUUID(),week,expected:member(closed).version,restDates:[addDays(week,1)]});
  assert.deepEqual(member(await asStaff()).restDates,member(closed).restDates);
  await run();
  assert.deepEqual((await asStaff()).nextRows,closed.nextRows);
});

test("January cold start never creates leave last month, concurrent grants are unique and Saturday only fills unselected staff", {skip}, async t => {
  const {pool,request,login}=await startRosterFixture(t,undefined,at("2027-01-01T08:00"));
  const token=await login(1);
  const get=async()=>expect(await request(api,token));
  const [jan]=await Promise.all([get(),get(),get()]);
  assert.equal(jan.week,"2026-12-28");
  assert.equal(jan.balances[0].month,"2027-01");
  assert.equal(jan.balances[0].holidays,1);
  assert.ok(jan.rows.every(r=>r.restDates.every(d=>d>="2027-01-01")));
  const readAt=async stamp=>scheduleTransaction({pool,stateId:"main",now:()=>at(stamp),req:{},refreshAuth:(_,state)=>state.personnel[1]});
  const before=await readAt("2027-01-02T11:59:59");
  assert.ok(before.nextRows.every(r=>r.restDates.length===0));
  const after=await readAt("2027-01-02T12:00:00");
  assert.ok(after.nextRows.filter(r=>r.siteId).every(r=>r.restDates.length>=1));
  const janRemaining=after.balances[0].remaining;
  await Promise.all([1,2].map(()=>settleScheduleWeek({pool,stateId:"main",now:()=>at("2027-02-01T00:00:00")})));
  const feb=await readAt("2027-02-01T00:01:00");
  assert.equal(feb.balances[0].carry,janRemaining);
  assert.equal(feb.balances[0].holidays,4);
  const saved=await pool.query("SELECT period,data FROM app_schedule_data WHERE period LIKE 'rest-month:%'");
  assert.equal(saved.rowCount,2);
  for (const {data} of saved.rows) assert.equal(data.grants.filter(g=>g.personId==="p1").length,1);
});

test("temporarily disabling a login does not refund previously taken days", {skip}, async t=>{
  const {pool,login,request} = await startRosterFixture(t,undefined,at("2027-03-01T08:00"));
  const admin=await login(0);
  const first=expect(await request(api,admin));
  const row=first.rows.find(r=>r.id==="p1");
  const input={action:"assign",week:first.week,requestId:randomUUID(),personId:row.id,expected:row.version,
    days:{},allowChanges:false,siteId:"nanjing",shift:"early",restDates:[first.week]};
  expect(await request(api,admin,input));
  const get=()=>scheduleTransaction({pool,stateId:"main",now:()=>at("2027-03-04T08:00"),
    req:{},refreshAuth:(_,state)=>state.personnel[0]});
  const toggle=enabled=>pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,1,accountEnabled}',$1::jsonb)",[String(enabled)]);
  await toggle(false);
  assert.equal((await get()).rows.some(r=>r.id==="p1"),false);
  await toggle(true);
  const back=await get();
  assert.deepEqual(back.rows.find(r=>r.id==="p1").restDates,[first.week]);
  assert.equal(back.balances.find(b=>b.personId==="p1").used,1);
});
