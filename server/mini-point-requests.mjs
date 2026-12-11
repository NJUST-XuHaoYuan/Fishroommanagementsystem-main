import { MAX_GIFT_POINTS } from "./mini-membership-points.mjs";

export const MINI_POINT_REQUESTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_customer_point_requests (
    state_id TEXT NOT NULL,
    mutation_id UUID NOT NULL,
    customer_id TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    mini_customer_id UUID NOT NULL,
    member_name TEXT NOT NULL,
    points INTEGER NOT NULL CHECK (points BETWEEN 1 AND ${MAX_GIFT_POINTS}),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    requested_by TEXT NOT NULL,
    requested_by_id TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_by TEXT,
    reviewed_by_id TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (state_id, mutation_id),
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
    CHECK (status <> 'rejected' OR length(btrim(review_note)) > 0)
  );
  CREATE INDEX IF NOT EXISTS mini_customer_point_requests_customer_idx
    ON mini_customer_point_requests (state_id, customer_id, requested_at DESC);
  CREATE INDEX IF NOT EXISTS mini_customer_point_requests_pending_idx
    ON mini_customer_point_requests (state_id, requested_at) WHERE status = 'pending';
`;

const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };
const text = value => String(value ?? "").trim();

export function normalizePointRequestReview(body = {}) {
  if (!["approve", "reject"].includes(body.action)) fail(400, "请选择通过或驳回");
  if (body.note !== undefined && typeof body.note !== "string") fail(400, "审核说明格式不正确");
  const note = text(body.note);
  if ([...note].length > 500 || /[\p{Cc}\p{Cf}]/u.test(note)) fail(400, "请填写 500 字以内的审核说明");
  if (body.action === "reject" && !note) fail(400, "驳回时必须填写原因");
  return { action: body.action, note };
}

export function pointRequestView(row) {
  return { id: row.mutation_id, customerId: row.customer_id, customerName: row.customer_name,
    memberName: row.member_name, points: row.points, reason: row.reason, status: row.status,
    requestedBy: row.requested_by, requestedAt: row.requested_at,
    reviewedBy: row.reviewed_by ?? null, reviewedAt: row.reviewed_at ?? null, reviewNote: row.review_note || "" };
}

/** The route owns the app_state row lock and fresh permission check; all changes
 * use its same transaction. Requests alone never enter the balance reader. */
export function createMiniPointRequests({ stateId, activeMembers, findGift, grantGift }) {
  async function find(client, mutationId, lock = false) {
    const { rows: [request] } = await client.query(`SELECT * FROM mini_customer_point_requests
      WHERE state_id = $1 AND mutation_id = $2${lock ? " FOR UPDATE" : ""}`, [stateId, mutationId]);
    return request;
  }

  async function list(client, customerId = null) {
    const { rows } = await client.query(`SELECT * FROM mini_customer_point_requests
      WHERE state_id = $1 AND ($2::text IS NULL OR customer_id = $2)
      ORDER BY (status = 'pending') DESC, requested_at DESC, mutation_id`, [stateId, customerId]);
    return rows.map(pointRequestView);
  }

  async function submit(client, { mutationId, customerId, points, reason, requestedBy, requestedById, customers }) {
    const previous = await find(client, mutationId, true);
    if (previous) {
      if (previous.customer_id !== customerId || previous.points !== points || previous.reason !== reason || previous.requested_by_id !== requestedById) {
        fail(409, "此请求编号已用于另一笔积分申请，请刷新后重试");
      }
      return { request: pointRequestView(previous), idempotent: true, legacyGift: false };
    }
    // An old client may retry a pre-upgrade, already-posted gift. Preserve that
    // receipt; turning the retry into an application would award it twice.
    const legacy = await findGift(client, mutationId);
    if (legacy) {
      if (legacy.customer_id !== customerId || legacy.points !== points || legacy.reason !== reason || legacy.granted_by_id !== requestedById) {
        fail(409, "此请求编号已用于另一笔赠送，请刷新后重试");
      }
      return { request: null, idempotent: true, legacyGift: true };
    }
    const matches = customers.filter(customer => customer?.id === customerId);
    const members = await activeMembers(client, customerId, true);
    if (matches.length !== 1 || members.length !== 1 || !members[0].miniCustomerId) fail(404, "该客户尚未关联会员或档案已不可用");
    const { rows: [created] } = await client.query(`INSERT INTO mini_customer_point_requests
      (state_id, mutation_id, customer_id, customer_name, mini_customer_id, member_name, points, reason, requested_by, requested_by_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [stateId, mutationId, customerId, text(matches[0].name), members[0].miniCustomerId, text(members[0].name), points, reason, requestedBy, requestedById]);
    return { request: pointRequestView(created), idempotent: false, legacyGift: false };
  }

  async function review(client, { mutationId, action, note, reviewedBy, reviewedById, customers }) {
    const request = await find(client, mutationId, true);
    if (!request) fail(404, "积分申请不存在，请刷新列表");
    const status = action === "approve" ? "approved" : "rejected";
    if (request.status !== "pending") {
      if (request.status !== status || request.review_note !== note || request.reviewed_by_id !== reviewedById) fail(409, "该积分申请已处理，请刷新列表");
      return { request: pointRequestView(request), idempotent: true };
    }
    if (action === "approve") {
      const matches = customers.filter(customer => customer?.id === request.customer_id);
      const members = await activeMembers(client, request.customer_id, true);
      if (matches.length !== 1 || members.length !== 1 || members[0].miniCustomerId !== request.mini_customer_id) {
        fail(409, "客户档案或会员关联已变化，不能通过；请驳回后重新申请");
      }
      // Never stack a request over a legacy gift with the same mutation ID.
      if (await findGift(client, mutationId)) fail(409, "该申请编号已存在入账记录，请核对后处理");
      await grantGift(client, { mutationId, customerId: request.customer_id, points: request.points,
        reason: request.reason, grantedBy: reviewedBy, grantedById: reviewedById });
    }
    const { rows: [updated] } = await client.query(`UPDATE mini_customer_point_requests
      SET status = $3, reviewed_by = $4, reviewed_by_id = $5, reviewed_at = now(), review_note = $6
      WHERE state_id = $1 AND mutation_id = $2 AND status = 'pending' RETURNING *`,
    [stateId, mutationId, status, reviewedBy, reviewedById, note]);
    if (!updated) fail(409, "该积分申请已处理，请刷新列表");
    return { request: pointRequestView(updated), idempotent: false };
  }

  return { list, submit, review };
}
