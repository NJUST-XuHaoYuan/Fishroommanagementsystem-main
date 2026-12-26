import { createHash } from "node:crypto";
import { assertOrderBusinessMutationOwner } from "./order-mutation-ownership.mjs";
import { isStoredValuePayment } from "./order-completion-finance.mjs";
import { isPlatformOrderSource, isPlatformPaymentChannel } from "./order-source-rules.mjs";
import { registeredOrderCashSummary, validateShippingReceipt } from "./shipping-settlement.mjs";

// The append-only ledger remains the sole source of approved balances, including
// for the Mini Program. Pending requests never become available funds.
export const MAX_BALANCE_FEN = 9_999_999_999;
export const STORED_VALUE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS customer_stored_value_entries (
    state_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    enabled BOOLEAN NOT NULL,
    balance_fen BIGINT NOT NULL CHECK (balance_fen BETWEEN 0 AND ${MAX_BALANCE_FEN}),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
    changed_by TEXT NOT NULL,
    changed_by_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (state_id, customer_id, version),
    CHECK (enabled OR balance_fen = 0)
  );
  CREATE TABLE IF NOT EXISTS customer_stored_value_requests (
    state_id TEXT NOT NULL,
    id UUID NOT NULL,
    customer_id TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('open','recharge','deduct','close','order')),
    amount_fen BIGINT NOT NULL CHECK (amount_fen BETWEEN 0 AND ${MAX_BALANCE_FEN}),
    expected_version INTEGER NOT NULL CHECK (expected_version >= 0),
    before_fen BIGINT NOT NULL CHECK (before_fen BETWEEN 0 AND ${MAX_BALANCE_FEN}),
    after_fen BIGINT NOT NULL CHECK (after_fen BETWEEN 0 AND ${MAX_BALANCE_FEN}),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
    order_id TEXT,
    order_no TEXT,
    snapshot TEXT,
    requested_by TEXT NOT NULL,
    requested_by_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    reviewed_by TEXT,
    reviewed_by_id TEXT,
    review_note TEXT,
    reviewed_at TIMESTAMPTZ,
    PRIMARY KEY (state_id, id),
    CHECK ((kind = 'order') = (order_id IS NOT NULL AND snapshot IS NOT NULL)),
    CHECK (kind IN ('open','close') OR amount_fen > 0),
    CHECK (kind <> 'close' OR (amount_fen = 0 AND before_fen = 0)),
    CHECK (after_fen = before_fen + CASE WHEN kind IN ('recharge','open') THEN amount_fen ELSE -amount_fen END),
    CHECK ((status = 'pending') = (reviewed_by_id IS NULL)),
    CHECK (requested_by_id <> reviewed_by_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS stored_value_pending_customer
    ON customer_stored_value_requests (state_id, customer_id) WHERE status = 'pending';
  CREATE UNIQUE INDEX IF NOT EXISTS stored_value_pending_order
    ON customer_stored_value_requests (state_id, order_id) WHERE status = 'pending' AND order_id IS NOT NULL;
  ALTER TABLE customer_stored_value_entries ADD COLUMN IF NOT EXISTS request_id UUID;
  CREATE UNIQUE INDEX IF NOT EXISTS stored_value_applied_once
    ON customer_stored_value_entries (state_id, request_id) WHERE request_id IS NOT NULL;
`;

const base = "/api/customers/stored-value";
const cashier = "/api/orders/stored-value";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const invalidText = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const validId = id => typeof id === "string" && id && id === id.trim() && id.length <= 128 && !invalidText.test(id);

function fail(statusCode, message, code = "STORED_VALUE_INVALID") {
  throw Object.assign(new Error(message), { statusCode, code });
}
const conflict = (message = "储值或订单信息已变化，请刷新后重新核对") => fail(409, message, "STORED_VALUE_CONFLICT");
const forbidden = () => fail(403, "当前账号没有此储值操作权限", "PERMISSION_FORBIDDEN");

function checkKeys(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key))) {
    fail(400, "储值请求格式不正确");
  }
}
function description(value, required) {
  if (typeof value !== "string" || (required && !value.trim()) || [...value.trim()].length > 120 || invalidText.test(value)) {
    fail(400, "请填写 120 字以内的说明");
  }
  return value.trim();
}
function application(body, order) {
  checkKeys(body, ["mutationId", "customerId", "expectedVersion", "amountFen", ...(order ? ["orderId", "snapshot"] : ["kind", "reason"])]);
  const { mutationId, customerId, expectedVersion, amountFen, orderId, snapshot } = body;
  const kind = order ? "order" : body.kind;
  if (!validId(mutationId) || !uuid.test(mutationId) || !validId(customerId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= 2147483647 ||
      (order ? !validId(orderId) || typeof snapshot !== "string" || !/^[a-f0-9]{64}$/.test(snapshot)
        : !["open", "recharge", "deduct", "close"].includes(kind))) fail(400, "请核对储值申请信息");
  if (!Number.isSafeInteger(amountFen) || amountFen < 0 || amountFen > MAX_BALANCE_FEN ||
      (kind === "close" ? amountFen !== 0 : kind !== "open" && !amountFen)) fail(400, "请核对本次变动金额");
  return { id: mutationId.toLowerCase(), customerId, expectedVersion, amountFen, kind, orderId, snapshot,
    reason: order ? "订单储值抵扣" : description(body.reason, true) };
}
function decision(body) {
  checkKeys(body, ["action", "note"]);
  if (!["approve", "reject"].includes(body.action)) fail(400, "请确认审批操作");
  return { approve: body.action === "approve", note: description(body.note === undefined ? "" : body.note, body.action === "reject") };
}

export async function hasStoredValueHistory(client, stateId, ids) {
  if (!ids.length) return false;
  const result = await client.query(`SELECT 1 FROM customer_stored_value_entries
    WHERE state_id=$1 AND customer_id=ANY($2::text[])
    UNION ALL SELECT 1 FROM customer_stored_value_requests
    WHERE state_id=$1 AND customer_id=ANY($2::text[]) LIMIT 1`, [stateId, ids]);
  return result.rowCount > 0;
}

export async function assertNoPendingStoredValueOrder(client, stateId, orderId) {
  const { rowCount } = await client.query(`SELECT 1 FROM customer_stored_value_requests
    WHERE state_id=$1 AND order_id=$2 AND status='pending'`, [stateId, orderId]);
  if (rowCount) conflict("此订单有待审批的储值抵扣，请先驳回申请再删除订单");
}

async function accounts(client, stateId, customerId = null) {
  const { rows } = await client.query(`SELECT DISTINCT ON (customer_id)
      customer_id AS "customerId", version, enabled, balance_fen AS "balanceFen"
    FROM customer_stored_value_entries WHERE state_id=$1 AND ($2::text IS NULL OR customer_id=$2)
    ORDER BY customer_id, version DESC`, [stateId, customerId]);
  return rows.map(row => ({ ...row, balanceFen: Number(row.balanceFen) }));
}

export async function storedValueSummary(client, stateId, customerId) {
  if (!validId(customerId)) fail(400, "请选择有效的客户档案");
  const [account] = await accounts(client, stateId, customerId);
  return account?.enabled ? { enabled: true, balanceFen: account.balanceFen } : { enabled: false, balanceFen: null };
}

function publicRequest(row, actor) {
  const own = row.requested_by_id === actor.id;
  const details = own || actor.accessRole === "admin";
  return {
    id: row.id, kind: row.kind, customerId: row.customer_id, customerName: row.customer_name,
    amountFen: Number(row.amount_fen), beforeFen: Number(row.before_fen), afterFen: Number(row.after_fen),
    status: row.status, own, requestedBy: row.requested_by, createdAt: row.created_at,
    reviewedAt: row.reviewed_at, reviewedBy: row.reviewed_by,
    reason: details ? row.reason : "", reviewNote: details ? row.review_note : null,
    orderId: details ? row.order_id : null, orderNo: details ? row.order_no : null,
  };
}

function customer(state, id) {
  const matches = (state.customers ?? []).filter(item => String(item?.id ?? "").trim() === id);
  if (!matches.length) fail(404, "找不到客户档案，请刷新后重试", "STORED_VALUE_CUSTOMER_NOT_FOUND");
  if (matches.length !== 1 || matches[0].id !== id || typeof matches[0].name !== "string" || !matches[0].name.trim()) {
    fail(409, "客户档案编号异常，请先核对档案", "STORED_VALUE_CUSTOMER_AMBIGUOUS");
  }
  return matches[0];
}

function resultingBalance(account, { kind, amountFen, expectedVersion }) {
  if ((account?.version ?? 0) !== expectedVersion) conflict();
  if (kind === "open" ? account?.enabled : !account?.enabled) conflict("储值会员状态已变化，请刷新后重试");
  const beforeFen = account?.balanceFen ?? 0;
  if (kind === "close" && beforeFen) fail(409, "仍有余额，不能取消储值会员", "STORED_VALUE_NOT_EMPTY");
  const afterFen = beforeFen + (["open", "recharge"].includes(kind) ? amountFen : -amountFen);
  if (afterFen < 0) conflict("储值余额不足");
  if (afterFen > MAX_BALANCE_FEN) conflict("超出储值余额上限");
  return { beforeFen, afterFen };
}

function orderQuote(order, state, account, amountDue, pending) {
  const shipments = (state.shipments ?? []).filter(item => item.orderId === order.id);
  const cash = registeredOrderCashSummary(order);
  const due = Math.round(amountDue(order, shipments) * 100);
  const outstandingFen = Math.max(0, due - Math.round(cash.netRecorded * 100));
  let blockedReason = "";
  if (!["pending", "shipped"].includes(order.status)) blockedReason = "当前订单状态不能抵扣";
  else if (isPlatformOrderSource(order.source) || isPlatformPaymentChannel(order.paymentChannel)) blockedReason = "平台订单请通过平台结算";
  else if (pending) blockedReason = "已有储值申请待审批";
  else if (!account?.enabled) blockedReason = "该客户未开通储值";
  else if (cash.invalidRecordCount || cash.netRecorded < 0 || !Number.isSafeInteger(outstandingFen)) blockedReason = "订单金额异常，请先核对";
  else if (cash.pendingReceiptCount || cash.pendingProofCount || cash.pendingRefundCount) blockedReason = "请先核验待处理的收退款和付款凭证";
  else if (!outstandingFen) blockedReason = "订单已结清";
  else if (!account.balanceFen) blockedReason = "储值余额不足";
  return {
    orderId: order.id, orderNo: order.orderNo || order.id, customerId: order.customerId,
    customerName: customer(state, order.customerId).name,
    account: account?.enabled ? { enabled: true, version: account.version, balanceFen: account.balanceFen } : null,
    outstandingFen, maxFen: blockedReason ? 0 : Math.min(account.balanceFen, outstandingFen),
    pending, blockedReason, storedValuePaymentIds: (order.payments ?? []).filter(isStoredValuePayment).map(p => p.id),
    snapshot: createHash("sha256").update(JSON.stringify([order, shipments, due])).digest("hex"),
  };
}

function validateDebit(quote, input) {
  if (quote.customerId !== input.customerId || quote.snapshot !== input.snapshot) conflict("订单已变化，请重新核对后提交");
  if (quote.blockedReason || input.amountFen > quote.maxFen) conflict(quote.blockedReason || "抵扣金额超过订单待收或可用余额");
}

export function createStoredValueHandler({
  pool, stateId, hasPermission, refreshAuth, readJson, sendJson, resolveOrder, amountDue, commitOrderPayment, nowInChina,
}) {
  const canManage = actor => hasPermission(actor, "finance", "update") || hasPermission(actor, "customers", "update");
  const canOrder = actor => hasPermission(actor, "orders", "update");
  const canReview = actor => actor.accessRole === "admin";

  function ownedOrder(state, actor, orderId) {
    if (!canOrder(actor)) forbidden();
    const { order } = resolveOrder({ auth: { account: actor } }, state, orderId);
    if (order.id !== orderId) conflict("订单编号异常，请先核对订单");
    assertOrderBusinessMutationOwner(state, order, actor);
    if (!validId(order.customerId)) conflict("请先关联客户档案");
    return order;
  }

  async function overview(client, actor) {
    const { rows } = await client.query(`SELECT * FROM customer_stored_value_requests
        WHERE state_id=$1 AND status='pending'
      UNION ALL (SELECT * FROM customer_stored_value_requests
        WHERE state_id=$1 AND status<>'pending' AND ($2 OR requested_by_id=$3)
        ORDER BY reviewed_at DESC LIMIT 50)
      ORDER BY created_at DESC`, [stateId, canReview(actor), actor.id]);
    return { canManage: canManage(actor), canReview: canReview(actor), accounts: await accounts(client, stateId),
      requests: rows.map(row => publicRequest(row, actor)) };
  }

  async function preview(client, state, actor, orderId) {
    const order = ownedOrder(state, actor, orderId);
    const [account] = await accounts(client, stateId, order.customerId);
    const { rowCount } = await client.query(`SELECT 1 FROM customer_stored_value_requests
      WHERE state_id=$1 AND status='pending' AND (customer_id=$2 OR order_id=$3)`, [stateId, order.customerId, orderId]);
    return orderQuote(order, state, account, amountDue, rowCount > 0);
  }

  async function submit(client, state, actor, input) {
    const { id, customerId, kind, amountFen, expectedVersion, reason, orderId, snapshot } = input;
    const order = orderId ? ownedOrder(state, actor, orderId) : null;
    if (order && order.customerId !== customerId) conflict();
    const { rows: [prev] } = await client.query("SELECT * FROM customer_stored_value_requests WHERE state_id=$1 AND id=$2", [stateId, id]);
    if (prev) {
      if (prev.requested_by_id !== actor.id || prev.customer_id !== customerId || prev.kind !== kind ||
          Number(prev.amount_fen) !== amountFen || prev.expected_version !== expectedVersion || prev.reason !== reason ||
          prev.order_id !== (orderId ?? null) || prev.snapshot !== (snapshot ?? null)) conflict("申请编号已使用，请刷新后重新核对");
      return { request: publicRequest(prev, actor) };
    }
    const archive = customer(state, customerId);
    const [current] = await accounts(client, stateId, customerId);
    const { beforeFen, afterFen } = resultingBalance(current, input);
    if (order) {
      validateDebit(orderQuote(order, state, current, amountDue, false), input);
      validateShippingReceipt(order, state.shipments, amountFen / 100);
    }
    const { rows: [row] } = await client.query(`INSERT INTO customer_stored_value_requests
      (state_id,id,customer_id,customer_name,kind,amount_fen,expected_version,before_fen,after_fen,reason,
       requested_by,requested_by_id,order_id,order_no,snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING RETURNING *`,
    [stateId, id, customerId, archive.name ?? "", kind, amountFen, expectedVersion, beforeFen, afterFen, reason,
      actor.username, actor.id, orderId, order && (order.orderNo || order.id), snapshot]);
    if (!row) conflict("该客户或订单已有待审批的储值申请，请先完成审批");
    return { request: publicRequest(row, actor) };
  }

  async function approve(client, state, req, actor, row) {
    const matches = (state.personnel ?? []).filter(p => p.id === row.requested_by_id || p.username === row.requested_by);
    const requester = matches[0];
    if (matches.length !== 1 || requester.id !== row.requested_by_id || requester.username !== row.requested_by ||
        !(row.kind === "order" ? canOrder(requester) : canManage(requester))) conflict("申请人权限已变化，请驳回后重新申请");
    const input = { customerId: row.customer_id, kind: row.kind, amountFen: Number(row.amount_fen),
      expectedVersion: row.expected_version, snapshot: row.snapshot };
    const archive = customer(state, input.customerId);
    if ((archive.name ?? "") !== row.customer_name) conflict("客户名称已变化，请驳回后重新核对");
    const [current] = await accounts(client, stateId, input.customerId);
    const { beforeFen, afterFen } = resultingBalance(current, input);
    if (beforeFen !== Number(row.before_fen) || afterFen !== Number(row.after_fen)) conflict();

    if (row.kind === "order") {
      const order = ownedOrder(state, requester, row.order_id);
      resolveOrder(req, state, row.order_id);
      if (order.customerId !== row.customer_id) conflict();
      validateDebit(orderQuote(order, state, current, amountDue, false), input);
      const time = nowInChina();
      const amount = input.amountFen / 100;
      const allocation = validateShippingReceipt(order, state.shipments, amount);
      const payment = {
        id: "sv_" + row.id, type: "balance", amount, time,
        channel: "stored_value", paymentMethodId: "stored_value", paymentMethodName: "储值抵扣",
        account: "会员储值余额", recordSource: "stored_value", storedValueRequestId: row.id,
        verificationStatus: "verified", verifiedAt: time, verifiedBy: actor.username, recordedBy: row.requested_by,
        proof: [], notes: row.reason, ...(allocation ? { shippingAmount: allocation.shippingAmount } : {}),
      };
      if ((order.payments ?? []).some(p => p.id === payment.id)) conflict("此笔抵扣已登记，请核对订单");
      await commitOrderPayment(client, state, req, order, payment);
    }

    const { rowCount } = await client.query(`INSERT INTO customer_stored_value_entries
      (state_id,customer_id,version,enabled,balance_fen,reason,changed_by,changed_by_id,request_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
    [stateId, input.customerId, input.expectedVersion + 1, row.kind !== "close", afterFen, row.reason, actor.username, actor.id, row.id]);
    if (!rowCount) conflict();
  }

  async function review(client, state, req, actor, id, input) {
    const { rows: [row] } = await client.query("SELECT * FROM customer_stored_value_requests WHERE state_id=$1 AND id=$2 FOR UPDATE", [stateId, id]);
    if (!row) fail(404, "找不到储值申请", "STORED_VALUE_REQUEST_NOT_FOUND");
    if (row.requested_by_id === actor.id || row.requested_by === actor.username) fail(403, "不能审批本人申请，请由另一位管理员审批", "PERMISSION_FORBIDDEN");
    if (row.status !== "pending") conflict("申请已处理，请刷新审批列表");
    if (input.approve) await approve(client, state, req, actor, row);
    const { rows: [updated] } = await client.query(`UPDATE customer_stored_value_requests
      SET status=$3, reviewed_by=$4, reviewed_by_id=$5, reviewed_at=clock_timestamp(), review_note=$6
      WHERE state_id=$1 AND id=$2 AND status='pending' RETURNING *`,
    [stateId, id, input.approve ? "approved" : "rejected", actor.username, actor.id, input.note]);
    if (!updated) conflict();
    return { request: publicRequest(updated, actor) };
  }

  return async function handleStoredValue(req, res, url) {
    const path = url.pathname;
    const reviewId = path.match(/^\/api\/customers\/stored-value\/requests\/([^/]+)\/review$/)?.[1];
    if (![base, base + "/requests", cashier].includes(path) && !reviewId) return false;
    const reply = (status, data) => sendJson(req, res, status, data, { "Cache-Control": "no-store, private" });
    const write = req.method === "POST";
    const order = path === cashier;
    const allowed = reviewId ? canReview : order ? canOrder : canManage;
    let client;
    try {
      if (write && path === base) fail(410, "储值变更需审批，请刷新页面后提交申请", "STORED_VALUE_APPROVAL_REQUIRED");
      if (!write && (req.method !== "GET" || (!order && path !== base))) fail(405, "不支持此操作", "METHOD_NOT_ALLOWED");
      if (!allowed(req.auth.account)) forbidden();
      const orderId = url.searchParams.get("orderId");
      if ((order && !write ? !validId(orderId) || [...url.searchParams].length !== 1 : url.search) || (reviewId && !uuid.test(reviewId))) {
        fail(400, "储值请求格式不正确");
      }
      const input = !write ? null : reviewId ? decision(await readJson(req)) : application(await readJson(req), order);
      client = await pool.connect();
      await client.query("BEGIN");
      // Always lock the archive before requests. This also serializes the first
      // activation, order payments, archive deletion and permission changes.
      // A quote only needs the matching orders (including duplicates for the
      // ambiguity check) and their shipments, never the full sales history.
      const fields = reviewId && input.approve ? "data" : [
        "data->'personnel' AS personnel", (order || write) && "data->'customers' AS customers",
        order && `data->'sites' AS sites,
          (SELECT jsonb_agg(o) FROM jsonb_array_elements(data->'orders') o WHERE btrim(o->>'id')=$2) AS orders,
          (SELECT jsonb_agg(s) FROM jsonb_array_elements(data->'shipments') s WHERE s->>'orderId'=$2) AS shipments`,
      ].filter(Boolean).join(", ");
      const params = order ? [stateId, orderId ?? input.orderId] : [stateId];
      const { rows: [locked] } = await client.query(`SELECT ${fields} FROM app_state WHERE id=$1 FOR ${write ? "UPDATE" : "SHARE"}`, params);
      const state = locked?.data ?? locked ?? {};
      const actor = refreshAuth(req, state);
      if (!allowed(actor)) forbidden();
      const result = reviewId ? await review(client, state, req, actor, reviewId, input)
        : write ? await submit(client, state, actor, input)
        : order ? await preview(client, state, actor, orderId) : await overview(client, actor);
      await client.query("COMMIT");
      reply(200, { ok: true, ...result });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => {});
      const expected = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500;
      reply(expected ? error.statusCode : 503, {
        ok: false, error: expected ? error.message : "储值服务暂时无法使用，请刷新后核对余额",
        code: expected ? error.code ?? "STORED_VALUE_INVALID" : "STORED_VALUE_UNAVAILABLE",
      });
    } finally { client?.release(); }
    return true;
  };
}
