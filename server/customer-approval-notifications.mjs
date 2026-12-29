import { activePeople, approvalNotifications, canReadApproval, recordApproval, writeNotifications } from "./approval-inbox.mjs";
import { sortedNotifications } from "./station-notifications.mjs";

export { canReadApproval as canReadCustomerApproval };
export const POINT_NOTICE = "mini_point_approval";
export const SERVICE_NOTICE = "customer_service_approval";
export const isCustomerApproval = notice => notice?.type === POINT_NOTICE || notice?.type === SERVICE_NOTICE;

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

export async function customerApprovalDetail(pool, stateId, notice, account) {
  if (!canReadApproval(notice, account) || !notice.approvalRequestId) return null;
  const [request] = await requests(pool, stateId, notice.type, notice.approvalRequestId);
  if (!request || (notice.notificationRole === "requester" && request.applicantId !== account.id)) return null;
  return request.detail;
}

function messagesForRequest(notifications, people, request) {
  const { detail } = request;
  const label = { points: "积分修改", transfer: "客服转交", takeover: "客服接手" }[detail.kind];
  const customer = detail.customerName || "客户";
  const summary = detail.kind === "points" ? `${customer} · +${detail.points} 积分`
    : `${customer} · ${detail.fromName || "未分配"} → ${detail.toName}`;
  return approvalNotifications(notifications, people, request, label, summary);
}

// Both domain mutations hold the app_state lock before locking their request.
// Use the same transaction, so a failed notification cannot leave a hidden approval.
export async function recordCustomerApproval(client, stateId, personnel, type, id) {
  const [request] = await requests(client, stateId, type, id);
  if (!request) throw new Error("未找到对应审批申请");
  await recordApproval(client, stateId, before => messagesForRequest(before, activePeople(personnel), request));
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
