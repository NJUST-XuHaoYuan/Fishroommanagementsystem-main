import { recordCustomerApproval, SERVICE_NOTICE } from "./customer-approval-notifications.mjs";
import { randomUUID } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { resolveNewCustomerOrderOwner } from "./new-customer-approval.mjs";
import { selectCustomerServiceOwners } from "./customer-service-selection.mjs";
import { orderVouchers, voucherBalances } from "./customer-vouchers.mjs";
import { storedValueSummary } from "./customer-stored-value.mjs";

// Finance adds verification duties without taking away an employee's sales
// permissions. Membership links and customer handoffs use the same eligibility.
export function canServeSalesCustomers(account, hasPermission) {
  if (!account || !isPersonnelAccountEnabled(account)) return false;
  if (account.accessRole === "admin") return true;
  return (account.accessRole === "staff" || account.accessRole === "finance") &&
    hasPermission(account, "orders", "create");
}

// The saved profile is one of the two requirements for a wholesale order exemption.
export function isWholesaleCustomer(customer) {
  return customer?.customerType === "B";
}

// The order form and the locked write must decide from the same two facts.
export function orderExemptFromMembership(customer, source) {
  return source === "批发" && isWholesaleCustomer(customer);
}

// Keep customer ownership outside client-editable customer, order and membership records.
const schema = `
  CREATE TABLE IF NOT EXISTS customer_service_contacts (
    state_id text NOT NULL, personnel_id text NOT NULL,
    wechat_id text NOT NULL CHECK (wechat_id ~ '^[A-Za-z0-9_.-]{1,64}$' AND wechat_id ~ '[A-Za-z0-9]'),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, personnel_id)
  );
  -- Keep a record of who changed a published contact, without logging WeChat IDs.
  CREATE TABLE IF NOT EXISTS customer_service_contact_events (
    state_id text NOT NULL, personnel_id text NOT NULL, operator_id text NOT NULL,
    action text NOT NULL CHECK (action IN ('publish', 'update', 'clear')),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS customer_service_owners (
    state_id text NOT NULL, customer_id text NOT NULL,
    owner_id text NOT NULL, owner_name text NOT NULL,
    source text NOT NULL CHECK (source IN ('history','first_order','transfer','created')),
    order_id text, order_count integer NOT NULL,
    CONSTRAINT customer_service_order_origin CHECK (
      (order_count = 0 AND order_id IS NULL AND source IN ('created','transfer')) OR
      (order_count > 0 AND order_id IS NOT NULL AND source <> 'created')),
    tied boolean NOT NULL, bound_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, customer_id)
  );
  -- Upgrade installations that only supported order-based assignments.
  DO $migration$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='customer_service_owners'::regclass
      AND conname='customer_service_order_origin') THEN
      ALTER TABLE customer_service_owners
        DROP CONSTRAINT customer_service_owners_source_check,
        DROP CONSTRAINT customer_service_owners_order_count_check,
        ALTER COLUMN order_id DROP NOT NULL,
        ADD CHECK (source IN ('history','first_order','transfer','created')),
        ADD CONSTRAINT customer_service_order_origin CHECK (
          (order_count = 0 AND order_id IS NULL AND source IN ('created','transfer')) OR
          (order_count > 0 AND order_id IS NOT NULL AND source <> 'created'));
    END IF;
  END $migration$;
  CREATE TABLE IF NOT EXISTS customer_service_requests (
    id uuid PRIMARY KEY, state_id text NOT NULL,
    customer_id text NOT NULL, customer_name text NOT NULL,
    from_id text NOT NULL, from_name text NOT NULL,
    to_id text NOT NULL, to_name text NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    reviewed_at timestamptz, reviewed_by text, reviewed_by_id text,
    note text NOT NULL DEFAULT '',
    CHECK (from_id <> to_id),
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
    CHECK (status <> 'rejected' OR length(btrim(note)) > 0)
  );
  -- A historical member can have no owner. Keep the FK for every request
  -- made against an existing assignment, without inventing an interim owner.
  DO $migration$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='customer_service_requests'::regclass
      AND conname='customer_service_requests_owner_ref') THEN
      ALTER TABLE customer_service_requests
        DROP CONSTRAINT IF EXISTS customer_service_requests_state_id_customer_id_fkey,
        ADD COLUMN takeover_link_key text,
        ADD COLUMN assigned_customer_id text GENERATED ALWAYS AS
          (CASE WHEN from_id <> '' THEN customer_id END) STORED,
        ADD CONSTRAINT customer_service_requests_owner_ref FOREIGN KEY (state_id, assigned_customer_id)
          REFERENCES customer_service_owners(state_id, customer_id),
        ADD CONSTRAINT customer_service_requests_origin CHECK (from_id <> '' OR takeover_link_key IS NOT NULL);
    END IF;
  END $migration$;
  CREATE UNIQUE INDEX IF NOT EXISTS customer_service_pending
    ON customer_service_requests(state_id, customer_id) WHERE status = 'pending';
  CREATE TABLE IF NOT EXISTS customer_service_initializations (
    state_id text PRIMARY KEY, initialized_at timestamptz NOT NULL DEFAULT now()
  );
`;

