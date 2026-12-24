import { randomUUID } from "node:crypto";
import { normalizeOrderCareMemo } from "./order-care-memo.mjs";
import { assertOrderBusinessMutationOwner } from "./order-mutation-ownership.mjs";

const text = value => typeof value === "string" ? value.trim() : "";
const fishKey = item => text(item?.saleStockItemId) || text(item?.stockItemId);
function fail(message, statusCode = 400, code = "ORDER_CARE_INVALID") {
  throw Object.assign(new Error(message), { statusCode, code });
}

// Edits never rewrite an order, its version, its financial snapshots or stock.
// An empty memo marks Care. SQL NULL explicitly clears even an initial memo.
async function createSchema(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS order_care_memos (
    seq BIGSERIAL PRIMARY KEY, state_id TEXT NOT NULL, order_id TEXT NOT NULL,
    site_id TEXT NOT NULL, stock_id TEXT NOT NULL, memo JSONB,
    revision TEXT NOT NULL, prior TEXT NOT NULL, mutation_id TEXT NOT NULL,
    operator_id TEXT NOT NULL, operator_name TEXT NOT NULL, saved_at TEXT NOT NULL,
    UNIQUE (state_id, order_id, site_id, stock_id, prior), UNIQUE (state_id, mutation_id))`);
}

const viewSql = `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
  (SELECT jsonb_agg(item) FROM jsonb_array_elements(data -> 'orders') item
    WHERE btrim(item ->> 'id') = $2) AS orders
  FROM app_state WHERE id = $1 FOR SHARE`;

async function readMemos(client, key, items) {
  const rows = (await client.query(`SELECT DISTINCT ON (stock_id) stock_id, memo, revision, operator_name, saved_at
    FROM order_care_memos WHERE state_id=$1 AND order_id=$2 AND site_id=$3 ORDER BY stock_id, seq DESC`, key)).rows;
  const saved = new Map(rows.map(row => [row.stock_id, row]));
  return items.flatMap(item => {
    const stockItemId = fishKey(item);
    const row = saved.get(stockItemId);
    if (row) return [{ stockItemId, revision: row.revision, operator: row.operator_name, updatedAt: row.saved_at,
      ...(row.memo === null ? { cleared: true } : row.memo) }];
    const initial = normalizeOrderCareMemo(item?.care);
    return initial ? [{ stockItemId, revision: "", ...initial }] : [];
  });
}

async function saveMemo(client, key, items, body, account, now) {
  const stockId = text(body.stockItemId);
  if (!stockId || items.filter(item => fishKey(item) === stockId).length !== 1) fail("请确认所选鱼只属于这张订单");
  const mutation = text(body.clientMutationId);
  if (!/^[a-zA-Z0-9_-]{8,120}$/.test(mutation) || typeof body.revision !== "string" ||
      !["save", "clear"].includes(body.action)) fail("请重新打开 Care 备忘再保存");
  const value = body.action === "clear" ? null : JSON.stringify(normalizeOrderCareMemo(body));
  const args = [...key, stockId, body.revision, mutation, account.id, value];
  const retry = await client.query(`SELECT (order_id=$2 AND site_id=$3 AND stock_id=$4 AND prior=$5
    AND operator_id=$7 AND memo IS NOT DISTINCT FROM $8::jsonb) AS same
    FROM order_care_memos WHERE state_id=$1 AND mutation_id=$6`, args);
  if (retry.rows[0]?.same) return;
  const latest = await client.query(`SELECT revision FROM order_care_memos
    WHERE state_id=$1 AND order_id=$2 AND site_id=$3 AND stock_id=$4 ORDER BY seq DESC LIMIT 1`, args.slice(0, 4));
  const stale = () => fail("这条鱼的 Care 备忘已更新，请刷新后核对", 409, "ORDER_CARE_CONFLICT");
  if (retry.rowCount || (latest.rows[0]?.revision ?? "") !== body.revision) stale();
  // Only one writer may advance a given revision, even across server processes.
  const inserted = await client.query(`INSERT INTO order_care_memos
    (state_id,order_id,site_id,stock_id,prior,mutation_id,operator_id,memo,revision,operator_name,saved_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11) ON CONFLICT DO NOTHING`,
  [...args, randomUUID(), account.name || account.username, now]);
  if (!inserted.rowCount && !(await client.query(`SELECT 1 FROM order_care_memos WHERE state_id=$1
    AND order_id=$2 AND site_id=$3 AND stock_id=$4 AND prior=$5 AND mutation_id=$6 AND operator_id=$7
    AND memo IS NOT DISTINCT FROM $8::jsonb`, args)).rowCount) stale();
}

export function createOrderCareHandler({ pool, stateId, readBody, sendJson, refreshAuth, resolveOrder, hasPermission, nowInChina }) {
  let schemaReady;
  return async (req, res, url) => {
    if (url.pathname !== "/api/orders/care") return false;
    res.setHeader("Cache-Control", "no-store, private");
    let client;
    try {
      const writing = req.method === "POST";
      if (!writing && req.method !== "GET") fail("不支持的请求方式", 405);
      let body;
      if (writing) {
        const raw = await readBody(req, 16 * 1024);
        if (Buffer.byteLength(raw) > 16 * 1024) fail("备忘内容过长", 413);
        try { body = JSON.parse(raw); } catch { fail("请检查备忘内容"); }
      }
      const orderId = text(writing ? body?.orderId : url.searchParams.get("orderId"));
      if (!orderId || orderId.length > 120 || (url.searchParams.has("orderId") && url.searchParams.get("orderId") !== orderId)) fail("请确认订单编号");
      schemaReady ??= createSchema(pool).catch(error => { schemaReady = undefined; throw error; });
      await schemaReady;
      client = await pool.connect();
      await client.query("BEGIN");
      const state = (await client.query(viewSql, [stateId, orderId])).rows[0] ?? {};
      refreshAuth(req, state);
      const account = req.auth.account;
      if (!(writing ? ["update"] : ["create", "update", "delete"]).some(action => hasPermission(account, "orders", action))) {
        fail("当前账号没有相应订单权限", 403, "ORDER_CARE_FORBIDDEN");
      }
      const { order, siteId } = resolveOrder(req, state, orderId);
      const key = [stateId, orderId, siteId];
      const items = Array.isArray(order.items) ? order.items : [];
      if (writing) {
        assertOrderBusinessMutationOwner(state, order, account);
        await saveMemo(client, key, items, body, account, nowInChina());
      }
      const records = await readMemos(client, key, items);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, orderId, items: records });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 500, { ok: false, code: error.statusCode ? error.code : "ORDER_CARE_UNAVAILABLE",
        error: error.statusCode ? error.message : "Care 备忘暂不可用，请稍后重试" });
    } finally { client?.release(); }
    return true;
  };
}
