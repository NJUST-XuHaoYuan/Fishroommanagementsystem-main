import { randomUUID } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { sortedNotifications } from "./station-notifications.mjs";

const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];

export function canReadApproval(notice, account) {
  return Boolean(account?.id && account.id === notice.recipientPersonnelId && isPersonnelAccountEnabled(account) &&
    (notice.notificationRole === "approver" ? account.accessRole === "admin" :
      notice.notificationRole === "requester" && notice.status === "completed"));
}

// Customer and roster approvals share delivery, recipient checks and read
// state. The private application detail is never copied into the inbox.
export function approvalNotifications(notifications, people, request, label, summary) {
  const { type, id, detail, applicantId, reviewerId } = request;
  const applicant = people.find(person => person.id === applicantId);
  const reviewer = people.find(person => person.id === reviewerId);
  const matches = n => n?.type === type && n.approvalRequestId === id;
  const existing = notifications.filter(matches);
  const make = (recipient, role) => ({
    id: "notice-" + randomUUID(), type, approvalRequestId: id, notificationRole: role,
    recipientPersonnelId: recipient.id, recipientUsername: text(recipient.username),
    recipientName: text(recipient.name) || text(recipient.username),
  });
  if (detail.status === "pending") {
    const sent = new Set(existing.map(n => n.recipientPersonnelId));
    const added = [];
    for (const admin of people) {
      if (admin.accessRole !== "admin" || sent.has(admin.id)) continue;
      sent.add(admin.id);
      added.push({ ...make(admin, "approver"), status: "pending", title: `${label}待审批`,
        message: `${detail.applicantName}申请${label}，${summary}`, createdAt: detail.requestedAt, updatedAt: new Date().toISOString(),
        createdBy: text(applicant?.username), createdByName: detail.applicantName });
    }
    return added.length ? [...added, ...notifications] : notifications;
  }
  const approval = detail.status === "approved" ? "已通过" : "已驳回";
  const resolution = {
    status: "completed", title: `${label}${approval}`, message: summary,
    updatedAt: detail.reviewedAt, resolvedAt: detail.reviewedAt, resolution: detail.status,
    resolvedBy: text(reviewer?.username), resolvedByName: detail.reviewedBy,
  };
  // Complete every admin's task atomically. An applicant who was also
  // an approver gets one result in place of their task, never a duplicate.
  const resolved = notifications.map(n => {
    if (!matches(n) || n.status !== "pending") return n;
    const own = n.recipientPersonnelId === applicantId;
    return { ...n, ...resolution, notificationRole: own ? "requester" : "approver",
      readAt: own && reviewerId !== applicantId ? "" : n.readAt || detail.reviewedAt };
  });
  if (applicant && !existing.some(n => n.recipientPersonnelId === applicantId)) {
    resolved.unshift({ ...make(applicant, "requester"), ...resolution,
      createdAt: detail.reviewedAt, createdBy: text(reviewer?.username), createdByName: detail.reviewedBy });
  }
  return resolved;
}

export function activePeople(personnel) {
  return list(personnel).filter(person => person?.id && isPersonnelAccountEnabled(person));
}

export async function writeNotifications(client, stateId, entries) {
  await client.query("UPDATE app_state SET data=jsonb_set(data, '{notifications}', $2::jsonb, true), updated_at=now() WHERE id=$1",
    [stateId, JSON.stringify(sortedNotifications(entries))]);
}

// Called under the app_state row lock in the same transaction as the decision.
export async function recordApproval(client, stateId, update) {
  const { rows: [row] } = await client.query("SELECT data->'notifications' AS notifications FROM app_state WHERE id=$1", [stateId]);
  const before = list(row.notifications);
  const next = update(before);
  if (next !== before) await writeNotifications(client, stateId, next);
}
