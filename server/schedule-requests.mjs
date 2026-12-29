import { isRestCutoff, scheduleError } from "./schedule-calendar.mjs";
import { checkRestCapacity, restDatesOf, rowVersion, withRestDates } from "./schedule-rules.mjs";
import { checkCoverage } from "./schedule-staffing.mjs";
import { grantKey } from "./schedule-allowance.mjs";
import { recordScheduleApproval } from "./schedule-notifications.mjs";

const invalid = message => { throw scheduleError(400,message); };
const conflict = message => { throw scheduleError(409,message); };
const key = id => "rest-request:" + id;
function exact(body, keys) {
  if (Object.keys(body).some(k => !["action","week","requestId",...keys].includes(k))) invalid("申请参数有误，请刷新后重试");
}
function reasonOf(value, required) {
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && !text) || typeof value !== "string" || [...text].length > 300 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) invalid("请核对说明，最多 300 字");
  return text;
}

export async function readApplications(client, stateId, me, admin) {
  // Always include pending reviews. The closed list is just recent history.
  const result = await client.query(`WITH visible AS (
    SELECT data FROM app_schedule_data WHERE state_id=$1 AND period LIKE 'rest-request:%'
      AND ($2::boolean OR data->>'personId'=$3)
  ) SELECT data FROM visible WHERE data->>'status'='pending'
    UNION ALL (SELECT data FROM visible WHERE data->>'status'<>'pending'
      ORDER BY data->>'reviewedAt' DESC LIMIT 30)`,[stateId,admin,me]);
  return result.rows.map(({data:{ expected, ...item }}) => item)
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

export async function changeRest({ client, stateId, personnel, calendar, body, time, me, rows, doc, put, book, work }) {
  const { week, currentWeek, nextWeek, today, dates } = calendar;
  if (body.action === "adjustRest") {
    exact(body,["expected","month","delta","personId","reason"]);
    if (week !== currentWeek || !rows.some(row=>row.id===body.personId)) conflict("员工或当前周已变化，请刷新");
    const reason = reasonOf(body.reason,true);
    const ledger = book.adjust(body);
    await put(grantKey(ledger.month), ledger);
    return { personId:body.personId, month:ledger.month, delta:body.delta, reason };
  }

  const submit = body.action === "requestRest";
  let item;
  if (submit) {
    exact(body,["expected","restDates","reason"]);
    const member = rows.find(row=>row.id===me);
    if (week !== currentWeek && week !== nextWeek) invalid("只可申请调整本周或下周的休息日");
    if (!member?.siteId) invalid("请先确定排班场地");
    if (!isRestCutoff(week,time) && member.source !== "admin") invalid("尚未截止，请直接调整下周排班");
    const selected = body.restDates;
    if (!Array.isArray(selected) || selected.length > 7 || selected.some(d=>!dates.includes(d)) ||
        new Set(selected).size !== selected.length) invalid("请选择本周内不重复的日期");
    const current = restDatesOf(member);
    const addDates = selected.filter(d=>!current.includes(d)).sort();
    const removeDates = current.filter(d=>!selected.includes(d));
    if (!addDates.length && !removeDates.length) invalid("请至少更改一天");
    const pending = await client.query(`SELECT 1 FROM app_schedule_data
      WHERE state_id=$1 AND period LIKE 'rest-request:%' AND data->>'status'='pending'
      AND data->>'personId'=$2 AND data->>'week'=$3 LIMIT 1`, [stateId,me,week]);
    if (pending.rowCount) conflict("这周已有待审批的休息日申请");
    item = { id:body.requestId, personId:me, name:member.name, siteId:member.siteId,
      week, addDates, removeDates, reason:reasonOf(body.reason ?? "",false),
      expected:body.expected, status:"pending", createdAt:new Date(time).toISOString() };
  } else {
    exact(body,["applicationId","approve"]);
    if (typeof body.applicationId !== "string" || typeof body.approve !== "boolean") invalid("请核对审批信息");
    const result = await client.query("SELECT data FROM app_schedule_data WHERE state_id=$1 AND period=$2", [stateId,key(body.applicationId)]);
    item = result.rows[0]?.data;
    if (!item || item.week !== week || item.status !== "pending") conflict("申请不存在或已经处理");
    item = { ...item, status:body.approve ? "approved" : "rejected",
      reviewerId:me, reviewedAt:new Date(time).toISOString() };
  }
  if (submit || body.approve) {
    const member = rows.find(row=>row.id===item.personId);
    if (!member || item.expected !== rowVersion(week,member)) conflict(submit ? "该周排班已变更，请刷新后重新申请" : "该周排班已变更，请先驳回，再由员工重新申请");
    if ([...item.addDates,...item.removeDates].some(day=>day<today)) conflict("不能修改过去的休息日");
    const changed = withRestDates(member, [...restDatesOf(member).filter(d=>!item.removeDates.includes(d)),...item.addDates], "approved");
    const updated = rows.map(row=>row===member ? changed : row);
    checkRestCapacity(updated, rows);
    checkCoverage(rows,updated,work,calendar);
    book.checkChange(member, changed);
    if (!submit) await put(week,{...doc(week),rows:updated});
  }
  await put(key(item.id), item);
  await recordScheduleApproval(client, stateId, personnel, item);
  return { applicationId:item.id, personId:item.personId, status:item.status, addDates:item.addDates, removeDates:item.removeDates };
}
