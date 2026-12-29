import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { createScheduleHandler, scheduleTransaction, settleScheduleWeek } from "./staff-schedule.mjs";
import { addDays } from "./schedule-calendar.mjs";

const openWindow = Date.parse("2027-03-01T08:00:00+08:00");

test("PostgreSQL schedule: private aggregates, staff choices, simultaneous last slot, administrator changes, replay, rollback and rollover", {
  skip: !process.env.FISHROOM_TEST_REAL_POSTGRES,
}, async t => {
  const { pool, request, login } = await startRosterFixture(t, undefined, openWindow);
  const path = "/api/schedule";
  const anon = await request(path);
  assert.equal(anon.status, 401);
  assert.match(anon.cache, /no-store/);
  const [admin, one, two, three, other, pending] = await Promise.all([0,1,2,3,7,13].map(login));
  const read = async (token, date) => {
    const result = await request(path + (date ? "?week=" + date : ""), token);
    assert.equal(result.status, 200, JSON.stringify(result.body.error));
    assert.match(result.cache, /no-store/);
    assert.doesNotMatch(JSON.stringify(result.body), /password|username|PRIVATE_|DO_NOT_EXPOSE|price|phone|visibleSiteIds|accessRole|stockItemId/i);
    return result.body;
  };
  const today = await read(one);
  const week = today.nextWeek;
  const get = token => read(token, week);
  const submit = (token, body) => request(path, token, { week, requestId: randomUUID(), ...body });
  const status = (result, expected = 200) => assert.equal(result.status, expected, JSON.stringify(result.body));
  const orig = await get(one);
  const initial = await pool.query("SELECT revision FROM app_state WHERE id='main'");
  const row = (board, num) => board.rows.find(r => r.id === "p" + num);
  const rest = (num, board = orig) => ({ action: "choose", shift: "late", siteId: "nanjing", restDate: week, expected: row(board, num).version });
  assert.equal(today.rows.filter(r => r.restSource === "auto").length, 13);
  assert.equal(row(orig, 13).siteId, "");
  assert.equal(orig.rows.filter(r => r.restDate).length, 0);
  assert.equal(orig.profiles, undefined);
  assert.equal(orig.capacity.nanjing.limit, 2);
  assert.deepEqual(orig.forecast.map(r => [r.siteId,r.fish,r.orders]).sort(), [["jiangyin",1,1], ["nanjing",1,1]]);
  status(await submit(one, { ...rest(1), week: today.week }), 403);
  status(await submit(one, { ...rest(1), week: addDays(week, 7) }), 403);
  status(await submit(one, { ...rest(1), personId: "p2" }), 400);
  status(await submit(one, { ...rest(1), siteId: "beijing" }), 400);
  status(await submit(one, { ...rest(1), restDate: today.week }), 400);
  status(await submit(one, { ...rest(1), action: "assign" }), 403);
  status(await submit(two, { action: "defaults", changes: [] }), 403);
  const choice = { ...rest(1), requestId: randomUUID() };
  status(await submit(one, choice));
  assert.equal((await submit(one, choice)).body.replayed, true);
  status(await submit(one, { ...choice, shift: "early" }), 409);
  status(await submit(two, choice), 409);
  const race = await Promise.all([submit(two,rest(2)), submit(three,rest(3))]);
  assert.deepEqual(race.map(r => r.status).sort(), [200,409]);
  assert.match(race.find(r => r.status === 409).body.error,/名额已满/);
  assert.equal((await get(admin)).rows.filter(r => r.restDate === week).length, 2);
  status(await submit(other, { ...rest(7), siteId: "jiangyin" }));
  // An eighth person joining is allowed to claim the new third slot.
  status(await submit(pending, rest(13)));
  const joined = await get(two);
  assert.equal(joined.capacity.nanjing.limit, 3);
  assert.equal(joined.rows.filter(r => r.restDate === week && r.siteId === "nanjing").length, 3);
  status(await submit(one, { ...rest(1,joined), restDate: addDays(week,2) }));
  status(await submit(one, { ...rest(1,joined), restDate: addDays(week,3) }),409);
  const beforeAdmin = await get(admin);
  const assign = { action: "assign", personId: "p1", expected: row(beforeAdmin,1).version,
    restDate: addDays(week,4), shift: "late", days: { [week]:"early" }, siteId: "jiangyin", allowChanges: false };
  status(await submit(admin,assign));
  const assigned = await get(one);
  assert.equal(row(assigned,1).days[week],"early");
  assert.equal(row(assigned,1).restDate,assign.restDate);
  status(await submit(one, rest(1,assigned)),403);
  status(await submit(admin,assign),409);
  const defaults = { action:"defaults", expected:beforeAdmin.defaultsVersion, changes:[{ id:"p4", siteId:"jiangyin",shift:"late" }] };
  // This week has two rest days per person. Free a slot at the destination
  // before moving a member with overlapping bookings to the other site.
  const moving=row(today,4).restDates;
  const current=await read(admin);
  const conflicts=moving.filter(day=>current.rows.filter(r=>r.siteId==="jiangyin" && r.restDates.includes(day)).length>=2);
  if (conflicts.length) status(await submit(admin,defaults),409);
  for (const date of conflicts) {
    const board=await read(admin);
    const swap=board.rows.find(r=>r.siteId==="jiangyin" && r.restDates.includes(date));
    status(await submit(admin,{action:"assign",week:today.week,personId:swap.id,expected:swap.version,
      siteId:swap.siteId,shift:swap.shift,days:{},allowChanges:true,restDates:swap.restDates.filter(d=>d!==date)}));
  }
  status(await submit(admin,defaults));
  status(await submit(admin,defaults),409);
  assert.equal(row(await get(one),4).siteId,"jiangyin");
  assert.equal(row(await read(other),4).shift,"late");
  const note = { action:"savePlan", kind:"arrival", siteId:"nanjing", date: week,
    note:"到货安排", expected:"", planId:"", requestId:randomUUID() };
  status(await submit(one,note),403);
  status(await submit(admin,{...note,kind:"other"}),400);
  status(await submit(admin,{...note,orders:7}),400);
  status(await submit(admin,{...note,week:addDays(today.week,-7),date:addDays(today.week,-7)}),400);
  const repeated = await Promise.all([submit(admin,note),submit(admin,note)]);
  assert.deepEqual(repeated.map(result=>result.body.replayed).sort(),[false,true]);
  const plans=(await get(one)).plans;
  assert.equal(plans.length,1);
  const update = { ...note, expected:plans[0].version, planId:plans[0].id, requestId:randomUUID(), kind:"shipping", note:"包装准备" };
  status(await submit(admin,update));
  status(await submit(admin,{...update,requestId:randomUUID()}),409);
  const changed = (await get(two)).plans[0];
  assert.equal(changed.note,"包装准备");
  status(await submit(admin,{action:"removePlan",siteId:"nanjing",date:week,planId:changed.id,expected:changed.version}));
  assert.equal((await get(other)).plans.length, 0);
  // Failure in the last insert rolls back the plan itself.
  await pool.query("ALTER TABLE app_schedule_events ADD CONSTRAINT qa_fail CHECK(action <> 'savePlan') NOT VALID");
  const retry = { ...note,requestId:randomUUID() };
  status(await submit(admin,retry),500);
  assert.equal((await get(one)).plans.length, 0);
  await pool.query("ALTER TABLE app_schedule_events DROP CONSTRAINT qa_fail");
  status(await submit(admin,retry));
  assert.equal((await get(one)).plans.length, 1);
  assert.deepEqual((await pool.query("SELECT revision FROM app_state WHERE id='main'")).rows,initial.rows);

  // The timer settles both sites without an employee opening the board.
  // A second process during a deployment must not rewrite the frozen week.
  const roll = () => settleScheduleWeek({ pool, stateId:"main", now:() => Date.parse(week + "T00:00:00+08:00") });
  await Promise.all([roll(),roll()]);
  const snapshot = async () => (await pool.query("SELECT data,updated_at FROM app_schedule_data WHERE state_id='main' AND period=$1",[week])).rows[0];
  const frozen = await snapshot();
  assert.equal(frozen.data.settled,true);
  assert.ok(frozen.data.rows.every(row=>row.restDate));
  await roll();
  assert.deepEqual(await snapshot(),frozen);
  const rolled = await scheduleTransaction({ pool, stateId: "main", req:{}, requestedWeek:week,
    refreshAuth: (_,state) => state.personnel[1], now: () => Date.parse(week + "T00:00:00+08:00") });
  assert.equal(rolled.rows.every(r => Boolean(r.restDate)),true);
  assert.equal(row(rolled,1).restDate,assign.restDate);
  assert.equal(row(rolled,7).restDate,week);
  assert.equal(rolled.nextRows.every(r => !r.restDate),true);
  // Revoke a role while a write is waiting on the personnel row.
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    await connection.query(`UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accessRole}','"staff"') WHERE id='main'`);
    const blocked = submit(admin,{...note,requestId:randomUUID()});
    await new Promise(resolve => setTimeout(resolve,120));
    await connection.query("COMMIT");
    const result = await blocked;
    assert.ok([401,403].includes(result.status),JSON.stringify(result));
  } finally { connection.release(); }
});

