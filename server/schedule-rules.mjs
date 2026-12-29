import { canAutoRest, onDuty } from "./schedule-coverage.mjs";
import { validateCloudTestEnvironment } from "./cloud-test-access.mjs";
import { createHash } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { addDays, dayMs, isRestCutoff, restLimit, scheduleError, scheduleSites, workShifts } from "./schedule-calendar.mjs";

const text = value => String(value ?? "").trim();
const invalid = message => { throw scheduleError(400, message); };
const conflict = message => { throw scheduleError(409, message); };
const denied = message => { throw scheduleError(403, message); };
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const siteName = siteId => siteId === "nanjing" ? "南京" : "江阴";
const kinds = ["arrival", "shipping", "maintenance"];

export function digest(value) {
  return createHash("sha256").update(JSON.stringify(value, (_, child) => isObject(child)
    ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child)).digest("hex");
}

function exact(input, keys) {
  if (!isObject(input) || Object.keys(input).some(field => !keys.includes(field))) invalid("排班参数有误，请刷新后重试");
}

function checkSiteShift(row, allowPending) {
  if (!scheduleSites.includes(row.siteId) && !(allowPending && row.siteId === "")) invalid("请选择南京或江阴");
  if (!workShifts.includes(row.shift)) invalid("请选择早班或晚班");
}

// Personnel work areas seed the roster only when there is exactly one match.
// Login visibility is unrelated: the shared board never grants access to a site's orders.
export function scheduleProfiles(personnel, overrides, cycle) {
  const byId = new Map(overrides.map(row => [row.id, row]));
  const seen = new Set();
  const enabled = personnel.filter(isPersonnelAccountEnabled);
  if (cycle?.previewSlots?.length && validateCloudTestEnvironment()) {
    // Isolated cloud-test positions have no login, role or personnel record.
    enabled.push(...cycle.previewSlots);
  }
  const order = new Map(overrides.map((row,index)=>[row.id,index]));
  const members = cycle ? enabled.filter(person=>byId.has(text(person.id)))
    .sort((a,b)=>order.get(text(a.id))-order.get(text(b.id))) : enabled;
  return members.map(person => {
    const id = text(person.id);
    if (!id || seen.has(id)) conflict("人员编号缺失或重复，请先核对人员档案");
    seen.add(id);
    const areas = Array.isArray(person.siteIds) ? [...new Set(person.siteIds.map(text).filter(Boolean))] : [];
    const override = byId.get(id);
    return { id, name: text(person.name) || "未命名员工", siteId: override?.siteId ?? (areas.length === 1 && scheduleSites.includes(areas[0]) ? areas[0] : ""),
      shift: override?.shift ?? "early", ...(cycle && {restWeekday:override.restWeekday}) };
  });
}

export function updateProfiles(profiles, overrides, body) {
  exact(body, ["action", "requestId", "week", "expected", "changes"]);
  if (body.expected !== digest(profiles)) conflict("默认排班或在职名单已更新，请核对后重试");
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > profiles.length) invalid("请选择要调整的员工");
  const edits = new Map(), saved = new Map(overrides.map(row => [row.id, row]));
  for (const change of body.changes) {
    const prior = saved.get(change?.id);
    exact(change, prior?.restWeekday ? ["id", "siteId", "shift", "restWeekday"] : ["id", "siteId", "shift"]);
    if (!profiles.some(profile => profile.id === change.id) || edits.has(change.id)) invalid("员工无效或重复");
    checkSiteShift(change, !prior?.restWeekday);
    if ("restWeekday" in change && (!Number.isInteger(change.restWeekday) || change.restWeekday<1 || change.restWeekday>7)) {
      invalid("请选择每周默认休息日");
    }
    edits.set(change.id, change);
    saved.set(change.id, { ...prior, ...change });
  }
  return [...saved.values()];
}

// Older snapshots only have restDate. The array takes precedence even when
// empty, so removing the last day cannot resurrect a stale single-day value.
export function restDatesOf(row) {
  return Array.isArray(row?.restDates) ? row.restDates : row?.restDate ? [row.restDate] : [];
}

