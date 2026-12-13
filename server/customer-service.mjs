import { randomUUID } from "node:crypto";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { resolveNewCustomerOrderOwner } from "./new-customer-approval.mjs";
import { selectCustomerServiceOwners } from "./customer-service-selection.mjs";

// Keep customer ownership outside client-editable customer, order and membership records.
const schema = `
  CREATE TABLE IF NOT EXISTS customer_service_owners (
    state_id text NOT NULL, customer_id text NOT NULL,
    owner_id text NOT NULL, owner_name text NOT NULL,
    source text NOT NULL CHECK (source IN ('history','first_order','transfer')),
    order_id text NOT NULL, order_count integer NOT NULL CHECK (order_count > 0),
    tied boolean NOT NULL, bound_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, customer_id)
  );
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
    FOREIGN KEY (state_id, customer_id) REFERENCES customer_service_owners(state_id, customer_id),
    CHECK (from_id <> to_id),
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
    CHECK (status <> 'rejected' OR length(btrim(note)) > 0)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS customer_service_pending
    ON customer_service_requests(state_id, customer_id) WHERE status = 'pending';
  CREATE TABLE IF NOT EXISTS customer_service_initializations (
    state_id text PRIMARY KEY, initialized_at timestamptz NOT NULL DEFAULT now()
  );
`;

const text = value => typeof value === "string" ? value.trim() : "";
const list = rows => Array.isArray(rows) ? rows : [];
const nameOf = person => text(person?.name) || text(person?.username);
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };

