// Operator-only cutover. Never exposed through a browser route. Resolve names
// once, pin the resulting personnel IDs and retain the existing event log.
import { addDays, chinaToday, isScheduleDay, scheduleSites, startOfWeek, workShifts } from "./schedule-calendar.mjs";
import { digest, restDatesOf, scheduleProfiles, withRestDates } from "./schedule-rules.mjs";
import { ensureRotaMonths } from "./schedule-month.mjs";
import { monthlyDays, nextMonth } from "./schedule-allowance.mjs";
import { coverageDay } from "./schedule-coverage.mjs";
import { standardsKey, workForWeek } from "./schedule-staffing.mjs";
import { savePeriod } from "./staff-schedule.mjs";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { validateCloudTestEnvironment } from "./cloud-test-access.mjs";

function expect(condition,message) {
  if (!condition) throw new Error(message);
}

function resolvePeople(personnel,assignments,previewMissing) {
  expect(Array.isArray(assignments) && assignments.length,"empty roster");
  expect(Array.isArray(previewMissing) && (!previewMissing.length || validateCloudTestEnvironment()),"test slots outside cloud test");
  const previewSlots = [];
  const profiles = assignments.map(({name,siteId,shift,restWeekday},index)=>{
    expect(typeof name==="string" && name.trim() && scheduleSites.includes(siteId) && workShifts.includes(shift)
      && Number.isInteger(restWeekday) && restWeekday>0 && restWeekday<=7,"invalid default at position "+(index+1));
    const people = personnel.filter(p=>p.name?.trim()===name && isPersonnelAccountEnabled(p));
    if (!people.length && previewMissing.includes(name)) {
      const id = "preview-"+digest(name).slice(0,16);
      expect(!personnel.some(p=>p.id===id || p.name?.trim()===name),"test position conflicts with real personnel");
      previewSlots.push({id,name:name+"（模拟）"});
      people.push({id});
    }
    expect(people.length===1 && people[0].id,"person missing or ambiguous at position "+(index+1));
    return {id:String(people[0].id),siteId,shift,restWeekday};
  });
  expect(new Set(profiles.map(p=>p.id)).size===profiles.length,"duplicate member");
  expect(previewSlots.length===previewMissing.length,"test roster changed");
  return {profiles,...(previewSlots.length && {previewSlots})};
}

function archiveBefore(row,start) {
  const before = dates=>dates?.filter(day=>day<start);
  const days = Object.fromEntries(Object.entries(row.days??{}).filter(([day])=>day<start));
  return withRestDates({...row,days,wishDates:before(row.wishDates),flexDates:before(row.flexDates)},before(restDatesOf(row)));
}

function verifyMonth(records,profiles,month) {
  const tally = new Map(profiles.map(p=>[p.id,0]));
  const daily = [];
  for (let date=month+"-01";date<nextMonth(month)+"-01";date=addDays(date,1)) {
    const week=startOfWeek(date), doc=records.get(week);
    const work=workForWeek(records.get(standardsKey),doc,week);
    const counts=[];
    for (const site of scheduleSites) {
      const day=coverageDay(doc.rows,work,site,date);
      expect(day.early.length && day.late.length && !day.short.early && !day.short.late && !day.missing.length,
        "coverage conflict on "+date);
      counts.push(day.rest);
    }
    daily.push(counts);
    for (const row of doc.rows) {
      const rest=restDatesOf(row).includes(date);
      expect(rest || (new Date(date).getUTCDay()||7)!==row.restWeekday,"default weekday conflict on "+date);
      if (rest) tally.set(row.id,tally.get(row.id)+1);
    }
  }
  expect([...tally.values()].every(total=>total===monthlyDays),"unable to allocate full month");
  return daily;
}

export async function installMonthlyRoster({pool,stateId,assignments,start,previewMissing=[],expected,now=Date.now}) {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM app_state WHERE id=$1 FOR SHARE",[stateId]);
    const {rows:[{personnel}]}=await client.query("SELECT data->'personnel' AS personnel FROM app_state WHERE id=$1",[stateId]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('fishroom_staff_schedule'),hashtext($1))",[stateId]);
    const today=chinaToday(now()), month=start.slice(0,7);
    const saved=await client.query("SELECT period,data FROM app_schedule_data WHERE state_id=$1 ORDER BY period",[stateId]);
    const records=new Map(saved.rows.map(row=>[row.period,row.data]));
    const {profiles,previewSlots}=resolvePeople(personnel,assignments,previewMissing);
    const fingerprint=digest({start,profiles,previewSlots});
    const previous=records.get("defaults")?.cycle;
    if (previous) {
      expect(previous.installation===fingerprint,"another roster has been installed");
      await client.query("COMMIT");
      return {status:"already installed",through:previous.through};
    }
    expect(isScheduleDay(start) && start.endsWith("-01") && start>=today && month<=nextMonth(today.slice(0,7)),
      "start must be an upcoming month boundary");
    const snapshot=digest([fingerprint,saved.rows,today]);
    if (expected!==undefined) expect(snapshot===expected,"source changed, repeat dry run");
    const writes=new Map();
    const put=(key,value)=>{records.set(key,value);writes.set(key,value);};
    const firstWeek=startOfWeek(start);
    for (const [key,doc] of records) {
      expect(!key.startsWith("rest-month:") || key.slice(-7)<month,"target month already credited");
      expect(!key.startsWith("rest-request:") || doc.status!=="pending","pending leave request");
      if (!isScheduleDay(key) || key<firstWeek) continue;
      expect(!doc.plans?.some(p=>p.date>=start && p.assignees?.length),"future duties require manual review");
      const copy={...doc,rows:[],settled:false};
      delete copy.retiredRows;
      if (key<start) copy.earlier={until:start,rows:doc.rows.map(row=>archiveBefore(row,start))};
      put(key,copy);
    }
    const cycle={start,installation:fingerprint,...(previewSlots && {previewSlots})};
    put("defaults",{...records.get("defaults"),profiles,cycle});
    put(standardsKey,{...records.get(standardsKey),minimumFrom:start});
    const members=scheduleProfiles(personnel,profiles,cycle);
    expect(members.length===profiles.length,"roster size mismatch");
    await ensureRotaMonths(members,records,today,put);
    const daily=verifyMonth(records,members,month);
    const through=records.get("defaults").cycle.through;
    const result={snapshot,through,daily,members:members.length,simulated:previewSlots?.length??0,periods:[...writes.keys()]};
    if (expected===undefined) {
      await client.query("ROLLBACK");
      return {...result,status:"dry run"};
    }
    for (const [key,value] of writes) await savePeriod(client,stateId,key,value);
    await client.query(`INSERT INTO app_schedule_events
      (state_id,request_id,actor_id,action,week_start,fingerprint,change)
      VALUES ($1,$2,'system:roster-setup','startMonthlyRota',$3,$4,$5::jsonb)`,
      [stateId,"roster-start-"+start,firstWeek,fingerprint,JSON.stringify({start,profiles,snapshot})]);
    await client.query("COMMIT");
    return {...result,status:"installed"};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
}