const text = value => typeof value === "string" ? value.trim() : "";
const list = rows => Array.isArray(rows) ? rows : [];
const nameOf = person => text(person?.name) || text(person?.username);
const fail = (statusCode, message, code) => { throw Object.assign(new Error(message), { statusCode, code }); };

async function insertOwners(client, stateId, selection, source) {
  if (!selection.length) return;
  return client.query(`INSERT INTO customer_service_owners
      (state_id, customer_id, owner_id, owner_name, source, order_id, order_count, tied)
    SELECT $1, "customerId", "ownerId", "ownerName", $2, "orderId", "orderCount", tied
    FROM jsonb_to_recordset($3::jsonb) AS s("customerId" text, "ownerId" text, "ownerName" text,
      "orderId" text, "orderCount" integer, tied boolean)
    ON CONFLICT (state_id, customer_id) DO NOTHING`, [stateId, source, JSON.stringify(selection)]);
}

// The marker and all initial assignments commit together, even when two servers boot.
// A restart must never turn a newer order into a new historical assignment.
export async function initializeCustomerService(pool, stateId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('fishroom'), hashtext('customer_service_v1'))");
    await client.query(schema);
    const started = await client.query(`INSERT INTO customer_service_initializations(state_id)
      SELECT id FROM app_state WHERE id = $1 ON CONFLICT DO NOTHING RETURNING state_id`, [stateId]);
    if (started.rowCount) {
      const { rows: [state] } = await client.query(`SELECT data->'customers' AS customers,
        data->'personnel' AS personnel, data->'orders' AS orders FROM app_state WHERE id=$1 FOR UPDATE`, [stateId]);
      await insertOwners(client, stateId, selectCustomerServiceOwners(state), "history");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

// Use only the employee from the locked session, never fields on the customer.
export async function bindCreatedCustomers(client, stateId, state, customers, actor) {
  if (!customers.length) return;
  if (!actor?.id || !isPersonnelAccountEnabled(actor) || byUniqueId(state.personnel).get(actor.id) !== actor) {
    fail(403, "无法核对建档人，请重新登录", "CUSTOMER_CREATOR_UNAVAILABLE");
  }
  const selected = customers.map(customer => {
    const customerId = requiredId(customer.id);
    if (customerId !== customer.id) fail(400, "客户档案编号无效");
    return { customerId, ownerId: actor.id, ownerName: nameOf(actor), orderId: null, orderCount: 0, tied: false };
  });
  const inserted = await insertOwners(client, stateId, selected, "created");
  if (inserted.rowCount !== selected.length) fail(409, "客户编号已有归属，请刷新后重试", "CUSTOMER_SERVICE_CHANGED");
}

// Run under the same app_state lock as transfer approval. On a new sale the
// authenticated creator must be the owner. When linking an existing order,
// check its original owner even when an administrator is correcting the link.
export async function ensureCustomerOrderOwner(client, stateId, state, order, body, creator = null) {
  const customerId = text(order.customerId);
  if (!customerId) return;
  const { rows: [binding] } = await client.query(`SELECT owner_id FROM customer_service_owners
    WHERE state_id=$1 AND customer_id=$2 FOR UPDATE`, [stateId, customerId]);
  if (body.expectedServiceOwnerId !== undefined && body.expectedServiceOwnerId !== (binding?.owner_id ?? "")) {
    fail(409, "客户的客服已变更，请刷新后重新选择客户", "CUSTOMER_SERVICE_CHANGED");
  }
  if (creator && binding && creator.id !== binding.owner_id) {
    fail(403, "只有该客户的当前客服可以创建订单", "CUSTOMER_SERVICE_CREATOR_REQUIRED");
  }
  const owner = resolveNewCustomerOrderOwner(state.personnel, order);
  if (!owner?.id || (creator && owner.id !== creator.id) || (binding && binding.owner_id !== owner.id)) {
    fail(409, creator ? "客户订单只能由建单人本人负责" : "原订单负责人与客户的当前客服不一致，无法关联",
      "CUSTOMER_SERVICE_ORDER_MISMATCH");
  }
  if (binding || order.status === "cancelled") return;
  // A missing binding may indicate ambiguous historical data. Backdating a
  // new sale must never turn it into a first order for such an archive.
  const hasPrior = list(state.orders).some(previous => {
    if (text(previous?.customerId) !== customerId || previous.status === "cancelled") return false;
    const person = resolveNewCustomerOrderOwner(state.personnel, previous);
    return !person || isPersonnelAccountEnabled(person);
  });
  const selected = hasPrior ? [] : selectCustomerServiceOwners({ ...state, orders: [order] }, "first_order");
  if (!selected.length) fail(409, "客户历史归属或原订单负责人无法确认，请先核对档案", "CUSTOMER_SERVICE_UNRESOLVED");
  const inserted = await insertOwners(client, stateId, selected, "first_order");
  if (inserted.rowCount !== 1) fail(409, "客户已绑定客服，请刷新后重试", "CUSTOMER_SERVICE_CHANGED");
}

function byUniqueId(rows) {
  const map = new Map();
  for (const row of list(rows)) {
    const id = text(row?.id);
    if (id) map.set(id, map.has(id) ? null : row);
  }
  return map;
}

function requiredId(value) {
  const id = text(value);
  if (!id || id.length > 160 || /[\p{Cc}\p{Cf}]/u.test(id)) fail(400, "请选择有效的客户和接收人");
  return id;
}

function validateNote(value, label, required = true) {
  const note = text(value).replace(/\r\n?/g, "\n");
  if ((value !== undefined && typeof value !== "string") || (required && !note) || [...note].length > 500 ||
      /[\p{Cc}\p{Cf}]/u.test(note.replace(/\n/g, ""))) fail(400, `请填写 500 字以内的${label}`);
  return note;
}

function requestView(row) {
  // The parties are server-authenticated snapshots. All pre-existing
  // requests were initiated by the outgoing owner.
  const takeover = row.takeover_link_key != null;
  return {
    id: row.id, customerId: row.customer_id, customerName: row.customer_name,
    kind: takeover ? "takeover" : "transfer",
    applicantId: takeover ? row.to_id : row.from_id, applicantName: takeover ? row.to_name : row.from_name,
    fromId: row.from_id, fromName: row.from_name, toId: row.to_id, toName: row.to_name,
    reason: row.reason, status: row.status, createdAt: row.created_at,
    reviewedAt: row.reviewed_at, reviewedBy: row.reviewed_by, note: row.note,
  };
}

async function overview({ client, stateId, people, customers, actor, candidates, canReview, linkedMembers, canManagePoints }) {
  const { rows } = await client.query(`SELECT customer_id, owner_id, owner_name, source
    FROM customer_service_owners WHERE state_id = $1`, [stateId]);
  const { rows: requests } = await client.query(`SELECT * FROM customer_service_requests
    WHERE state_id=$1 AND ($2::boolean OR from_id=$3 OR (takeover_link_key IS NOT NULL AND to_id=$3))
    ORDER BY (status='pending') DESC, created_at DESC, id`, [stateId, canReview, actor.id]);
  // Other salespeople need to see that a customer is reserved, not the
  // applicant's identity, reasons, or review history.
  const { rows: pendingRows } = await client.query(`SELECT customer_id FROM customer_service_requests
    WHERE state_id=$1 AND status='pending'`, [stateId]);
  const pending = new Set(pendingRows.map(row => row.customer_id));
  // The customer list needs the complete lookup, including unassigned
  // members. Points access does not grant permission to claim customers.
  const canTakeOver = candidates.has(actor.id);
  const members = canTakeOver || canManagePoints ? await linkedMembers(client) : [];
  const linked = new Set(canTakeOver ? members.map(member => member.id) : []);
  const memberNumbers = members.filter(member => customers.get(member.id) && member.memberNo)
    .map(member => ({ customerId: member.id, memberNo: member.memberNo }));
  const assignments = new Map(rows.map(row => [row.customer_id, row]));
  const bindings = [];
  for (const [customerId, customer] of customers) {
    if (!customer) continue;
    const row = assignments.get(customerId);
    const waiting = pending.has(customerId);
    if (!row && !linked.has(customerId) && !waiting) continue;
    const ownerId = row?.owner_id ?? "";
    const isMine = ownerId === actor.id;
    bindings.push({
      customerId, ownerId, source: row?.source ?? "unassigned",
      ownerName: nameOf(people.get(ownerId)) || row?.owner_name || "",
      isMine, pending: waiting, canApply: isMine && !waiting,
      canTakeOver: !isMine && !waiting && linked.has(customerId),
    });
  }
  const balances = canTakeOver || canManagePoints ? await voucherBalances(client, stateId) : null;
  return { actorId: actor.id, bindings, memberNumbers,
    ...(balances ? { voucherBalances: balances.filter(r => customers.get(r.customerId)) } : {}), candidates: [...candidates.values()], requests: requests.map(requestView), canReview };
}

async function submit({ client, stateId, customers, actor, people, candidates, serviceLinkKey }, body) {
  const customerId = requiredId(body.customerId);
  const takeover = body.kind === "takeover";
  if (!takeover && body.kind !== undefined && body.kind !== "transfer") fail(400, "请选择有效的客服操作");
  const reason = validateNote(body.reason, takeover ? "接手原因" : "转交原因");
  const customer = customers.get(customerId);
  if (!customer) fail(409, "客户档案不存在或不唯一，请刷新后核对");
  const { rows: [binding] } = await client.query(`SELECT owner_id, owner_name FROM customer_service_owners
    WHERE state_id=$1 AND customer_id=$2 FOR UPDATE`, [stateId, customerId]);
  const fromId = binding?.owner_id ?? "";
  const fromName = nameOf(people.get(fromId)) || binding?.owner_name || "";
  let linkKey = null;
  if (takeover) {
    if (!candidates.has(actor.id)) fail(403, "仅有建单权限的在职员工或管理员可申请接手");
    if (Object.hasOwn(body, "toId")) fail(400, "接收人只能是申请人本人");
    if (fromId === actor.id) fail(409, "你已是该客户的专属客服");
    if (body.expectedOwnerId !== fromId) fail(409, "客户的客服已变更，请刷新后重新申请");
    linkKey = await serviceLinkKey(client, customerId);
    if (!linkKey) fail(409, "客户档案尚未绑定本小程序，无法申请接手");
  } else if (fromId !== actor.id) {
    fail(403, "只有当前客服可以申请转交客户");
  }
  const toId = takeover ? actor.id : requiredId(body.toId);
  if (fromId === toId) fail(400, "请选择其他客服");
  const target = candidates.get(toId);
  if (!target) fail(409, "接收人不可用，请选择有建单权限的在职员工或管理员");
  const { rows: [row] } = await client.query(`INSERT INTO customer_service_requests
    (id, state_id, customer_id, customer_name, from_id, from_name, to_id, to_name, reason, takeover_link_key)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (state_id,customer_id) WHERE status='pending' DO NOTHING RETURNING *`,
  [randomUUID(), stateId, customerId, text(customer.name), fromId, fromName, toId, target.name, reason, linkKey]);
  if (!row) fail(409, "该客户已有待审批的转交申请");
  return { request: requestView(row) };
}

async function review({ client, stateId, customers, actor, candidates, canReview, serviceLinkKey }, id, body) {
  if (!canReview) fail(403, "仅管理员可审批客服转交申请");
  if (!["approve", "reject"].includes(body.action)) fail(400, "请选择通过或驳回");
  const approve = body.action === "approve";
  const note = validateNote(body.note, approve ? "审核说明" : "驳回原因", !approve);
  const { rows: [request] } = await client.query(`SELECT * FROM customer_service_requests
    WHERE state_id=$1 AND id=$2 FOR UPDATE`, [stateId, id]);
  if (!request) fail(404, "转交申请不存在");
  if (request.status !== "pending") fail(409, "此申请已处理，请刷新");
  if (approve) {
    const target = candidates.get(request.to_id);
    if (!customers.get(request.customer_id) || !target) fail(409, "客户或接收人已不可用，请驳回后重新申请");
    if (request.takeover_link_key != null && request.takeover_link_key !== await serviceLinkKey(client, request.customer_id)) {
      fail(409, "小程序会员绑定已变化，请驳回后重新申请");
    }
    const change = request.from_id
      ? await client.query(`UPDATE customer_service_owners
          SET owner_id=$4, owner_name=$5, source='transfer', bound_at=now()
          WHERE state_id=$1 AND customer_id=$2 AND owner_id=$3`,
        [stateId, request.customer_id, request.from_id, target.id, target.name])
      : await insertOwners(client, stateId, [{ customerId: request.customer_id, ownerId: target.id,
          ownerName: target.name, orderId: null, orderCount: 0, tied: false }], "transfer");
    if (change.rowCount !== 1) fail(409, "原客服已变更，请刷新后核对");
  }
  const { rows: [row] } = await client.query(`UPDATE customer_service_requests
    SET status=$3, reviewed_at=now(), reviewed_by_id=$4, reviewed_by=$5, note=$6
    WHERE state_id=$1 AND id=$2 RETURNING *`,
  [stateId, id, approve ? "approved" : "rejected", actor.id, nameOf(actor), note]);
  return { request: requestView(row) };
}

// Only explicitly published service IDs may be shared. The personnel record's
// internal contact field is never a default here, even for administrators.
async function serviceContact(client, stateId, actorId, personnelId, body) {
  const { rows } = await client.query(`SELECT wechat_id FROM customer_service_contacts
    WHERE state_id=$1 AND personnel_id=$2`, [stateId, personnelId]);
  const current = rows[0]?.wechat_id ?? "";
  if (body === undefined) return current;
  if (typeof body.serviceWechatId !== "string") fail(400, "请填写有效的客服微信号");
  const id = body.serviceWechatId.trim();
  if (current === id) return id;
  if (body.expectedServiceWechatId !== undefined && body.expectedServiceWechatId !== current) {
    fail(409, "客服微信号已变化，请刷新后重新核对");
  }
  if (!id) {
    await client.query("DELETE FROM customer_service_contacts WHERE state_id=$1 AND personnel_id=$2", [stateId, personnelId]);
  } else {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id) || !/[A-Za-z0-9]/.test(id)) fail(400, "请填写有效的客服微信号");
    await client.query(`INSERT INTO customer_service_contacts (state_id, personnel_id, wechat_id)
      VALUES ($1, $2, $3) ON CONFLICT (state_id, personnel_id) DO UPDATE
      SET wechat_id=EXCLUDED.wechat_id, updated_at=now()`, [stateId, personnelId, id]);
  }
  await client.query(`INSERT INTO customer_service_contact_events (state_id, personnel_id, operator_id, action)
    VALUES ($1, $2, $3, $4)`, [stateId, personnelId, actorId, !id ? "clear" : current ? "update" : "publish"]);
  return id;
}

