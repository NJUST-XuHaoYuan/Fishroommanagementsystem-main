import { addDays, scheduleError, scheduleSites } from "./schedule-calendar.mjs";
import { digest } from "./schedule-rules.mjs";
import { coverageIssues } from "./schedule-coverage.mjs";

const fail = message => { throw scheduleError(400,message); };
const stale = () => { throw scheduleError(409,"人手需求已变化，请刷新后核对"); };
export const standardsKey = "staffing-defaults";

// Give recurring minimums an effective date. Editing a default must not
// rewrite old days or days with explicit exceptions.
function minimum(history,date,values) {
  if (!history.minimumFrom || date < history.minimumFrom) return values;
  return {...values,early:Math.max(1,values.early??0),late:Math.max(1,values.late??0)};
}
function standardAt(history, siteId, date) {
  const rows = history[siteId] ?? [];
  const last = rows.findLast(row=>row.date<=date);
  return minimum(history,date,{early:last?.early ?? null, late:last?.late ?? null});
}

export function standardsFor(history,today) {
  return Object.fromEntries(scheduleSites.map(siteId => {
    const value = standardAt(history,siteId,today);
    return [siteId,{...value,version:digest([today,siteId,value])}];
  }));
}

export function dayNeed(history,doc,siteId,date) {
  const override = doc.needs?.find(item=>item.siteId===siteId && item.date===date);
  const value = {siteId,date,custom:!!override,...minimum(history,date,override ?? standardAt(history,siteId,date))};
  return {...value,version:digest(value)};
}

export function workForWeek(history,doc,week) {
  const needs = [];
  for (const siteId of scheduleSites) {
    for (let i=0; i<7; i++) {
      const need=dayNeed(history,doc,siteId,addDays(week,i));
      if (need.custom || need.early!==null || need.late!==null) needs.push(need);
    }
  }
  return {needs,plans:doc.plans ?? []};
}

export function checkCoverage(before,after,work,calendar) {
  const first = coverageIssues(before,after,work,calendar.dates.filter(d=>d>=calendar.today))[0];
  if (first) throw scheduleError(409,(first.siteId==="nanjing"?"南京":"江阴")+" "+first.date+" "+first.message+"，请先协调或标记想休");
}

function validate(value, keys) {
  if (!value || typeof value!=="object" || Array.isArray(value) || Object.keys(value).some(k=>!keys.includes(k))) {
    fail("人手设置有误，请刷新后重试");
  }
  for (const count of [value.early,value.late]) {
    if (count!==null && (!Number.isSafeInteger(count) || count<0 || count>999)) fail("人手需求请填 0 至 999 的整数，留空表示未设置");
  }
}

export function changeStandards(history, calendar, body) {
  validate(body,["action","requestId","week","siteId","early","late","expected"]);
  const {siteId,early,late}=body;
  if (!scheduleSites.includes(siteId) || calendar.week!==calendar.currentWeek) fail("请核对默认人手的场地和日期");
  if (history.minimumFrom && (early===0 || late===0)) fail("早晚班各需至少一人");
  if (body.expected!==standardsFor(history,calendar.today)[siteId].version) stale();
  const rows=(history[siteId]??[]).filter(r=>r.date<calendar.today);
  return {...history,[siteId]:[...rows,{date:calendar.today,early,late}]};
}

export function changeNeeds(history, doc, calendar, body) {
  const {siteId,date,early,late,custom}=body;
  validate(body,["action","requestId","week","date","siteId","early","late","expected","custom"]);
  if (!scheduleSites.includes(siteId) || !calendar.dates.includes(date) || date<calendar.today || typeof custom!=="boolean") {
    fail("请核对场地与计划日期");
  }
  if (custom && history.minimumFrom && date>=history.minimumFrom && (early===0 || late===0)) fail("早晚班各需至少一人");
  const before=dayNeed(history,doc,siteId,date);
  const version=before.custom || before.early!==null || before.late!==null ? before.version : "";
  if (body.expected!==version) stale();
  const kept=(doc.needs??[]).filter(n=>n.siteId!==siteId || n.date!==date);
  return custom ? [...kept,{siteId,date,early,late}] : kept;
}