export function withRestDates(row, dates, restSource = row.restSource ?? "") {
  const restDates = [...dates].sort();
  // Legacy open assignments with no dates delegated to the automatic rota.
  if (!restDates.length && row.source === "open" && row.restSource === "admin" &&
      restSource === "admin" && row.restChosen === undefined && !Array.isArray(row.restDates)) {
    restSource = "";
  }
  const restChosen = restSource === "admin" || restSource === "approved" ||
    (restSource !== "auto" && restDates.length > 0);
  const result = { ...row, restDates, restDate: restDates[0] ?? "", restSource, restChosen };
  if (row.wishDates) result.wishDates = row.wishDates.filter(day => !restDates.includes(day));
  if (row.flexDates) result.flexDates = row.flexDates.filter(day => restDates.includes(day));
  return result;
}

// Future weeks inherit defaults until the employee or an administrator explicitly
// confirms a week. Settled weeks are snapshots and never rebuilt for past dates.
export function scheduleRows(profiles, saved = [], { applyDefaults = false } = {}) {
  const previous = new Map(saved.map(row => [row.id, row]));
  return profiles.map(profile => {
    const row = previous.get(profile.id);
    // A reassignment of defaults cannot cancel an approved change or
    // erase leave already taken when an administrator clears the work site.
    if (row && (!applyDefaults || row.source !== "default" || row.restSource === "approved" ||
        (!profile.siteId && restDatesOf(row).length))) {
      return withRestDates({ ...row, name: profile.name, ...(profile.restWeekday && {restWeekday:profile.restWeekday}) }, restDatesOf(row));
    }
    const signals = row && profile.siteId && row.siteId===profile.siteId ? {
      ...(row.wishDates && {wishDates:row.wishDates}), ...(row.flexDates && {flexDates:row.flexDates})
    } : {};
    return withRestDates({ ...profile, source: "default", days: {}, ...signals },
      profile.siteId ? restDatesOf(row) : [], profile.siteId ? row?.restSource : "");
  });
}

