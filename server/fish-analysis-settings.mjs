import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { FISH_CONSENT, FISH_MODEL, FISH_PROVIDER } from "./fish-vision.mjs";
import { analysisError, onlyFields } from "./fish-analysis-schema.mjs";

export async function analysisEvent(client, stateId, target, revision, action, actor) {
  await client.query(`INSERT INTO fish_analysis_events (state_id,target,revision,action,actor)
    VALUES ($1,$2,$3,$4,$5)`, [stateId, target, revision, action, String(actor.id)]);
}

export function createAnalysisSettings({ stateId, appId, keyring, isolated, vision }) {
  const available = !isolated && Boolean(appId && keyring?.activeKid);
  const aad = Buffer.from(JSON.stringify(["marine-vision-key", 1, stateId, appId, FISH_PROVIDER, FISH_MODEL]));
  function material(kid) {
    const key = keyring?.keys.get(kid);
    if (!available || !key) throw new Error("VISION_KEY_UNAVAILABLE");
    return hkdfSync("sha256", key, aad, "marine-vision/credential", 32);
  }
  function seal(value) {
    const kid = keyring.activeKid;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", material(kid), iv);
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [kid, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join("$");
  }
  function open(value) {
    try {
      const [kid, iv, tag, body] = value.split("$");
      const cipher = createDecipheriv("aes-256-gcm", material(kid), Buffer.from(iv, "base64"));
      cipher.setAAD(aad);
      cipher.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([cipher.update(Buffer.from(body, "base64")), cipher.final()]).toString("utf8");
    } catch {
      analysisError(409, "密钥暂不可用，请管理员重新进行识图测试");
    }
  }

  async function read(client) {
    const { rows: [row] } = await client.query(`SELECT revision,price,enabled,credential,tested_at
      FROM fish_analysis_settings WHERE state_id=$1`, [stateId]);
    return row || { revision: 0, price: 50, enabled: false, credential: null, tested_at: null };
  }
  function view(row) {
    let configured = false;
    if (available && row.credential && row.tested_at) {
      // A restored backup or key rotation may have a matching key ID but different material.
      try { configured = !!open(row.credential); } catch { /* Require a new probe. */ }
    }
    return { revision: row.revision, price: row.price, enabled: configured && row.enabled,
      provider: FISH_PROVIDER, model: FISH_MODEL, configured, available, testedAt: configured ? row.tested_at : null };
  }
  function quote(row) {
    const { enabled, price, revision, provider } = view(row);
    return { enabled, price, revision, provider, consentVersion: FISH_CONSENT };
  }
  function verify(row, body) {
    if (!view(row).enabled) analysisError(409, "AI 分析暂未开放");
    if (row.price !== body.price || row.revision !== body.revision || body.consentVersion !== FISH_CONSENT ||
        body.consent !== true) analysisError(409, "积分或服务条款已变更，请刷新后重新确认");
  }
  let testing = false;
  let lastProbe = 0;
  async function change(input, asAdmin) {
    onlyFields(input, ["action", "revision", "price", "enabled", "apiKey"]);
    const { action, revision, price, enabled } = input;
    if (!["connect", "save", "remove"].includes(action) || !Number.isSafeInteger(revision) || revision < 0 ||
        (action !== "connect" && input.apiKey !== undefined)) analysisError(400, "设置格式不正确");
    if (action === "save" && (!Number.isSafeInteger(price) || price < 1 || price > 100000 ||
        typeof enabled !== "boolean")) analysisError(400, "每次积分须为 1 至 100000 之间的整数");
    const current = async client => {
      const row = await read(client);
      if (revision !== row.revision) analysisError(409, "设置已更新，请刷新后再操作");
      return row;
    };
    let sealed;
    if (action === "connect") {
      if (!available) analysisError(409, "当前环境无法连接外部模型");
      if (input.apiKey !== undefined && (typeof input.apiKey !== "string" ||
          !/^[A-Za-z0-9._-]{16,256}$/.test(input.apiKey))) analysisError(400, "请检查 DeepSeek API 密钥格式");
      const row = await asAdmin(false, current);
      if (testing || Date.now() - lastProbe < 5000) analysisError(429, "请稍后再进行识图测试");
      const key = input.apiKey || open(row.credential);
      testing = true;
      lastProbe = Date.now();
      try {
        await vision.probe(key);
        sealed = seal(key);
      } finally { testing = false; }
    }
    return asAdmin(true, async (client, actor) => {
      const row = await current(client);
      if (action === "save" && enabled && !view(row).configured) analysisError(409, "请先通过 DeepSeek 识图测试");
      const nextEnabled = action === "save" ? enabled : action === "connect" && !input.apiKey && row.enabled;
      const newPrice = action === "save" ? price : row.price;
      const credential = action === "connect" ? sealed : action === "remove" ? null : row.credential;
      const { rows: [next] } = await client.query(`INSERT INTO fish_analysis_settings
        (state_id,revision,price,enabled,credential,tested_at,updated_by)
        VALUES ($1,$2,$3,$4,$5,CASE WHEN $6 THEN clock_timestamp() ELSE $7::timestamptz END,$8)
        ON CONFLICT(state_id) DO UPDATE SET revision=excluded.revision,price=excluded.price,enabled=excluded.enabled,
          credential=excluded.credential,tested_at=excluded.tested_at,updated_by=excluded.updated_by,updated_at=clock_timestamp()
        RETURNING *`, [stateId, revision + 1, newPrice, nextEnabled, credential, action === "connect",
        credential ? row.tested_at : null, String(actor.id)]);
      await analysisEvent(client, stateId, "settings", next.revision, `${action}/${newPrice}/${nextEnabled}`, actor);
      return { settings: view(next) };
    });
  }
  return { read, quote, view, verify, change, credential: row => open(row.credential) };
}
