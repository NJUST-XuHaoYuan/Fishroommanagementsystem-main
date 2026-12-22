// One append-only history per customer archive, independent of Mini Program
// identities, orders, points and the client-editable app_state document.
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
`;

function fail(statusCode, message, code = "STORED_VALUE_INVALID") {
  throw Object.assign(new Error(message), { statusCode, code });
}

const invalidText = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
export function parseStoredValue(body) {
  const { customerId, expectedVersion, enabled, balanceFen, reason } = body;
  if (Object.keys(body).some(key => !["customerId", "expectedVersion", "enabled", "balanceFen", "reason"].includes(key)) ||
      typeof customerId !== "string" || !customerId || customerId !== customerId.trim() ||
      customerId.length > 128 || invalidText.test(customerId) || typeof enabled !== "boolean" ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= 2147483647) {
    fail(400, "请核对储值会员信息");
  }
  if (!Number.isSafeInteger(balanceFen) || balanceFen < 0 || balanceFen > MAX_BALANCE_FEN || (!enabled && balanceFen !== 0)) {
    fail(400, "储值余额不正确，请核对金额");
  }
  if (typeof reason !== "string" || !reason.trim() || [...reason.trim()].length > 120 || invalidText.test(reason)) {
    fail(400, "请填写 120 字以内的变更说明");
  }
  return { customerId, expectedVersion, enabled, balanceFen, reason: reason.trim() };
}

export async function hasStoredValueHistory(client, stateId, ids) {
  if (!ids.length) return false;
  const result = await client.query(`SELECT 1 FROM customer_stored_value_entries
    WHERE state_id = $1 AND customer_id = ANY($2::text[]) LIMIT 1`, [stateId, ids]);
  return result.rowCount > 0;
}

async function listAccounts(client, stateId) {
  const { rows } = await client.query(`SELECT DISTINCT ON (customer_id)
      customer_id AS "customerId", version, enabled, balance_fen AS "balanceFen"
    FROM customer_stored_value_entries WHERE state_id = $1
    ORDER BY customer_id, version DESC`, [stateId]);
  // pg returns bigint as a string. The table constraint keeps cents exactly representable.
  return rows.map(row => ({ ...row, balanceFen: Number(row.balanceFen) }));
}

async function setAccount(client, stateId, customers, actor, input) {
  const { customerId, enabled, balanceFen, expectedVersion, reason } = input;
  const matches = customers.filter(item => String(item?.id ?? "").trim() === customerId);
  if (!matches.length) fail(404, "找不到客户档案，请刷新后重试", "STORED_VALUE_CUSTOMER_NOT_FOUND");
  if (matches.length !== 1 || matches[0].id !== customerId) {
    fail(409, "客户档案编号异常，请先核对档案", "STORED_VALUE_CUSTOMER_AMBIGUOUS");
  }
  const { rows: [current] } = await client.query(`SELECT version, enabled, balance_fen
    FROM customer_stored_value_entries WHERE state_id=$1 AND customer_id=$2 ORDER BY version DESC LIMIT 1`,
  [stateId, customerId]);
  if ((current?.version ?? 0) !== expectedVersion) fail(409, "储值信息已变更，请刷新后重新核对", "STORED_VALUE_CONFLICT");
  const previousFen = Number(current?.balance_fen ?? 0);
  if (!enabled && previousFen !== 0) fail(409, "仍有余额，不能取消储值会员", "STORED_VALUE_NOT_EMPTY");
  if ((current?.enabled ?? false) === enabled && previousFen === balanceFen) {
    fail(409, "储值信息没有变化", "STORED_VALUE_UNCHANGED");
  }

  const version = expectedVersion + 1;
  const { rowCount } = await client.query(`INSERT INTO customer_stored_value_entries
    (state_id, customer_id, version, enabled, balance_fen, reason, changed_by, changed_by_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
  [stateId, customerId, version, enabled, balanceFen, reason, actor.username, actor.id]);
  if (!rowCount) fail(409, "储值信息已变更，请刷新后重新核对", "STORED_VALUE_CONFLICT");
  return { customerId, enabled, balanceFen, version };
}

export function createStoredValueHandler({ pool, stateId, hasPermission, refreshAuth, readJson, sendJson }) {
  return async function handleStoredValue(req, res, url) {
    if (url.pathname !== "/api/customers/stored-value") return false;
    const reply = (status, data) => sendJson(req, res, status, data, { "Cache-Control": "no-store, private" });
    const write = req.method === "POST";
    function authorize() {
      const canManage = hasPermission(req.auth.account, "finance", "update");
      if (!canManage && (write || !hasPermission(req.auth.account, "customers", "update"))) {
        fail(403, "当前账号没有此储值操作权限", "PERMISSION_FORBIDDEN");
      }
      return canManage;
    }
    let client;
    try {
      if (!write && req.method !== "GET") fail(405, "不支持此操作", "METHOD_NOT_ALLOWED");
      authorize();
      if (url.search) fail(400, "储值请求格式不正确");
      const input = write ? parseStoredValue(await readJson(req)) : null;
      client = await pool.connect();
      await client.query("BEGIN");
      // Serialize against archive deletion and permission changes, including the
      // first activation where there is no account row to lock yet.
      const { rows: [state] } = await client.query(write
        ? `SELECT data->'personnel' AS personnel, data->'customers' AS customers FROM app_state WHERE id=$1 FOR UPDATE`
        : `SELECT data->'personnel' AS personnel FROM app_state WHERE id=$1 FOR SHARE`, [stateId]);
      const actor = refreshAuth(req, state);
      const canManage = authorize();
      const result = write
        ? { account: await setAccount(client, stateId, state.customers ?? [], actor, input) }
        : { canManage, accounts: await listAccounts(client, stateId) };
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
