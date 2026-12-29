import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { installMonthlyRoster } from "./schedule-cycle-install.mjs";
import { scheduleTransaction, settleScheduleWeek } from "./staff-schedule.mjs";

const skip = !process.env.FISHROOM_TEST_REAL_POSTGRES;
const at = day=>Date.parse(day+"T00:00:00+08:00");

test("locked cutover archives December, isolates participants and carries only signed changes to the next month", {skip}, async t=>{
  const now=()=>at("2026-12-30");
  let assignments;
  const {pool,login,request}=await startRosterFixture(t,state=>{
    assignments=[1,3,2,5,4,6,1,4,2,5,7].map((restWeekday,i)=>({
      name:state.personnel[i+1].name,siteId:i<6?"nanjing":"jiangyin",
      shift:[2,3,6,7].includes(i)?"early":"late",restWeekday
    }));
  },now());
  const [admin,member,outsider]=await Promise.all([0,1,12].map(login));
  const board=async token=>{
    const response=await request("/api/schedule?weeks=5&before=1",token);
    assert.equal(response.status,200,response.body.error);
    return response.body;
  };
  const initial=await board(admin);
  assert.equal(initial.balances[0].month,"2026-12");
  const future={rows:initial.currentRows,plans:[{kind:"maintenance",date:"2027-01-11",id:"keep",note:"existing"}],settled:false};
  await pool.query("INSERT INTO app_schedule_data (state_id,period,data) VALUES ('main','2027-01-11',$1)",[future]);
  const options={pool,stateId:"main",assignments,start:"2027-01-01",now};
  await assert.rejects(installMonthlyRoster({...options,previewMissing:["x"]}),/outside cloud test/);
  await assert.rejects(installMonthlyRoster({...options,assignments:[...assignments,assignments[0]]}),/duplicate member/);
  const preview=await installMonthlyRoster(options);
  assert.equal(preview.status,"dry run");
  assert.equal(preview.members,11);
  assert.equal(preview.daily.length,31);
  await assert.rejects(installMonthlyRoster({...options,expected:"stale"}),/source changed/);
  assert.equal((await board(admin)).profiles.length,14);
  const apply=()=>installMonthlyRoster({...options,expected:preview.snapshot});
  const race=await Promise.all([apply(),apply()]);
  assert.deepEqual(race.map(r=>r.status).sort(),["already installed","installed"]);
  const loaded=await board(admin);
  const split=loaded.weeks.find(w=>w.week===initial.currentWeek);
  assert.equal(split.earlier.rows.length,14);
  assert.ok(split.earlier.rows.every(r=>r.restDates.every(d=>d<"2027-01-01")));
  assert.equal(split.rows.length,11);
  assert.equal(loaded.weeks.find(w=>w.week==="2027-01-11").plans[0].id,"keep");
  assert.equal(loaded.plannedThrough,"2027-01");
  assert.equal(loaded.balances.length,11);
  assert.ok(loaded.balances.every(b=>b.projected && b.base===6 && b.carry===0 && b.used===6 && b.remaining===0));
  const granted=async()=> (await pool.query("SELECT period FROM app_schedule_data WHERE period LIKE 'rest-month:%' ORDER BY period")).rows;
  assert.equal((await granted()).length,1);
  const other=await board(outsider);
  assert.deepEqual(other.balances,[]);
  assert.equal(other.currentRows.some(p=>p.id===other.me),false);
  const post=async(token,body,status=200)=>{
    const res=await request("/api/schedule",token,{...body,requestId:randomUUID()});
    assert.equal(res.status,status,res.body.error);
  };
  await post(outsider,{week:other.nextWeek,action:"choose"},403);
  const mine=await board(member);
  assert.equal(mine.balances.length,1);
  const week=mine.nextWeek;
  const personal=mine.nextRows.find(p=>p.id===mine.me);
  const common={week,days:{},allowChanges:true,action:"assign"};
  const assign=(row,restDates)=>({...common,personId:row.id,expected:row.version,siteId:row.siteId,shift:row.shift,restDates});
  const a=mine.nextRows.find(r=>r.id==="p3"), b=mine.nextRows.find(r=>r.id==="p4");
  await post(admin,assign(b,[...b.restDates,a.restDates[0]]),409);
  const before=split.rows.find(r=>r.id==="p1");
  await post(admin,{...assign(before,["2026-12-31",...before.restDates]),week:initial.currentWeek},403);
  const extra=mine.weeks.find(w=>w.week===week).dates.find(d=>!personal.restDates.includes(d)
    && mine.nextRows.filter(r=>r.siteId===personal.siteId && r.restDates.includes(d)).length<2);
  await post(member,{week,action:"choose",siteId:personal.siteId,shift:personal.shift,
    restDates:[...personal.restDates,extra],expected:personal.version});
  const second=mine.nextRows.find(r=>r.id==="p2");
  await post(admin,assign(second,second.restDates.slice(1)));
  assert.equal((await apply()).status,"already installed");
  const getAt=day=>scheduleTransaction({pool,stateId:"main",now:()=>at(day),req:{},refreshAuth:(_,s)=>s.personnel[0]});
  for (const date of ["2027-01-01","2027-02-01"]) {
    const roll=()=>settleScheduleWeek({pool,stateId:"main",now:()=>at(date)});
    await Promise.all([roll(),roll()]);
    const result=await getAt(date);
    const funds=id=>result.balances.find(b=>b.personId===id&&!b.projected);
    assert.deepEqual(["p1","p2"].map(id=>funds(id).remaining),[-1,1]);
    if (date==="2027-01-01") {
      assert.deepEqual(["p1","p2"].map(id=>funds(id).unspent),[6,6]);
      assert.deepEqual(["p1","p2"].map(id=>funds(id).used),[7,5]);
      assert.ok(result.balances.filter(b=>b.month==="2027-02").every(b=>b.used===6));
      assert.deepEqual((await getAt("2027-01-03")).nextRows.find(r=>r.id==="p2").restDates,second.restDates.slice(1));
    } else {
      assert.deepEqual(["p1","p2"].map(id=>funds(id).unspent),[5,7]);
      assert.ok(result.balances.every(b=>b.used===6));
      assert.equal(result.plannedThrough,"2027-03");
    }
  }
  assert.equal((await granted()).length,3);

  const febDay="2027-02-01";
  const feb=await getAt(febDay);
  const staff=feb.rows.find(r=>r.id==="p1");
  const addition=feb.dates.find(d=>!staff.restDates.includes(d) &&
    feb.rows.filter(r=>r.siteId===staff.siteId && r.restDates.includes(d)).length<2);
  const act=(index,body)=>scheduleTransaction({pool,stateId:"main",req:{},now:()=>at(febDay),
    refreshAuth:(_,state)=>state.personnel[index],body,requestedWeek:febDay});
  const requestId=randomUUID();
  await act(1,{action:"requestRest",week:febDay,requestId,expected:staff.version,restDates:[...staff.restDates,addition]});
  const pending=await getAt(febDay);
  const signed=result=>result.balances.find(b=>b.personId==="p1" && !b.projected).remaining;
  assert.equal(signed(pending),-1);
  await act(0,{action:"reviewRest",week:febDay,requestId:randomUUID(),applicationId:requestId,approve:true});
  const approved=await getAt(febDay);
  assert.equal(signed(approved),-2);
  assert.equal(approved.balances.find(b=>b.personId==="p1" && b.projected).used,6);
});
