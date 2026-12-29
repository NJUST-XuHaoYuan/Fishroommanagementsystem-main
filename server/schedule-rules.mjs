import { createHash } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { addDays, dayMs, restLimit, scheduleError, scheduleSites, workShifts } from "./schedule-calendar.mjs";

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
export function scheduleProfiles(personnel, overrides) {
  const byId = new Map(overrides.map(row => [row.id, row]));
  const seen = new Set();
  return personnel.filter(isPersonnelAccountEnabled).map(person => {
    const id = text(person.id);
    if (!id || seen.has(id)) conflict("人员编号缺失或重复，请先核对人员档案");
    seen.add(id);
    const areas = Array.isArray(person.siteIds) ? [...new Set(person.siteIds.map(text).filter(Boolean))] : [];
    const override = byId.get(id);
    return { id, name: text(person.name) || "未命名员工", siteId: override?.siteId ?? (areas.length === 1 && scheduleSites.includes(areas[0]) ? areas[0] : ""),
      shift: override?.shift ?? "early" };
  });
}

export function updateProfiles(profiles, overrides, body) {
  exact(body, ["action", "requestId", "week", "expected", "changes"]);
  if (body.expected !== digest(profiles)) conflict("默认排班或在职名单已更新，请核对后重试");
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > profiles.length) invalid("请选择要调整的员工");
  const edits = new Map(), saved = new Map(overrides.map(row => [row.id, row]));
  for (const change of body.changes) {
    exact(change, ["id", "siteId", "shift"]);
    if (!profiles.some(profile => profile.id === change.id) || edits.has(change.id)) invalid("员工无效或重复");
    checkSiteShift(change, true);
    edits.set(change.id, change);
    saved.set(change.id, change);
  }
  return [...saved.values()];
}

// Future weeks inherit defaults until the employee or an administrator explicitly
// confirms a week. Settled weeks are snapshots and never rebuilt for past dates.
export function scheduleRows(profiles, saved = [], { applyDefaults = false } = {}) {
  const previous = new Map(saved.map(row => [row.id, row]));
  return profiles.map(profile => {
    const row = previous.get(profile.id);
    if (row && (!applyDefaults || row.source !== "default")) return { ...row, name: profile.name };
    const keepRest = Boolean(profile.siteId && row?.restDate);
    return { ...profile, source: "default", restDate: keepRest ? row.restDate : "",
      restSource: keepRest ? row.restSource : "", days: {} };
  });
}

export function checkRestCapacity(rows, before = []) {
  for (const siteId of scheduleSites) {
    const members = rows.filter(row => row.siteId === siteId);
    const limit = restLimit(members.length);
    const prior = before.filter(row => row.siteId === siteId);
    const dates = new Set(members.map(row => row.restDate).filter(Boolean));
    for (const date of dates) {
      const count = members.filter(row => row.restDate === date).length;
      if (count <= limit) continue;
      // A resignation can shrink a site's limit. Keep previous confirmations,
      // but never add to an overbooked day or worsen an existing overage.
      const previous = prior.filter(row => row.restDate === date).length;
      if (count <= previous && count - limit <= previous - restLimit(prior.length)) continue;
      conflict(`${siteName(siteId)} ${date} 休息名额已满（上限 ${limit} 人），请换一天或先调整排班`);
    }
  }
}

// Start with confirmed days off, then give unclaimed places to the lightest
// days. Break ties by rotating one day past the previous week's rest day.
export function allocateRest(rows, week, previous = [], from = week) {
  const result = rows.map(row => ({ ...row }));
  const prior = new Map(previous.map(row => [row.id, row.restDate]));
  const offset = Math.floor(Date.parse(week) / dayMs / 7) % 7;
  for (const siteId of scheduleSites) {
    const group = result.filter(row => row.siteId === siteId).sort((a, b) => a.id.localeCompare(b.id, "en"));
    const limit = restLimit(group.length);
    const slots = Array.from({ length: 7 }, (_, index) => {
      const date = addDays(week, index);
      return { date, index, used: group.filter(row => row.restDate === date).length };
    });
    group.forEach((row, index) => {
      if (row.restDate) return;
      const previousDay = prior.get(row.id);
      const target = previousDay ? (new Date(previousDay).getUTCDay()) : (index + offset) % 7;
      const distance = slot => (slot.index - target + 7) % 7;
      const open = slots.filter(slot => slot.used < limit && slot.date >= from);
      const next = open.sort((a, b) => a.used - b.used || distance(a) - distance(b))[0];
      if (!next) return; // No remaining days when someone joins very late in a week.
      next.used++;
      row.restDate = next.date;
      row.restSource = "auto";
    });
  }
  return result;
}

export const rowVersion = (week, row) => digest([week, row]);

export function changeSchedule(rows, calendar, actor, body) {
  const { week, dates, nextWeek, currentWeek } = calendar;
  const self = body.action === "choose";
  if (!self && actor.accessRole !== "admin") denied("只有管理员可以调整其他人的排班");
  if (self && week !== nextWeek) denied("仅可在本周选择下周的排班");
  if (week < currentWeek) denied("历史排班仅供查看");
  const fields = ["action", "requestId", "expected", "week", "siteId", "shift", "restDate"];
  exact(body, self ? fields : [...fields, "personId", "days", "allowChanges"]);
  const target = self ? String(actor.id) : body.personId;
  const member = rows.find(row => row.id === target);
  if (!member) conflict("未找到在职员工，请刷新名单");
  if (self && member.source === "admin") denied("管理员已安排本周班次，请联系管理员调整");
  if (body.expected !== rowVersion(week, member)) conflict("排班有更新，请核对后重试");
  checkSiteShift(body, false);
  if (body.restDate !== "" && !dates.includes(body.restDate)) invalid("请选择本周排班内的休息日");
  if (week === currentWeek && !body.restDate) invalid("本周需安排一天休息");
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
  const changed = { id: target, name: member.name, siteId: body.siteId, shift: body.shift, source,
    restDate: body.restDate, restSource: !body.restDate ? "" : self ? "self" : "admin", days };
  if (self && member.siteId === changed.siteId && member.shift === changed.shift) changed.days = member.days;
  const result = rows.map(row => row.id === target ? changed : row);
  checkRestCapacity(result, rows);
  return result;
}

export function changePlans(plans, calendar, body) {
  const removing = body.action === "removePlan";
  const base = ["action", "week", "requestId", "date", "siteId", "planId", "expected"];
  exact(body, removing ? base : [...base, "kind", "note"]);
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
  return old ? plans.map(plan => plan === old ? updated : plan) : [...plans, updated];
}