async function manageServiceContacts(client, stateId, actor, people, hasPermission, body) {
  if (actor.accessRole !== "admin") fail(403, "仅管理员可以管理客服微信号");
  const { rows } = await client.query(
    "SELECT DISTINCT owner_id FROM customer_service_owners WHERE state_id=$1", [stateId]);
  const assigned = new Set(rows.map(row => row.owner_id));
  const eligible = [...people.values()].filter(person => person && isPersonnelAccountEnabled(person)
    && (assigned.has(person.id) || canServeSalesCustomers(person, hasPermission)));
  if (!body) {
    const result = await client.query(
      "SELECT personnel_id, wechat_id FROM customer_service_contacts WHERE state_id=$1", [stateId]);
    const ids = new Map(result.rows.map(row => [row.personnel_id, row.wechat_id]));
    return { contacts: eligible.map(person => ({
      personnelId: person.id, name: nameOf(person), serviceWechatId: ids.get(person.id) ?? "",
    })) };
  }
  if (Object.keys(body).length !== 3 || typeof body.expectedServiceWechatId !== "string"
    || typeof body.personnelId !== "string" || typeof body.serviceWechatId !== "string") fail(400, "请核对客服和微信号");
  if (!eligible.some(person => person.id === body.personnelId)) fail(409, "客服已变更或停用，请重新选择");
  const serviceWechatId = await serviceContact(client, stateId, actor.id, body.personnelId, body);
  return { personnelId: body.personnelId, serviceWechatId };
}

