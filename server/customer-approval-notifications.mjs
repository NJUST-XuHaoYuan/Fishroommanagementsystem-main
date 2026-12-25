import { randomUUID } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { sortedNotifications } from "./station-notifications.mjs";

export const POINT_NOTICE = "mini_point_approval";
export const SERVICE_NOTICE = "customer_service_approval";
export const isCustomerApproval = notice => notice?.type === POINT_NOTICE || notice?.type === SERVICE_NOTICE;

const text = value => String(value ?? "").trim();
const iso = value => value ? new Date(value).toISOString() : "";
const list = value => Array.isArray(value) ? value : [];

// Only project what an approver needs. In particular the takeover link key,
// membership identity and personnel IDs stay on the server.
async function requests(client, stateId, type, id) {
  const points = type === POINT_NOTICE;
  const source = points
    ? `SELECT mutation_id AS id, customer_id, customer_name, reason, status,
         requested_by_id AS applicant_id, requested_by AS applicant_name, requested_at,
         'points' AS kind, member_name, points, reviewed_by, reviewed_by_id, reviewed_at, review_note
       FROM mini_customer_point_requests`
    : `SELECT id, customer_id, customer_name, reason, status,
         CASE WHEN takeover_link_key IS NULL THEN from_id ELSE to_id END AS applicant_id,
         CASE WHEN takeover_link_key IS NULL THEN from_name ELSE to_name END AS applicant_name,
         created_at AS requested_at,
         CASE WHEN takeover_link_key IS NULL THEN 'transfer' ELSE 'takeover' END AS kind,
         from_name, to_name, reviewed_by, reviewed_by_id, reviewed_at, note AS review_note
       FROM customer_service_requests`;
  const filter = id ? (points ? "mutation_id=$2" : "id=$2") : "status='pending'";
  const { rows } = await client.query(`${source} WHERE state_id=$1 AND ${filter}`, id ? [stateId, id] : [stateId]);
  return rows.map(row => ({
    type, id: row.id, applicantId: row.applicant_id, reviewerId: row.reviewed_by_id,
    detail: {
      kind: row.kind, customerId: row.customer_id, customerName: row.customer_name, status: row.status,
      requestedAt: iso(row.requested_at), applicantName: row.applicant_name, reason: row.reason,
      ...(points ? { memberName: row.member_name, points: row.points } : { fromName: row.from_name, toName: row.to_name }),
      reviewedAt: iso(row.reviewed_at), reviewedBy: row.reviewed_by || "", reviewNote: row.review_note || "",
    },
  }));
}

export function canReadCustomerApproval(notice, account) {
  return Boolean(account?.id && account.id === notice.recipientPersonnelId && isPersonnelAccountEnabled(account) &&
    (notice.notificationRole === "approver" ? account.accessRole === "admin" :
      notice.notificationRole === "requester" && notice.status === "completed"));
}

export async function customerApprovalDetail(pool, stateId, notice, account) {
  if (!canReadCustomerApproval(notice, account) || !notice.approvalRequestId) return null;
  const [request] = await requests(pool, stateId, notice.type, notice.approvalRequestId);
  if (!request || (notice.notificationRole === "requester" && request.applicantId !== account.id)) return null;
  return request.detail;
}

function messagesForRequest(notifications, people, request) {
  const { type, id, detail, applicantId, reviewerId } = request;
  const applicant = people.find(person => person.id === applicantId);
  const reviewer = people.find(person => person.id === reviewerId);
  const label = { points: "积分修改", transfer: "客服转交", takeover: "客服接手" }[detail.kind];
  const customer = detail.customerName || "客户";
  const summary = detail.kind === "points" ? `${customer} · +${detail.points} 积分`
    : `${customer} · ${detail.fromName || "未分配"} → ${detail.toName}`;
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

function activePeople(personnel) {
  return list(personnel).filter(person => person?.id && isPersonnelAccountEnabled(person));
}

async function writeNotifications(client, stateId, entries) {
  await client.query("UPDATE app_state SET data=jsonb_set(data, '{notifications}', $2::jsonb, true), updated_at=now() WHERE id=$1",
    [stateId, JSON.stringify(sortedNotifications(entries))]);
}

// Both domain mutations hold the app_state lock before locking their request.
// Use the same transaction, so a failed notification cannot leave a hidden approval.
export async function recordCustomerApproval(client, stateId, personnel, type, id) {
  const [request] = await requests(client, stateId, type, id);
  if (!request) throw new Error("未找到对应审批申请");
  const { rows: [row] } = await client.query("SELECT data->'notifications' AS notifications FROM app_state WHERE id=$1", [stateId]);
  const before = list(row.notifications);
  const next = messagesForRequest(before, activePeople(personnel), request);
  if (next !== before) await writeNotifications(client, stateId, next);
}

export async function pendingCustomerApprovals(client, stateId, personnel, notifications, includePoints) {
  const people = activePeople(personnel);
  const pending = await requests(client, stateId, SERVICE_NOTICE);
  if (includePoints) pending.push(...await requests(client, stateId, POINT_NOTICE));
  let next = notifications;
  for (const request of pending) next = messagesForRequest(next, people, request);
  return next === notifications ? next : sortedNotifications(next);
}

/** Only outstanding requests need a first delivery on rollout or a restart. */
export async function backfillCustomerApprovals(pool, stateId, includePoints) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [row] } = await client.query("SELECT data->'personnel' AS personnel, data->'notifications' AS notifications FROM app_state WHERE id=$1 FOR UPDATE", [stateId]);
    if (row) {
      const before = list(row.notifications);
      const next = await pendingCustomerApprovals(client, stateId, row.personnel, before, includePoints);
      if (next !== before) await writeNotifications(client, stateId, next);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}