test("PostgreSQL continuous board returns the same weekly snapshots, permissions, plans and shipment counts with one projection", {
  skip: !process.env.FISHROOM_TEST_REAL_POSTGRES,
}, async t => {
  const { pool, request, login } = await startRosterFixture(t, fixture => {
    const source = fixture.orders[0];
    // Cover the Sunday before the regular order and the first day outside the five-week window.
    for (const offset of [-1, 7, 13, 14]) {
      fixture.orders.push({ ...source, id:"o"+offset, plannedShipDate:addDays(source.plannedShipDate,offset),
        items:[{ stockItemId:"extra"+offset, saleSiteId:"jiangyin" }] });
    }
  }, openWindow);
  const path = "/api/schedule";
  const [staff,admin] = await Promise.all([login(1),login(0)]);
  assert.equal((await request(path+"?weeks=5","")).status,401);
  for (const query of ["weeks=0","weeks=6","weeks=3&before=3","weeks=1&weeks=4","weeks=2&week=2027-01-05"]) {
    assert.equal((await request(path+"?"+query,staff)).status,400);
  }
  const get = async (query, token=staff) => {
    const response = await request(path+query,token);
    assert.equal(response.status,200);
    assert.match(response.cache,/no-store/);
    assert.doesNotMatch(JSON.stringify(response.body),/password|username|PRIVATE_|DO_NOT_EXPOSE|price|phone|visibleSiteIds|accessRole|stockItemId/i);
    return response.body;
  };
  const today = await get("");
  assert.equal("weeks" in today,false);
  const next = today.nextWeek;
  const history = addDays(next,-14);
  const saved = { settled:true, plans:[], rows:[{ ...today.rows[0], name:"历史员工", siteId:"jiangyin", restDate:history, restDates:[history] }] };
  delete saved.rows[0].version;
  await pool.query("INSERT INTO app_schedule_data(state_id,period,data) VALUES('main',$1,$2::jsonb)",[history,JSON.stringify(saved)]);
  const latest = addDays(next,7);
  const plan = { action:"savePlan", requestId:randomUUID(), week:latest, date:addDays(latest,6),
    planId:"", expected:"", kind:"arrival", note:"周日接货", siteId:"nanjing" };
  assert.equal((await request(path,admin,plan)).status,200);
  const chosen = { action:"choose", requestId:randomUUID(), week:next, siteId:"jiangyin", shift:"late",
    restDate:next, expected:today.nextRows.find(row=>row.id==="p1").version };
  assert.equal((await request(path,staff,chosen)).status,200);

  const full = await get("?weeks=5&before=2");
  assert.equal(full.week,addDays(next,-21));
  assert.equal(full.currentWeek,today.week);
  assert.equal(full.admin,false);
  assert.equal(full.profiles,undefined);
  assert.equal(full.weeks.length,5);
  assert.deepEqual(full.weeks[0].rows,[]);
  assert.equal(full.weeks[1].rows[0].name,"历史员工");
  assert.equal(full.weeks[2].forecast[0].date,addDays(next,-1));
  assert.deepEqual(full.weeks[3].rows,full.nextRows);
  assert.equal(full.weeks[3].rows.find(row=>row.id==="p1").restDate,next);
  assert.deepEqual(full.weeks[3].capacity,full.nextCapacity);
  assert.equal(full.weeks[3].capacity.jiangyin.limit,2);
  assert.equal(full.weeks[3].forecast.length,2);
  assert.deepEqual(full.weeks[4].forecast.map(row=>row.date).sort(),[latest,addDays(latest,6)]);
  assert.equal(full.weeks[4].plans[0].note,plan.note);
  assert.equal(full.weeks[4].rows.filter(row=>row.restDate).length,0);
  const fields = ({week,dates,plans,rows,capacity,forecast}) => ({week,dates,plans,rows,capacity,forecast});
  assert.deepEqual(fields(full),full.weeks[0]);
  for (const week of full.weeks) assert.deepEqual(week,fields(await get("?week="+week.week)));
  const forward = await get("?week="+next+"&weeks=2", admin);
  assert.equal(forward.admin,true);
  assert.ok(forward.profiles.length>0);
  assert.equal(forward.nextRows,undefined);
  assert.deepEqual(forward.weeks,full.weeks.slice(-2));
  const single = await get("?weeks=1");
  assert.deepEqual(single.weeks,[fields(single)]);
  // Version tokens from a later week are valid for that week's existing single-row write API.
  const lastPlan = full.weeks[4].plans[0];
  assert.equal((await request(path,admin,{...plan,requestId:randomUUID(),expected:lastPlan.version,planId:lastPlan.id,note:"修改计划"})).status,200);
  assert.equal((await get("?week="+latest)).plans[0].note,"修改计划");

  // Exercise the actual handler and count database round trips without depending on pg_stat_statements.
  let transactions = 0, forecasts = 0;
  const instrumented = {
    connect: () => { transactions++; return pool.connect(); },
    query: (sql,params) => {
      forecasts++;
      assert.deepEqual(params,["main",full.week,addDays(latest,6)]);
      return pool.query(sql,params);
    },
  };
  let captured;
  const handle = createScheduleHandler({pool:instrumented,stateId:"main",refreshAuth:(_,state)=>state.personnel[1],now:()=>openWindow,
    sendJson:(_req,_res,status,data) => {captured={status,data};}});
  await handle({method:"GET"},{},new URL("http://127.0.0.1/api/schedule?weeks=5&before=2"));
  assert.equal(captured.status,200);
  assert.equal(captured.data.weeks.length,5);
  assert.equal(transactions,1);
  assert.equal(forecasts,1);
});