async function insertOwners(client, stateId, selection, source) {
  if (!selection.length) return;
  await client.query(`INSERT INTO customer_service_owners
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

// Called inside the locked order transaction, using only the effective server-side
// owner and newly established customer/order links. Later sales are insert-only.
export async function bindFirstCustomerOrders(client, stateId, state, orders) {
  const newLinks = list(orders).filter(order => order?.customerId && order.status !== "cancelled");
  if (!newLinks.length) return;
  // Historical ambiguity (e.g. two employees with the same legacy name) is
  // not a free customer. Only a newly linked first qualifying order may bind.
  const ids = new Set(newLinks.map(order => order.customerId));
  // A backdated new order must not preempt an existing or unresolved link.
  // Only known inactive former owners and cancellations can be skipped.
  for (const order of list(state.orders)) {
    if (!ids.has(order?.customerId) || order.status === "cancelled") continue;
    const owner = resolveNewCustomerOrderOwner(state.personnel, order);
    if (!owner || isPersonnelAccountEnabled(owner)) ids.delete(order.customerId);
  }
  const eligible = newLinks.filter(order => ids.has(order.customerId));
  if (!eligible.length) return;
  const selected = selectCustomerServiceOwners({ ...state, orders: eligible }, "first_order");
  await insertOwners(client, stateId, selected, "first_order");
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
  return {
    id: row.id, customerId: row.customer_id, customerName: row.customer_name,
    fromId: row.from_id, fromName: row.from_name, toId: row.to_id, toName: row.to_name,
    reason: row.reason, status: row.status, createdAt: row.created_at,
    reviewedAt: row.reviewed_at, reviewedBy: row.reviewed_by, note: row.note,
  };
}

async function overview({ client, stateId, people, customers, actor, candidates, canReview }) {
  const { rows } = await client.query(`SELECT customer_id, owner_id, owner_name, source
    FROM customer_service_owners WHERE state_id = $1`, [stateId]);
  const { rows: requests } = await client.query(`SELECT * FROM customer_service_requests
    WHERE state_id=$1 AND ($2::boolean OR from_id=$3)
    ORDER BY (status='pending') DESC, created_at DESC, id`, [stateId, canReview, actor.id]);
  const pending = new Set(requests.filter(row => row.status === "pending").map(row => row.customer_id));
  const bindings = rows.filter(row => customers.get(row.customer_id)).map(row => {
    const isMine = row.owner_id === actor.id;
    return {
      customerId: row.customer_id, ownerId: row.owner_id, source: row.source,
      ownerName: nameOf(people.get(row.owner_id)) || row.owner_name,
      isMine, canApply: isMine && !pending.has(row.customer_id),
    };
  });
  return { bindings, candidates: [...candidates.values()], requests: requests.map(requestView), canReview };
}

async function submit({ client, stateId, customers, actor, candidates }, body) {
  const customerId = requiredId(body.customerId), toId = requiredId(body.toId);
  const reason = validateNote(body.reason, "转交原因");
  const customer = customers.get(customerId);
  if (!customer) fail(409, "客户档案不存在或不唯一，请刷新后核对");
  const { rows: [binding] } = await client.query(`SELECT owner_id FROM customer_service_owners
    WHERE state_id=$1 AND customer_id=$2 FOR UPDATE`, [stateId, customerId]);
  if (binding?.owner_id !== actor.id) fail(403, "只有当前客服可以申请转交客户");
  if (actor.id === toId) fail(400, "请选择其他客服");
  const target = candidates.get(toId);
  if (!target) fail(409, "接收人不可用，请重新选择在职销售或管理员");
  const { rows: [row] } = await client.query(`INSERT INTO customer_service_requests
    (id, state_id, customer_id, customer_name, from_id, from_name, to_id, to_name, reason)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT (state_id,customer_id) WHERE status='pending' DO NOTHING RETURNING *`,
  [randomUUID(), stateId, customerId, text(customer.name), actor.id, nameOf(actor), toId, target.name, reason]);
  if (!row) fail(409, "该客户已有待审批的转交申请");
  return { request: requestView(row) };
}

async function review({ client, stateId, customers, actor, candidates, canReview }, id, body) {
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
    const change = await client.query(`UPDATE customer_service_owners
      SET owner_id=$4, owner_name=$5, source='transfer', bound_at=now()
      WHERE state_id=$1 AND customer_id=$2 AND owner_id=$3`,
    [stateId, request.customer_id, request.from_id, target.id, target.name]);
    if (change.rowCount !== 1) fail(409, "原客服已变更，请刷新后核对");
  }
  const { rows: [row] } = await client.query(`UPDATE customer_service_requests
    SET status=$3, reviewed_at=now(), reviewed_by_id=$4, reviewed_by=$5, note=$6
    WHERE state_id=$1 AND id=$2 RETURNING *`,
  [stateId, id, approve ? "approved" : "rejected", actor.id, nameOf(actor), note]);
  return { request: requestView(row) };
}

export function createCustomerServiceHandler({ pool, stateId, refreshAuth, hasPermission, readBody, sendJson }) {
  const path = "/api/customers/service-owners";
  const reviewPath = /^\/api\/customers\/service-owners\/requests\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/review$/i;
  return async (req, res, url) => {
    if (url.pathname !== path && !url.pathname.startsWith(path + "/")) return false;
    const reply = (status, body) => sendJson(req, res, status, body, { "Cache-Control": "no-store, private" });
    let client;
    try {
      const listing = url.pathname === path && req.method === "GET";
      const submitting = url.pathname === path + "/requests" && req.method === "POST";
      const reviewing = req.method === "POST" && reviewPath.exec(url.pathname);
      if (!listing && !submitting && !reviewing) fail(400, "请选择有效的客服操作");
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
      const { rows: [state] } = await client.query(`SELECT data->'customers' AS customers,
        data->'personnel' AS personnel FROM app_state WHERE id=$1 ${listing ? "FOR SHARE" : "FOR UPDATE"}`, [stateId]);
      if (!state) fail(409, "客户数据不可用");
      const actor = refreshAuth(req, state);
      const customers = byUniqueId(state.customers), people = byUniqueId(state.personnel);
      if (!actor.id || people.get(actor.id) !== actor) fail(403, "当前账号身份不唯一，请联系管理员");
      const candidates = new Map();
      for (const [id, person] of people) {
        if (!person || !isPersonnelAccountEnabled(person)) continue;
        if (person.accessRole !== "admin" && !(person.accessRole === "staff" && hasPermission(person, "orders", "create"))) continue;
        candidates.set(id, { id, name: nameOf(person) });
      }
      const context = { client, stateId, customers, actor, people, candidates, canReview: actor.accessRole === "admin" };
      const result = listing ? await overview(context)
        : submitting ? await submit(context, body) : await review(context, reviewing[1], body);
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
