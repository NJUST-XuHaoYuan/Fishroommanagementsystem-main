import { coverageDay, coverageIssues, onDuty } from "../../../server/schedule-coverage.mjs";
import { displayDay, firstEditable, restChanges, restDays, restPreview, shiftOn, siteMembers, siteNames, toggleRest,
  type Member, type Schedule, type SiteId, type Shift, type WeekWork, type DayNeed, type Plan } from "./staffSchedule.ts";

export type DayStaffing = {
  early:Member[]; late:Member[]; need?:DayNeed; short: Record<Shift,number>; rest:number;
  missing:{id:string;name:string;planId:string;kind:Plan["kind"]}[]; plans:Plan[];
};
export type Issue = {siteId: SiteId; date:string; message:string; shift:Shift|""};
export function workOf(board:Schedule,week:string):WeekWork {
  const snapshot=board.coverage?.[week];
  return {needs:snapshot?.needs??[],plans:snapshot?.plans??(week===board.week?board.plans:[])};
}
export function dayStaffing(rows:Member[],work:WeekWork,site:SiteId,date:string):DayStaffing {
  return coverageDay(rows,work,site,date);
}
export function worseDays(before:Member[],after:Member[],work:WeekWork,dates:string[]):Issue[] {
  return coverageIssues(before,after,work,dates) as Issue[];
}
export const explainIssue=(issue:Issue)=>siteNames[issue.siteId]+" "+displayDay(issue.date)+" "+issue.message;
export const availableForPlan=(row:Member,siteId:string,date:string,shift:string)=>onDuty(row,{siteId,date,shift});
export type Trial = {
  mode:"choose"|"request"|"signal"; week:string; personId:string; site:SiteId;
  dates:string[]; wishes:string[]; flex:string[]; reason:string;
};

export function makeTrial(board:Schedule,member:Member,mode:Trial["mode"]):Trial {
  return {week:board.week,personId:member.id,site:member.siteId as SiteId,mode,
    dates:restDays(member),wishes:member.wishDates?.filter(d=>d>=firstEditable(board))??[],
    flex:member.flexDates?.filter(d=>d>=firstEditable(board))??[],reason:""};
}

export function blockReason(board:Schedule,member:Member,date:string) {
  const site=member.siteId;
  if (!site || restDays(member).includes(date)) return "";
  const work=workOf(board,board.week);
  const on=dayStaffing(board.rows,work,site,date);
  if (on.rest>=board.capacity[site].limit) return "休息已满";
  const updated=board.rows.map(row=>row.id===member.id?{...row,restDates:[...restDays(row),date]}:row);
  const issues=worseDays(board.rows,updated,work,[date]);
  return issues.find(item=>!item.shift)?.message ?? issues[0]?.message ?? "";
}

export function clickDate(board:Schedule,member:Member,trial:Trial,date:string) {
  if (date<firstEditable(board) || !board.dates.includes(date)) return trial;
  if (trial.mode==="signal") {
    return restDays(member).includes(date) ? {...trial,flex:toggleRest(trial.flex,date)}
      : {...trial,wishes:toggleRest(trial.wishes,date)};
  }
  if (blockReason(board,member,date)) {
    if (trial.mode==="request") return trial;
    return {...trial,wishes:toggleRest(trial.wishes,date)};
  }
  const dates=toggleRest(trial.dates,date);
  const original=restDays(member).includes(date)===dates.includes(date);
  const restore=(selected:string[],initial:string[]=[])=>[
    ...selected.filter(d=>d!==date),...(original && initial.includes(date)?[date]:[]),
  ].sort();
  return {...trial,dates,wishes:restore(trial.wishes,member.wishDates),flex:restore(trial.flex,member.flexDates)};
}

export function trialResult(board:Schedule,member:Member,trial:Trial) {
  const changes=restChanges(restDays(member),trial.dates);
  const affected=[...changes.addDates,...changes.removeDates].sort();
  const signals=makeTrial(board,member,trial.mode);
  const different=(a:string[],b:string[])=>a.length!==b.length || a.some(d=>!b.includes(d));
  const changed=affected.length>0 || (trial.mode!=="request" &&
    (different(trial.flex,signals.flex) || different(trial.wishes,signals.wishes)));
  const preview=restPreview(board.balances,member,board.week,trial.dates);
  const overdrawn=preview.some(p=>p.bookableAfter<0 && p.bookableAfter<(p.available??p.remaining));
  const rows=board.rows.map(row=>row.id===trial.personId?{...row,restDates:trial.dates}:row);
  return {changes,affected,changed,preview,overdrawn,rows};
}

// Missing headcount settings are not a staffing target. Still flag visible
// work that has nobody assigned to the shift, without inventing a minimum.
export function unstaffedWork(day:DayStaffing,shipping:boolean) {
  if (!day.early.length && !day.late.length && (shipping || day.plans.length)) return "有工作，全天无人在岗";
  if (day.plans.some(p=>p.shift==="early") && !day.early.length) return "早班有计划，无人在岗";
  if (day.plans.some(p=>p.shift==="late") && !day.late.length) return "晚班有计划，无人在岗";
  return "";
}

export function coordinationDays(board:Schedule,site:SiteId) {
  const people=siteMembers(board.rows,site,board.me);
  const work=workOf(board,board.week);
  return board.dates.filter(d=>d>=firstEditable(board)).flatMap(date=>{
    const day=dayStaffing(board.rows,work,site,date);
    const wishes=people.filter(r=>r.wishDates?.includes(date));
    const flexible=people.filter(r=>r.flexDates?.includes(date));
    const excess=day.rest-board.capacity[site].limit;
    const unmanned=unstaffedWork(day,!!board.forecast?.some(item=>item.siteId===site && item.date===date));
    const summary=[
      unmanned,
      excess>0 && "休息超额 "+excess+" 人",
      day.short.early && "早班缺 "+day.short.early+" 人",
      day.short.late && "晚班缺 "+day.short.late+" 人",
      day.missing.length && [...new Set(day.missing.map(p=>p.name))].join("、")+"的工作需交接",
      wishes.length && wishes.map(r=>r.name).join("、")+"想休",
    ].filter(Boolean).join(" · ");
    if (!summary) return [];
    const gap=!!(unmanned||excess>0||day.short.early||day.short.late||day.missing.length);
    const helps=(person:Member)=>{
      const shift=person.days[date]||person.shift;
      return !gap || excess>0 || day.short[shift]>0 || day.missing.some(p=>p.id===person.id) ||
        (!!unmanned && ((!day.early.length&&!day.late.length) || day.plans.some(p=>p.shift===shift)));
    };
    const candidates=flexible.filter(helps);
    const mine=people.find(r=>r.id===board.me);
    const canHelp=mine && shiftOn(mine,date)==="rest" && helps(mine);
    return [{date,summary,gap,canHelp,candidates}];
  }).sort((a,b)=>Number(b.gap)-Number(a.gap));
}
