const text = value => String(value ?? "").trim();
const fail = (statusCode, code, message) => { throw Object.assign(new Error(message), { statusCode, code }); };
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Prefer the unique member over coincidental matches in names or phone
// numbers, even when that member falls outside the first page.
export function limitMemberMatches(matches, query, limit) {
  const digits = /^(?:mf)?([0-9]{8})$/i.exec(query)?.[1];
  const index = digits ? matches.findIndex(row => row.memberNo === "MF" + digits) : -1;
  if (index <= 0) return matches.slice(0, limit);
  return [matches[index], ...matches.slice(0, Math.min(index, limit - 1)), ...matches.slice(index + 1, limit)];
}

export const MINI_MEMBERSHIP_RELINKS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_membership_relink_requests (
    state_id TEXT NOT NULL,
    mutation_id UUID NOT NULL,
    app_id TEXT NOT NULL,
    mini_customer_id UUID NOT NULL,
    member_name TEXT NOT NULL,
    reference TEXT NOT NULL,
    from_customer_id TEXT NOT NULL,
    from_customer_name TEXT NOT NULL,
    to_customer_id TEXT NOT NULL,
    to_customer_name TEXT NOT NULL,
    from_binding_revision TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    requested_by TEXT NOT NULL,
    requested_by_id TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_by TEXT,
    reviewed_by_id TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (state_id, mutation_id),
    CHECK (from_customer_id <> to_customer_id),
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
    CHECK (status <> 'rejected' OR length(btrim(review_note)) > 0)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS mini_membership_relink_requests_pending_unique
    ON mini_membership_relink_requests (state_id, mini_customer_id) WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS mini_membership_relink_requests_history_idx
    ON mini_membership_relink_requests (state_id, app_id, requested_at DESC);
`;

function uuid(value, label) {
  const normalized = typeof value === "string" ? value.toLowerCase() : "";
  if (!uuidPattern.test(normalized)) fail(400, "MEMBERSHIP_RELINK_INVALID", `${label}无效，请刷新后重试`);
  return normalized;
}

function customerId(value, label) {
  const normalized = typeof value === "string" ? value : "";
  if (!normalized || normalized.trim() !== normalized || normalized.length > 160 || /[\p{Cc}\p{Cf}]/u.test(normalized)) fail(400, "MEMBERSHIP_RELINK_INVALID", `请选择有效${label}`);
  return normalized;
}

function reasonText(value, label, required) {
  if (value !== undefined && typeof value !== "string") fail(400, "MEMBERSHIP_RELINK_INVALID", `${label}格式不正确`);
  const normalized = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if ((required && !normalized) || [...normalized].length > 500 || /[\p{Cc}\p{Cf}]/u.test(normalized.replace(/\n/g, ""))) {
    fail(400, "MEMBERSHIP_RELINK_INVALID", `请填写${required ? "非空、" : ""}500 字以内的${label}`);
  }
  return normalized;
}

export function normalizeMembershipRelinkRequest(body = {}) {
  const normalized = { mutationId: uuid(body.mutationId, "申请编号"), miniCustomerId: uuid(body.miniCustomerId, "会员编号"),
    expectedCustomerId: customerId(body.expectedCustomerId, "原客户档案"), targetCustomerId: customerId(body.targetCustomerId, "目标客户档案"),
    reason: reasonText(body.reason, "改绑原因", true) };
  if (normalized.expectedCustomerId === normalized.targetCustomerId) fail(400, "MEMBERSHIP_RELINK_SAME_CUSTOMER", "目标客户档案与原档案相同，无需改绑");
  return normalized;
}

export function normalizeMembershipRelinkReview(body = {}) {
  if (!["approve", "reject"].includes(body.action)) fail(400, "MEMBERSHIP_RELINK_INVALID", "请选择通过或驳回");
  return { action: body.action, note: reasonText(body.note, body.action === "reject" ? "驳回原因" : "审核说明", body.action === "reject") };
}

export function membershipRelinkRequestView(row) {
  return { id: row.mutation_id, miniCustomerId: row.mini_customer_id, memberName: row.member_name, reference: row.reference,
    fromCustomerId: row.from_customer_id, fromCustomerName: row.from_customer_name,
    toCustomerId: row.to_customer_id, toCustomerName: row.to_customer_name, reason: row.reason, status: row.status,
    requestedBy: row.requested_by, requestedAt: row.requested_at,
    reviewedBy: row.reviewed_by ?? null, reviewedAt: row.reviewed_at ?? null, reviewNote: row.review_note || "" };
}

const uniqueCustomer = (customers, id) => {
  const matches = (Array.isArray(customers) ? customers : []).filter(customer => customer?.id === id);
  if (matches.length !== 1) fail(409, "MEMBERSHIP_RELINK_CUSTOMER_UNAVAILABLE", "原客户或目标客户档案已不可用，请刷新后核对");
  return matches[0];
};

/** Callers hold app_state's row lock and recheck actor permissions inside their
 * transaction. No operation here moves orders, point awards, gifts or ledgers. */
export function createMiniMembershipRelinks({ stateId, appId }) {
  async function find(client, mutationId) {
    const { rows: [request] } = await client.query(`SELECT * FROM mini_membership_relink_requests
      WHERE state_id = $1 AND mutation_id = $2 FOR UPDATE`, [stateId, mutationId]);
    return request;
  }

  async function activeMember(client, miniCustomerId) {
    const { rows: [member] } = await client.query(`SELECT m.mini_customer_id, m.name, m.reference, m.customer_id,
      COALESCE(extract(epoch FROM m.reviewed_at)::text, '') AS binding_revision
      FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND m.mini_customer_id = $2 AND c.app_id = $3 AND m.status = 'active' FOR UPDATE OF m`,
    [stateId, miniCustomerId, appId]);
    if (!member) fail(409, "MEMBERSHIP_RELINK_MEMBER_UNAVAILABLE", "会员已注销、未关联或状态发生变化，请刷新后核对");
    return member;
  }

  async function assertTargetFree(client, targetCustomerId) {
    const { rowCount } = await client.query(`SELECT mini_customer_id FROM mini_memberships
      WHERE state_id = $1 AND status = 'active' AND customer_id = $2 FOR UPDATE`, [stateId, targetCustomerId]);
    if (rowCount) fail(409, "MEMBERSHIP_RELINK_TARGET_OCCUPIED", "目标客户档案已关联其他会员，请重新选择");
  }

  async function listActive(client, { customers = [], query = "" } = {}) {
    const search = text(query).toLowerCase();
    if (search.length > 100) fail(400, "MEMBERSHIP_RELINK_INVALID", "搜索内容不能超过 100 个字符");
    const { rows } = await client.query(`SELECT m.mini_customer_id AS id, m.name, m.reference, 'MF' || m.member_serial::text AS "memberNo",
      m.customer_id AS "customerId", m.reviewed_at AS "linkedAt", r.mutation_id AS "pendingRequestId"
      FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      LEFT JOIN mini_membership_relink_requests r ON r.state_id = m.state_id AND r.mini_customer_id = m.mini_customer_id AND r.status = 'pending'
      WHERE m.state_id = $1 AND c.app_id = $2 AND m.status = 'active'
      ORDER BY m.reviewed_at DESC, m.mini_customer_id`, [stateId, appId]);
    const customersById = new Map();
    for (const customer of Array.isArray(customers) ? customers : []) {
      const id = customer?.id;
      if (typeof id !== "string") continue;
      customersById.set(id, customersById.has(id) ? null : customer);
    }
    const matches = rows.flatMap(member => {
      const customer = customersById.get(member.customerId);
      if (search && ![member.memberNo, member.name, member.reference, customer?.name, customer?.phone, customer?.wechat, customer?.douyin]
        .some(value => text(value).toLowerCase().includes(search))) return [];
      return [{ ...member, customerName: text(customer?.name) || "客户档案已不可用", pendingRequestId: member.pendingRequestId ?? null }];
    });
    return limitMemberMatches(matches, search, 50);
  }

  async function list(client) {
    // Always retain the full pending queue. Only completed audit history is bounded.
    const { rows } = await client.query(`SELECT * FROM (
      SELECT * FROM mini_membership_relink_requests WHERE state_id = $1 AND app_id = $2 AND status = 'pending'
      UNION ALL
      (SELECT * FROM mini_membership_relink_requests WHERE state_id = $1 AND app_id = $2 AND status <> 'pending'
        ORDER BY requested_at DESC, mutation_id LIMIT 200)
    ) requests ORDER BY (status = 'pending') DESC, requested_at DESC, mutation_id`, [stateId, appId]);
    return rows.map(membershipRelinkRequestView);
  }

  async function submit(client, input) {
    const { mutationId, miniCustomerId, expectedCustomerId, targetCustomerId, reason } = normalizeMembershipRelinkRequest(input);
    const requestedBy = text(input.requestedBy), requestedById = text(input.requestedById);
    if (!requestedBy || !requestedById) fail(403, "MEMBERSHIP_RELINK_ACTOR_REQUIRED", "请重新登录后提交申请");
    const previous = await find(client, mutationId);
    if (previous) {
      if (previous.app_id !== appId || previous.mini_customer_id !== miniCustomerId || previous.from_customer_id !== expectedCustomerId
        || previous.to_customer_id !== targetCustomerId || previous.reason !== reason || previous.requested_by_id !== requestedById) {
        fail(409, "MEMBERSHIP_RELINK_REQUEST_CONFLICT", "此申请编号已用于另一项改绑，请刷新后重试");
      }
      return { request: membershipRelinkRequestView(previous), idempotent: true };
    }
    const member = await activeMember(client, miniCustomerId);
    if (member.customer_id !== expectedCustomerId) fail(409, "MEMBERSHIP_RELINK_STALE", "会员原绑定已变化，请刷新后重新申请");
    const from = uniqueCustomer(input.customers, expectedCustomerId), to = uniqueCustomer(input.customers, targetCustomerId);
    const pending = await client.query(`SELECT mutation_id FROM mini_membership_relink_requests
      WHERE state_id = $1 AND mini_customer_id = $2 AND status = 'pending' FOR UPDATE`, [stateId, miniCustomerId]);
    if (pending.rowCount) fail(409, "MEMBERSHIP_RELINK_PENDING", "该会员已有待审核改绑申请，请等待审核结果");
    await assertTargetFree(client, targetCustomerId);
    try {
      const { rows: [created] } = await client.query(`INSERT INTO mini_membership_relink_requests
        (state_id, mutation_id, app_id, mini_customer_id, member_name, reference, from_customer_id, from_customer_name,
         to_customer_id, to_customer_name, from_binding_revision, reason, requested_by, requested_by_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [stateId, mutationId, appId, miniCustomerId, text(member.name), text(member.reference), expectedCustomerId, text(from.name),
        targetCustomerId, text(to.name), member.binding_revision, reason, requestedBy, requestedById]);
      return { request: membershipRelinkRequestView(created), idempotent: false };
    } catch (error) {
      if (error?.code === "23505") fail(409, "MEMBERSHIP_RELINK_PENDING", "申请已提交或该会员已有待审核申请，请刷新后核对");
      throw error;
    }
  }

  async function review(client, input) {
    const mutationId = uuid(input.mutationId, "申请编号"), { action, note } = normalizeMembershipRelinkReview(input);
    const reviewedBy = text(input.reviewedBy), reviewedById = text(input.reviewedById);
    if (!reviewedBy || !reviewedById) fail(403, "MEMBERSHIP_RELINK_ACTOR_REQUIRED", "请重新登录后审核");
    const request = await find(client, mutationId);
    if (!request || request.app_id !== appId) fail(404, "MEMBERSHIP_RELINK_NOT_FOUND", "改绑申请不存在，请刷新列表");
    const status = action === "approve" ? "approved" : "rejected";
    if (request.status !== "pending") {
      if (request.status !== status || request.review_note !== note || request.reviewed_by_id !== reviewedById) {
        fail(409, "MEMBERSHIP_RELINK_ALREADY_REVIEWED", "该改绑申请已审核，请刷新列表");
      }
      return { request: membershipRelinkRequestView(request), idempotent: true };
    }
    if (action === "approve") {
      const member = await activeMember(client, request.mini_customer_id);
      if (member.customer_id !== request.from_customer_id || member.binding_revision !== request.from_binding_revision || member.reference !== request.reference) {
        fail(409, "MEMBERSHIP_RELINK_STALE", "原会员绑定已变化，不能通过此申请；请驳回后重新申请");
      }
      uniqueCustomer(input.customers, request.from_customer_id);
      uniqueCustomer(input.customers, request.to_customer_id);
      await assertTargetFree(client, request.to_customer_id);
      try {
        const changed = await client.query(`UPDATE mini_memberships SET customer_id = $3, reviewed_at = now(), reviewed_by = $4
          WHERE state_id = $1 AND mini_customer_id = $2 AND status = 'active' AND customer_id = $5
            AND COALESCE(extract(epoch FROM reviewed_at)::text, '') = $6 AND reference = $7 RETURNING mini_customer_id`,
        [stateId, request.mini_customer_id, request.to_customer_id, reviewedBy, request.from_customer_id, request.from_binding_revision, request.reference]);
        if (changed.rowCount !== 1) fail(409, "MEMBERSHIP_RELINK_STALE", "原绑定已变化，请刷新后核对");
      } catch (error) {
        if (error?.code === "23505") fail(409, "MEMBERSHIP_RELINK_TARGET_OCCUPIED", "目标客户档案已关联其他会员，请刷新后核对");
        throw error;
      }
    }
    const { rows: [updated] } = await client.query(`UPDATE mini_membership_relink_requests
      SET status = $3, reviewed_by = $4, reviewed_by_id = $5, reviewed_at = now(), review_note = $6
      WHERE state_id = $1 AND mutation_id = $2 AND status = 'pending' RETURNING *`,
    [stateId, mutationId, status, reviewedBy, reviewedById, note]);
    if (!updated) fail(409, "MEMBERSHIP_RELINK_ALREADY_REVIEWED", "该改绑申请已审核，请刷新列表");
    return { request: membershipRelinkRequestView(updated), idempotent: false };
  }

  return { listActive, list, submit, review };
}