function countsByDate(members) {
  const counts = new Map();
  for (const row of members) {
    for (const date of restDatesOf(row)) counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  return counts;
}

export function checkRestCapacity(rows, before = []) {
  for (const siteId of scheduleSites) {
    const members = rows.filter(row => row.siteId === siteId);
    const limit = restLimit(members.length);
    const prior = before.filter(row => row.siteId === siteId);
    const previousCounts = countsByDate(prior);
    for (const [date, count] of countsByDate(members)) {
      if (count <= limit) continue;
      // A resignation can shrink a site's limit. Keep previous confirmations,
      // but never add to an overbooked day or worsen an existing overage.
      const previous = previousCounts.get(date) ?? 0;
      if (count <= previous && count - limit <= previous - restLimit(prior.length)) continue;
      conflict(`${siteName(siteId)} ${date} 休息名额已满（上限 ${limit} 人），请换一天或先调整排班`);
    }
  }
}

// Reserve every selected day before rotating. Split-month weeks use each
// month's available quota independently. Give everyone one turn per round.
export function allocateRest(rows, week, previous = [], from = week, quotaFor, work = undefined, settled = []) {
  const fixed = new Set(settled.filter(r=>r.siteId).map(r=>r.id));
  const result = rows.map(row => withRestDates(row, restDatesOf(row)));
  const prior = new Map(previous.map(row => [row.id, restDatesOf(row).at(-1)]));
  const offset = Math.floor(Date.parse(week) / dayMs / 7) % 7;
  for (const siteId of scheduleSites) {
    const group = result.filter(row => row.siteId === siteId).sort((a, b) => a.id.localeCompare(b.id, "en"));
    const limit = restLimit(group.length);
    const counts = countsByDate(group);
    const slots = Array.from({ length: 7 }, (_, index) => {
      const date = addDays(week, index);
      return { date, index, used: counts.get(date) ?? 0 };
    }).filter(slot => slot.date >= from && slot.used < limit);
    const waiting = group.flatMap((row, index) => {
      if (fixed.has(row.id) || row.restDates.length || row.restChosen || row.wishDates?.length) return [];
      const previousDay = prior.get(row.id);
      const target = previousDay ? new Date(previousDay).getUTCDay() : (index + offset) % 7;
      return [{ row, target }];
    });
    const months = quotaFor ? new Set(slots.map(slot => slot.date.slice(0, 7))) : [""];
    for (const month of months) {
      const available = slots.filter(slot => slot.date.startsWith(month));
      const demand = waiting.map(({ row }) => quotaFor ? quotaFor(row, month) : 1);
      for (let round = 0; round < available.length; round++) {
        let assigned = false;
        // A named assignment may leave one person just a single possible day.
        // Give narrower windows priority within each round, rechecking the
        // shared headcount after every placement. Never reshuffle a chosen day.
        const openDays = row => available.filter(slot => slot.used < limit && !row.restDates.includes(slot.date) &&
          canAutoRest(group,row,slot.date,work));
        const candidates = waiting.filter((_, i) => demand[i] > round);
        const constrained = work?.needs?.length || work?.plans?.some(plan=>plan.assignees?.length);
        if (constrained) {
          const options = new Map(candidates.map(({row}) => [row,openDays(row).length]));
          candidates.sort((a,b) => options.get(a.row) - options.get(b.row));
        }
        candidates.forEach(({ row, target }) => {
          const distance = slot => (slot.index - target + 7) % 7;
          const open = openDays(row);
          const next = open.sort((a, b) => a.used - b.used || distance(a) - distance(b))[0];
          if (!next) return;
          next.used++;
          assigned = true;
          Object.assign(row, withRestDates(row, [...row.restDates, next.date], "auto"));
        });
        if (!assigned) break;
      }
    }
  }
  return result;
}

export const rowVersion = (week, row) => digest([week, row]);

function requestedRest(body, dates, member) {
  if (Object.hasOwn(body, "restDate") && Object.hasOwn(body, "restDates")) invalid("请勿同时提交两种休息日期");
  // An older page must never drop existing additional dates implicitly.
  if (Object.hasOwn(body, "restDate") && restDatesOf(member).length > 1) conflict("已有多个休息日，请刷新后重试");
  const selected = Object.hasOwn(body, "restDates") ? body.restDates : body.restDate === "" ? [] : [body.restDate];
  if (!Array.isArray(selected) || selected.length > 7 || selected.some(date => !dates.includes(date))) {
    invalid("请选择本周排班内的休息日");
  }
  if (new Set(selected).size !== selected.length) invalid("休息日期不能重复");
  return [...selected].sort();
}

function withSignals(row, body, calendar) {
  const result = {...row};
  for (const key of ["wishDates","flexDates"]) {
    if (!Object.hasOwn(body,key)) continue;
    const days=body[key];
    if (!Array.isArray(days) || days.length>7 || new Set(days).size!==days.length ||
        days.some(day=>!calendar.dates.includes(day) || day<calendar.today ||
          (key==="flexDates")!==restDatesOf(row).includes(day))) invalid("仅上班日可标记想休，已休息日可标记可调整，请核对日期");
    result[key] = [...(row[key]??[]).filter(d=>d<calendar.today), ...days].sort();
  }
  return result;
}

// An employee may signal availability even on a locked roster. Never change
// their actual shift, set another person's intent, or expose private reasons.
export function signalSchedule(rows,calendar,me,body) {
  exact(body,["action","requestId","week","expected","wishDates","flexDates"]);
  if (![calendar.currentWeek,calendar.nextWeek].includes(calendar.week)) denied("只能协商本周或下周");
  const member=rows.find(r=>r.id===me);
  if (!member?.siteId) invalid("请先确定工作场地");
  if (body.expected!==rowVersion(calendar.week, member)) conflict("排班已变化，请刷新后重试");
  if (!Array.isArray(body.flexDates) || !Array.isArray(body.wishDates)) invalid("请核对协商日期");
  const updated=withSignals(member,body,calendar);
  return rows.map(r=>r===member?updated:r);
}

export function changeSchedule(rows, calendar, actor, body, time = Date.now()) {
  const { week, dates, nextWeek, currentWeek, today } = calendar;
  const self = body.action === "choose";
  if (!self && actor.accessRole !== "admin") denied("只有管理员可以调整其他人的排班");
  if (self && week !== nextWeek) denied("仅可在本周选择下周的排班");
  if (self && isRestCutoff(week, time)) denied("周六 12 点已截止，请申请调整休息日");
  if (week < currentWeek) denied("历史排班仅供查看");
  const fields = ["action", "requestId", "expected", "week", "siteId", "shift", "restDate", "restDates"];
  exact(body, self ? [...fields,"wishDates","flexDates"] : [...fields, "personId", "days", "allowChanges"]);
  const target = self ? String(actor.id) : body.personId;
  const member = rows.find(row => row.id === target);
  if (!member) conflict("未找到在职员工，请刷新名单");
  if (self && member.source === "admin") denied("管理员已安排本周班次，请联系管理员调整");
  if (body.expected !== rowVersion(week, member)) conflict("排班有更新，请核对后重试");
  checkSiteShift(body, false);
  const restDates = requestedRest(body, dates, member);
  const previous = restDatesOf(member);
  const changedDays = dates.filter(date => previous.includes(date) !== restDates.includes(date));
  if (changedDays.some(day => day < today)) denied("不能更改已过去的休息日");
  const days = {};
  if (!self) {
    exact(body.days, dates);
    if (typeof body.allowChanges !== "boolean") invalid("请确认员工是否还可以调整");
    for (const [day, shift] of Object.entries(body.days)) {
      if (!workShifts.includes(shift)) invalid("每日班次无效");
      if (shift !== body.shift) days[day] = shift;
    }
  }
  const source = self ? "self" : body.allowChanges ? "open" : "admin";
  const restSource = !self ? "admin" : restDates.length ? "self" : "";
  const signals = member.siteId===body.siteId ? {
    ...(member.flexDates && {flexDates:member.flexDates}), ...(member.wishDates && {wishDates:member.wishDates})
  } : {};
  let changed = withRestDates({ ...signals, ...(member.restWeekday && {restWeekday:member.restWeekday}), id: target, name: member.name, siteId: body.siteId, shift: body.shift, source,
    days: self ? member.days : days }, restDates, restSource);
  if (self) changed=withSignals(changed,body,calendar);
  const result = rows.map(row => row.id === target ? changed : row);
  checkRestCapacity(result, rows);
  return result;
}

export function changePlans(plans, calendar, body, rows = []) {
  const removing = body.action === "removePlan";
  const base = ["action", "week", "requestId", "date", "siteId", "planId", "expected"];
  exact(body, removing ? base : [...base, "kind", "note", "assigneeIds", "shift"]);
  if (!scheduleSites.includes(body.siteId) || !calendar.dates.includes(body.date)) invalid("计划场地或日期无效");
  if (body.date < calendar.today) invalid("不能修改过去的计划");
  const old = plans.find(plan => plan.id === body.planId);
  if (removing || body.planId !== "") {
    if (!old || old.date !== body.date || old.siteId !== body.siteId || body.expected !== digest(old)) {
      conflict("计划已更新或移除，请刷新后重试");
    }
  }
  if (removing) return plans.filter(plan => plan !== old);
  if (!kinds.includes(body.kind)) invalid("请选择到货、预期发货或维护");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!note || [...note].length > 300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(note)) {
    invalid("请填写 1 至 300 字的计划内容");
  }
  const updated = { id: old?.id || body.requestId, siteId: body.siteId, date: body.date, kind: body.kind, note };
  if (body.shift !== undefined || body.assigneeIds !== undefined) {
    if (body.shift!=="" && !workShifts.includes(body.shift)) invalid("请选择当日、早班或晚班");
    if (!Array.isArray(body.assigneeIds) || body.assigneeIds.length>rows.length ||
        new Set(body.assigneeIds).size!==body.assigneeIds.length) invalid("分工人员无效或重复");
    updated.shift=body.shift;
    updated.assignees=body.assigneeIds.map(id=>{
      const person=rows.find(r=>r.id===id);
      if (!onDuty(person,updated)) conflict("所选员工不在该场地或班次，请核对当天排班");
      return {id:person.id,name:person.name};
    });
  } else if (old?.assignees) {
    // An old client editing the text must not silently delete the duty list.
    updated.shift=old.shift;
    updated.assignees=old.assignees;
  }
  return old ? plans.map(plan => plan === old ? updated : plan) : [...plans, updated];
}