// Resolve the live session, approved membership, current owner and enabled
// account in one snapshot. Do not expose employee or customer identifiers.
export async function miniServiceContact(pool, stateId, appId, session) {
  const { rows } = await pool.query(`
    WITH contact AS MATERIALIZED (
      SELECT m.customer_id, o.owner_id, w.wechat_id
      FROM mini_customer_sessions s
      JOIN mini_customers c ON c.id=s.customer_id
      JOIN mini_memberships m ON m.mini_customer_id=c.id
      JOIN customer_service_owners o ON o.state_id=m.state_id AND o.customer_id=m.customer_id
      LEFT JOIN customer_service_contacts w ON w.state_id=o.state_id AND w.personnel_id=o.owner_id
      WHERE m.state_id=$1 AND c.app_id=$2 AND c.id=$3 AND m.status='active'
        AND s.token_hash=$4 AND s.expires_at>now()
    )
    SELECT contact.wechat_id, person->'name' AS name, person->>'username' AS username, person->'accountEnabled' AS "accountEnabled",
      person->>'employmentStatus' AS "employmentStatus", person->>'resignedAt' AS "resignedAt"
    FROM contact JOIN app_state a ON a.id=$1
    CROSS JOIN LATERAL jsonb_to_record(a.data) AS fields(personnel jsonb, customers jsonb)
    CROSS JOIN LATERAL jsonb_array_elements(fields.personnel) person
    WHERE person->>'id'=contact.owner_id AND 1=(
      SELECT count(*) FROM jsonb_array_elements(fields.customers) customer
      WHERE customer->>'id'=contact.customer_id
    ) LIMIT 2`, [stateId, appId, session.id, session.tokenHash]);
  const owner = rows.length === 1 && isPersonnelAccountEnabled(rows[0]) ? rows[0] : null;
  // Never substitute a login, private contact or historical assignment name.
  return { serviceName: text(owner?.name), serviceWechatId: owner?.wechat_id ?? "" };
}

