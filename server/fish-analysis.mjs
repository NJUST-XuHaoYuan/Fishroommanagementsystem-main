import { createHash } from "node:crypto";
import { analysisError as fail, onlyFields, analysisText } from "./fish-analysis-schema.mjs";
import { ANALYSIS_BODY_LIMIT, decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { createFishVision, FISH_CONSENT, FISH_PROVIDER } from "./fish-vision.mjs";
import { createAnalysisSettings } from "./fish-analysis-settings.mjs";

const ticket = /^[a-zA-Z0-9-]{24,64}$/;
const validId = value => typeof value === "string" && ticket.test(value);
const root = "/api/mini/fish-analysis";
const manage = "/api/fish-analysis/settings";
const pageSize = 20;
const reportColumns = `c.request_id AS id, c.price, c.finished_at AS "createdAt", r.species`;
const owned = `c.state_id=$1 AND c.customer_id=$2 AND c.mini_id=$3 AND c.binding_revision=$4`;
const expired = `c.status='pending' AND c.created_at < clock_timestamp()-interval '3 minutes'`;
const owner = (stateId, account, current) => [stateId, account.customerId, current.id, account.bindingRevision];

export function readCase(body) {
  onlyFields(body, ["requestId", "bindingKey", "price", "revision", "consent", "consentVersion", "files", "kind",
    "species", "symptoms", "water", "changes"]);
  if (!validId(body.requestId) || typeof body.bindingKey !== "string" || !/^[a-f0-9]{64}$/.test(body.bindingKey)) {
    fail(400, "申请编号或会员信息不正确");
  }
  const context = {
    kind: body.kind,
    species: analysisText(body.species ?? "", 36, "鱼种", false) || "未填写鱼种",
    symptoms: analysisText(body.symptoms, 400, "异常表现", true, true),
    water: analysisText(body.water ?? "", 160, "水质记录", false, true),
    changes: analysisText(body.changes ?? "", 160, "近期变化", false, true),
  };
  if (context.symptoms.length < 2) fail(400, "请简单描述异常表现");
  for (const field of [context.species, context.symptoms, context.water, context.changes]) {
    if (/https?:\/\/|www\.|1[3-9]\d{9}|[\w.+-]+@[\w.-]+\.|(?:电话|微信|住址|身份证|密钥)\s*[:：]|sk-[a-z0-9]{10,}/i.test(field)) {
      fail(400, "请删除联系方式、链接和私密信息后再提交");
    }
  }
  const files = decodeMedia(body.kind, body.files);
  const hash = createHash("sha256").update(JSON.stringify(context));
  for (const file of files) hash.update(String(file.bytes.length) + ":").update(file.bytes);
  return { context, files, fingerprint: hash.digest("hex") };
}

export function createFishAnalysis({ pool, appId, keyring, isolated, accounts, ensure, readJson, sendJson,
  refreshAuth, trialAllowed = () => false, media = {}, vision = createFishVision(media), prepare = extractFrames }) {
  const { stateId, transaction, member, readPoints } = accounts;
  const settings = createAnalysisSettings({ stateId, appId, keyring, isolated, vision });
  const active = new Set();

  async function balance(client, account) {
    return (await readPoints(client, [account.customerId])).get(account.customerId).points;
  }
  function asMember(current, expected, write, action) {
    return transaction({ write }, async (client, state) => {
      const account = await member(client, state, current);
      if (expected !== undefined && expected !== account.bindingKey) fail(409, "会员绑定已变化，请刷新");
      return action(client, account, owner(stateId, account, current));
    });
  }

  async function lookup(client, scope, requestId) {
    const { rows: [row] } = await client.query(`SELECT ${reportColumns}, r.result, c.feedback,
      CASE WHEN ${expired} THEN 'failed' ELSE c.status END AS status
      FROM mini_fish_cases c LEFT JOIN mini_fish_reports r USING(state_id,request_id)
      WHERE ${owned} AND c.request_id=$5`, [...scope, requestId]);
    if (!row) fail(404, "未找到这次分析");
    if (row.status === "completed" && !row.result) fail(410, "这份报告已删除");
    return { id: row.id, status: row.status, charged: row.status === "completed" ? row.price : 0,
      ...(row.result ? { report: row.result, species: row.species, createdAt: row.createdAt } : {}),
      ...(row.status === "insufficient" ? { message: row.feedback } : {}) };
  }

  async function view(current, params) {
    if (params.size > 1 || [...params.keys()].some(k => !["id", "offset"].includes(k)) ||
        (params.has("id") && !validId(params.get("id"))) ||
        (params.has("offset") && !/^\d{1,6}$/.test(params.get("offset")))) fail(400, "报告查询格式不正确");
    return asMember(current, undefined, false, async (client, account, scope) => {
      const info = { bindingKey: account.bindingKey, offer: settings.quote(await settings.read(client)) };
      if (params.has("id")) {
        const result = await lookup(client, scope, params.get("id"));
        return { ...info, result, ...(result.status === "pending" ? {} : { points: await balance(client, account) }) };
      }
      const { rows } = await client.query(`SELECT ${reportColumns} FROM mini_fish_cases c
        JOIN mini_fish_reports r USING(state_id,request_id) WHERE ${owned} AND c.status='completed'
        ORDER BY c.finished_at DESC,c.request_id LIMIT $5 OFFSET $6`, [...scope, pageSize + 1, Number(params.get("offset") || 0)]);
      const { rows: [pending] } = await client.query(`SELECT request_id FROM mini_fish_cases c
        WHERE ${owned} AND c.status='pending' AND NOT (${expired})`, scope);
      return { ...info, history: rows.slice(0, pageSize), more: rows.length > pageSize,
        pending: pending?.request_id || "", points: await balance(client, account) };
    });
  }

  async function remove(current, body) {
    onlyFields(body, ["requestId", "bindingKey"]);
    if (!validId(body.requestId) || !body.bindingKey) fail(400, "请选择要删除的报告");
    return asMember(current, body.bindingKey, true, async (client, account, scope) => {
      const result = await client.query(`DELETE FROM mini_fish_reports r USING mini_fish_cases c
        WHERE ${owned} AND c.request_id=$5 AND r.state_id=c.state_id AND r.request_id=c.request_id`,
      [...scope, body.requestId]);
      if (!result.rowCount) fail(404, "未找到这份报告");
      return { deleted: true };
    });
  }

  async function begin(current, input, fingerprint) {
    return asMember(current, input.bindingKey, true, async (client, account, scope) => {
      // The parent row is locked first, just like checkout, check-in, relinks and refunds.
      await client.query(`UPDATE mini_fish_cases c SET status='failed',finished_at=clock_timestamp()
        WHERE state_id=$1 AND (customer_id=$2 OR mini_id=$3) AND ${expired}`, scope.slice(0, 3));
      const { rows: [previous] } = await client.query(`SELECT request_id, fingerprint FROM mini_fish_cases c
        WHERE ${owned} AND (request_id=$5 OR (fingerprint=$6 AND (status='pending' OR (status='completed'
          AND EXISTS (SELECT 1 FROM mini_fish_reports r WHERE r.state_id=c.state_id AND r.request_id=c.request_id)))
          AND created_at > clock_timestamp()-interval '10 minutes'))
        ORDER BY (request_id=$5) DESC,created_at DESC LIMIT 1`, [...scope, input.requestId, fingerprint]);
      if (previous) {
        if (previous.fingerprint !== fingerprint) fail(409, "此编号已用于其他分析");
        return { result: await lookup(client, scope, previous.request_id), points: await balance(client, account) };
      }
      const row = await settings.read(client);
      settings.verify(row, input);
      const { rows: [limits] } = await client.query(`SELECT
        count(*) AS total,
        count(*) FILTER (WHERE customer_id=$2 OR mini_id=$3) AS attempts,
        count(*) FILTER (WHERE (customer_id=$2 OR mini_id=$3) AND status='pending') AS active
        FROM mini_fish_cases WHERE state_id=$1 AND created_at>clock_timestamp()-interval '1 hour'`, scope.slice(0, 3));
      if (+limits.active) fail(409, "上一份分析还在进行，请稍后查看记录");
      if (+limits.attempts >= 12 || +limits.total >= 200) fail(429, "分析请求过多，请稍后再试");
      if (await balance(client, account) < row.price) fail(409, "可用积分不足");
      const inserted = await client.query(`INSERT INTO mini_fish_cases
        (state_id,customer_id,mini_id,binding_revision,request_id,fingerprint,price,setting_revision,provider,consent_version,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending') ON CONFLICT DO NOTHING`,
      [...scope, input.requestId, fingerprint, row.price, row.revision, FISH_PROVIDER, FISH_CONSENT]);
      if (!inserted.rowCount) fail(409, "提交状态已变化，请先查看分析记录");
      return { key: settings.credential(row) };
    });
  }

  async function finish(current, input, context, output) {
    return asMember(current, input.bindingKey, true, async (client, account, scope) => {
      const row = await settings.read(client);
      settings.verify(row, input);
      const points = await balance(client, account);
      const completed = output.status === "completed";
      if (completed && points < row.price) fail(409, "当前积分不足，本次未扣分");
      const { rows: [receipt] } = await client.query(`UPDATE mini_fish_cases c SET
        status=$6, finished_at=clock_timestamp(), feedback=$7 WHERE ${owned} AND request_id=$5
        AND status='pending' AND NOT (${expired}) AND setting_revision=$8 AND price=$9 RETURNING request_id`,
      [...scope, input.requestId, output.status, output.message || "", row.revision, row.price]);
      if (!receipt) fail(409, "请求已过期，请查看分析记录");
      if (completed) {
        await client.query(`INSERT INTO mini_fish_reports(state_id,request_id,mini_id,species,result)
          VALUES ($1,$2,$3,$4,$5::jsonb)`, [stateId, input.requestId, current.id, context.species, JSON.stringify(output.report)]);
      }
      return { result: await lookup(client, scope, input.requestId), points: points - (completed ? row.price : 0) };
    });
  }

  async function submit(req, current) {
    if (active.has(current.id) || active.size >= 2) fail(429, "分析正在进行，请稍后再试");
    active.add(current.id);
    try {
      // Reject disabled services before buffering large bodies. Authorize again under lock
      // before processing media and again before recording a charge.
      await asMember(current, undefined, false, async client => {
        if (!settings.quote(await settings.read(client)).enabled) fail(409, "AI 分析暂未开放");
      });
      if (Number(req.headers["content-length"]) > ANALYSIS_BODY_LIMIT) fail(413, "影像合计不能超过 7 MB");
      const input = await readJson(req, ANALYSIS_BODY_LIMIT);
      const { files, context, fingerprint } = readCase(input);
      const start = await begin(current, input, fingerprint);
      if (start.result) return { ...start, repeated: true };
      try {
        const frames = await prepare(files, media);
        const output = await vision.analyze(start.key, context, frames);
        return await finish(current, input, context, output);
      } catch (error) {
        // A lost COMMIT reply must never turn a completed debit into a failure.
        await pool.query(`UPDATE mini_fish_cases SET status='failed',finished_at=clock_timestamp()
          WHERE state_id=$1 AND mini_id=$2 AND request_id=$3 AND status='pending'`,
        [stateId, current.id, input.requestId]).catch(() => {});
        throw error;
      }
    } finally { active.delete(current.id); }
  }

  async function handleMini(req, url, session) {
    if (![root, root + "/offer", root + "/delete"].includes(url.pathname)) return null;
    await ensure();
    if (url.pathname === root + "/offer" && req.method === "GET" && !url.search) {
      return { offer: settings.quote(await settings.read(pool)) };
    }
    const current = await session(req);
    if (url.pathname === root && req.method === "GET") return view(current, url.searchParams);
    if (req.method !== "POST" || url.search) fail(404, "接口不存在");
    if (url.pathname === root + "/delete") return remove(current, await readJson(req, 1024));
    if (url.pathname === root) return submit(req, current);
    fail(404, "接口不存在");
  }

  async function handleAdmin(req, res, url) {
    if (url.pathname !== manage) return false;
    const reply = (status, body) => sendJson(req, res, status, body, { "Cache-Control": "private, no-store" });
    const requireAdmin = actor => {
      if (!actor || actor.accessRole !== "admin") fail(403, "仅管理员可以配置鱼病分析");
      return actor;
    };
    const asAdmin = (write, action) => transaction({ write, staff: true }, (client, state) =>
      action(client, requireAdmin(refreshAuth(req, state))));
    try {
      requireAdmin(req.auth?.account);
      if (url.search || !["GET", "POST"].includes(req.method)) fail(404, "接口不存在");
      const result = req.method === "POST"
        ? await settings.change(await readJson(req, 2048), asAdmin)
        : await asAdmin(false, async client => ({ settings: settings.view(await settings.read(client)) }));
      if (trialAllowed(req.auth)) result.settings.trialAvailable = true;
      reply(200, { ok: true, ...result });
    } catch (error) {
      const known = error.statusCode >= 400 && error.statusCode < 500;
      reply(known ? error.statusCode : 503, { ok: false, error: known ? error.message : "设置未能确认，请重新读取" });
    }
    return true;
  }

  return { handleAdmin, handleMini };
}
