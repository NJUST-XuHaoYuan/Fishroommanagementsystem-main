import { activePeople, approvalNotifications, canReadApproval, recordApproval } from "./approval-inbox.mjs";
import { scheduleError } from "./schedule-calendar.mjs";
import { sortedNotifications } from "./station-notifications.mjs";

export const REST_NOTICE = "schedule_rest_approval";

function messages(notifications, people, application) {
  const { id, personId, name, siteId, addDates, removeDates, status, createdAt, reviewerId, reviewedAt } = application;
  const reviewer = people.find(person => person.id === reviewerId);
  const summary = [
    siteId === "nanjing" ? "南京" : "江阴",
    addDates.length && "改为休息 " + addDates.join("、"),
    removeDates.length && "改为上班 " + removeDates.join("、"),
  ].filter(Boolean).join(" · ");
  return approvalNotifications(notifications, people, {
    type: REST_NOTICE, id, applicantId: personId, reviewerId,
    detail: { applicantName: name, requestedAt: createdAt, status, reviewedAt, reviewedBy: reviewer?.name || reviewer?.username },
  }, "休息日调整", summary);
}

export async function recordScheduleApproval(client, stateId, personnel, application) {
  const people = activePeople(personnel);
  if (application.status === "pending" && !people.some(person => person.accessRole === "admin")) {
    throw scheduleError(409, "暂无可审批的管理员，请先核对管理员账号");
  }
  await recordApproval(client, stateId, before => messages(before, people, application));
}

// Grant a newly enabled administrator the outstanding tasks, never old results.
export async function pendingScheduleApprovals(client, stateId, personnel, notifications) {
  const { rows } = await client.query(`SELECT data FROM app_schedule_data
    WHERE state_id=$1 AND period LIKE 'rest-request:%' AND data->>'status'='pending'`, [stateId]);
  const people = activePeople(personnel);
  let next = notifications;
  for (const { data } of rows) next = messages(next, people, data);
  return next === notifications ? next : sortedNotifications(next);
}

export async function scheduleApprovalDetail(client, stateId, notice, account) {
  if (!canReadApproval(notice, account) || notice.type !== REST_NOTICE || !notice.approvalRequestId) return null;
  const { rows: [record] } = await client.query(
    "SELECT data FROM app_schedule_data WHERE state_id=$1 AND period=$2",
    [stateId, "rest-request:" + notice.approvalRequestId]);
  const item = record?.data;
  if (item?.id !== notice.approvalRequestId || (notice.notificationRole === "requester" &&
      (item.personId !== account.id || item.status === "pending"))) return null;
  const { id, name, siteId, week, addDates, removeDates, reason, status, createdAt, reviewedAt } = item;
  return { id, name, siteId, week, addDates, removeDates, reason, status, createdAt, reviewedAt };
}