// Membership lookup, point management and stored value have separate permissions.
// Omit restricted fields, and reserve null for an authorized, absent account.
async function customerAccountSummary({ client, stateId, actor, hasPermission, linkedMembers, readPoints }, customerId, bound) {
  const summary = { customerId };
  const canReadPoints = hasPermission(actor, "customers", "update");
  if (canReadPoints || canServeSalesCustomers(actor, hasPermission)) {
    const [member] = bound ? await linkedMembers(client, customerId) : [];
    if (bound && (member?.id !== customerId || !member.memberNo)) fail(409, "会员关联已变化，请重新查看");
    summary.memberNo = member?.memberNo ?? null;
    const [balance] = await voucherBalances(client, stateId, customerId);
    summary.vouchers = { count: balance?.count ?? 0, total: balance?.total ?? 0 };
  }
  if (canReadPoints) {
    summary.points = bound ? (await readPoints(client, [customerId])).get(customerId).points : null;
  }
  if (canReadPoints || hasPermission(actor, "finance", "update")) {
    summary.storedValue = await storedValueSummary(client, stateId, customerId);
  }
  return summary;
}

export function createCustomerServiceHandler({ pool, stateId, refreshAuth, hasPermission, readBody, sendJson, isBoundForOrder, linkedMembers, readPoints, serviceLinkKey }) {
  const path = "/api/customers/service-owners";
  const reviewPath = /^\/api\/customers\/service-owners\/requests\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/review$/i;
  return async (req, res, url) => {
    const personal = url.pathname === "/api/personnel/service-wechat";
    const contacts = url.pathname === path + "/contacts";
    if (!personal && url.pathname !== path && !url.pathname.startsWith(path + "/")) return false;
    const reply = (status, body) => sendJson(req, res, status, body, { "Cache-Control": "no-store, private" });
    let client;
    try {
      if (personal && (url.search || !["GET", "POST"].includes(req.method))) fail(400, "客服微信号仅支持本人查看或修改");
      if (contacts && (url.search || !["GET", "POST"].includes(req.method))) fail(400, "请选择有效的客服操作");
      const listing = (personal || contacts || url.pathname === path) && req.method === "GET";
      const includeAccount = url.searchParams.get("include") === "account";
      const includeVouchers = url.searchParams.get("include") === "vouchers";
      const orderSource = url.searchParams.get("orderSource");
      if (orderSource !== null && (orderSource !== "批发" || !listing || url.pathname !== path || includeAccount ||
          url.searchParams.getAll("orderSource").length !== 1 || url.searchParams.getAll("customerId").length !== 1)) {
        fail(400, "请选择一个客户档案核对批发订单");
      }
      if (url.searchParams.has("include") && (!listing || !(includeAccount || includeVouchers) ||
          url.searchParams.getAll("include").length !== 1 || url.searchParams.getAll("customerId").length !== 1)) {
        fail(400, "请选择一个客户档案查看账户信息");
      }
      const submitting = url.pathname === path + "/requests" && req.method === "POST";
      const reviewing = req.method === "POST" && reviewPath.exec(url.pathname);
      if (!personal && !contacts && !listing && !submitting && !reviewing) fail(400, "请选择有效的客服操作");
      let body;
      if (!listing) {
        if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) fail(415, "请使用 JSON 格式提交");
        const input = await readBody(req, 8192);
        try { body = JSON.parse(input); } catch { fail(400, "申请格式错误"); }
        if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "申请格式错误");
      }
      client = await pool.connect();
      await client.query("BEGIN");
      // Same lock order as order creation and customer edits. Recheck auth and
      // target eligibility after waiting for concurrent personnel changes.
      const { rows: [state] } = await client.query(personal || contacts
        ? `SELECT data->'personnel' AS personnel FROM app_state WHERE id=$1 ${listing ? "FOR SHARE" : "FOR UPDATE"}`
        : `SELECT data->'customers' AS customers, data->'personnel' AS personnel FROM app_state
           WHERE id=$1 ${listing ? "FOR SHARE" : "FOR UPDATE"}`, [stateId]);
      if (!state) fail(409, "客户数据不可用");
      const actor = refreshAuth(req, state);
      const customers = byUniqueId(state.customers), people = byUniqueId(state.personnel);
      if (!actor.id || people.get(actor.id) !== actor) fail(403, "当前账号身份不唯一，请联系管理员");
      if (personal || contacts) {
        if (personal && body && Object.keys(body).some(key => !["serviceWechatId", "expectedServiceWechatId"].includes(key))) {
          fail(400, "请只提交本人的客服微信号");
        }
        const result = personal
          ? { serviceWechatId: await serviceContact(client, stateId, actor.id, actor.id, body) }
          : await manageServiceContacts(client, stateId, actor, people, hasPermission, body);
        await client.query("COMMIT");
        reply(200, { ok: true, ...result });
        return true;
      }
      if (listing && url.searchParams.has("customerId")) {
        // Order forms only need the selected customer's assignment. Do not
        // include transfer reasons, candidates or unrelated customer records.
        const customerId = requiredId(url.searchParams.get("customerId"));
        const customer = customers.get(customerId);
        if (!customer || ((includeAccount || includeVouchers || orderSource) && customer.id !== customerId)) fail(409, "客户档案不存在或不唯一，请重新选择");
        const { rows } = await client.query(`SELECT owner_id, owner_name FROM customer_service_owners
          WHERE state_id=$1 AND customer_id=$2`, [stateId, customerId]);
        const bindings = rows.map(row => ({ customerId, ownerId: row.owner_id,
          ownerName: nameOf(people.get(row.owner_id)) || row.owner_name, isMine: row.owner_id === actor.id }));
        // Skip membership entirely for an exempt order. Never claim the customer
        // has a membership, and keep ordinary account lookups unchanged.
        const wholesaleProfile = isWholesaleCustomer(customer);
        const exempt = orderExemptFromMembership(customer, orderSource);
        const miniProgramBound = exempt ? undefined : await isBoundForOrder(client, customerId);
        const vouchers = includeVouchers && canServeSalesCustomers(actor, hasPermission) && (!bindings.length || bindings[0].isMine)
          ? await orderVouchers(client, stateId, customerId) : undefined;
        const accountSummary = includeAccount ? await customerAccountSummary(
          { client, stateId, actor, hasPermission, linkedMembers, readPoints }, customerId, miniProgramBound,
        ) : null;
        await client.query("COMMIT");
        reply(200, { ok: true, bindings,
          ...(orderSource ? { orderCustomerId: customerId } : {}),
          ...(orderSource || wholesaleProfile ? { isWholesaleCustomer: wholesaleProfile } : {}),
          ...(!exempt ? { miniProgramBound } : {}),
          ...(accountSummary ? { accountSummary } : {}),
          ...(vouchers ? { vouchers } : {}) });
        return true;
      }
      const candidates = new Map();
      for (const [id, person] of people) {
        if (!canServeSalesCustomers(person, hasPermission)) continue;
        candidates.set(id, { id, name: nameOf(person) });
      }
      const context = { client, stateId, customers, actor, people, candidates, linkedMembers, serviceLinkKey,
        canManagePoints: hasPermission(actor, "customers", "update"), canReview: actor.accessRole === "admin" };
      const result = listing ? await overview(context)
        : submitting ? await submit(context, body) : await review(context, reviewing[1], body);
      if (!listing) await recordCustomerApproval(client, stateId, state.personnel, SERVICE_NOTICE, result.request.id);
      await client.query("COMMIT");
      reply(200, { ok: true, ...result });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => {});
      const status = error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 503;
      if (status >= 500) console.error("[customer-service]", error.code || error.name);
      reply(status, { ok: false, error: status >= 500 ? "客服信息暂时不可用，请刷新重试" : error.message });
    } finally { client?.release(); }
    return true;
  };
}
