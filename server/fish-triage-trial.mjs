import { request } from "node:http";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readVideoUpload } from "./fish-triage-video.mjs";
import { windows } from "./fish-identification.mjs";
import { detailViews } from "./fish-atlas.mjs";
import { TRIAL_BODY_LIMIT, decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { analysisError as fail, analysisText, onlyFields } from "./fish-analysis-schema.mjs";

const path = "/api/fish-analysis/trial";
const socket = "/run/fishroom-triage/triage.sock";
export function triageInput(body, streamed = false) {
  // Preserve a page loaded before the update without allowing callers to
  // inject their own model answers, image findings or administrative fields.
  const chat = body && Object.hasOwn(body, "message");
  if (streamed && (!chat || body.kind !== "video" || Object.hasOwn(body, "files"))) fail(400, "视频消息无效");
  onlyFields(body, chat ? ["message", "kind", "files", "continuation", "consent", "mode"] :
    ["species", "symptoms", "water", "changes", "files", "consent"]);
  if (body.consent !== true) fail(400, "请确认将文字和选取的画面交给 DeepSeek 分析");
  const context = chat ? {
    species: "", symptoms: analysisText(body.message, 1200, "消息", false, true), water: "", changes: "",
  } : {
    species: analysisText(body.species ?? "", 36, "鱼种", false),
    symptoms: analysisText(body.symptoms, 800, "异常描述", true, true),
    water: analysisText(body.water ?? "", 240, "水质记录", false, true),
    changes: analysisText(body.changes ?? "", 240, "近期变化", false, true),
  };
  if (!chat && context.symptoms.length < 2) fail(400, "请补充异常表现和持续时间");
  for (const value of Object.values(context)) {
    if (/https?:|www\.|[\w.+-]+@[\w.-]+\.|1[3-9](?:[\s-]*\d){9}|(?:电话|手机号码?|微信号?|住址|身份证|密钥|订单号)\s*[:：]|sk-[a-z0-9]{10,}|[\p{Cf}\p{Cs}]/iu.test(value.normalize("NFKC"))) {
      fail(400, "请删除联系方式、链接、身份信息或私密内容后再试");
    }
  }
  if (chat) {
    const { kind, files = [], continuation = "" } = body;
    if (Object.hasOwn(body, "mode") && body.mode !== "identify") fail(400, "分析模式无效");
    if (!["text", "photo", "video"].includes(kind) || !Array.isArray(files) ||
        (kind === "text" && (files.length || !context.symptoms))) fail(400, "请发送文字、照片或视频");
    if (typeof continuation !== "string" || continuation.length > 90000) fail(400, "对话格式不正确");
    if (body.mode === "identify" && !continuation && kind === "text") fail(400, "请先上传要识别的海水鱼照片或视频");
    return { context, kind, continuation, files: streamed || kind === "text" ? [] : decodeMedia(kind, files, { trialDetail: true }) };
  }
  if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > 3) fail(400, "请选择 1 至 3 张照片");
  return { context, files: decodeMedia("photo", body.files) };
}

function runTrial(socketPath, input, signal) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(input);
    const req = request({ socketPath, method: "POST", path: "/triage", agent: false, signal,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, async res => {
      try {
        const parts = [];
        let size = 0;
        for await (const chunk of res) {
          if ((size += chunk.length) > 128 * 1024) throw Error("TRIAGE_RESPONSE_LIMIT");
          parts.push(chunk);
        }
        if (res.statusCode !== 200 || res.headers["content-type"] !== "application/json") throw Error("TRIAGE_UNAVAILABLE");
        const { report } = JSON.parse(Buffer.concat(parts).toString());
        if (input.mode === "identify") {
          const scan = !input.review && input.frames.length && Array.isArray(report?.observations) &&
            report.observations.length > 0 && report.observations.length <= 12 && typeof report.clipped === "boolean";
          if (report?.mode !== "identify" || !report.version || (!scan &&
              (!report.answer || !Array.isArray(report.fish) || typeof report.followUp !== "string" ||
              Object.hasOwn(report,"observations")))) throw Error("IDENTIFICATION_INVALID");
        } else if (!["possible", "insufficient"].includes(report?.status) || !Array.isArray(report.possibilities) ||
            typeof report.urgent !== "boolean" || !report.version) throw Error("TRIAGE_INVALID");
        resolve(report);
      } catch (error) { reject(error); }
    });
    req.once("error", reject);
    req.end(body);
  });
}

// The browser holds the only continuation in page memory. Bind it to this
// process and authenticated login. No transcript cache, files or DB rows.
function conversations() {
  const key = randomBytes(32);
  const lifetime = 2 * 60 * 60 * 1000;
  return {
    read(token, owner) {
      if (!token) return [];
      try {
        const data = Buffer.from(token, "base64url");
        if (data.length < 29 || data.toString("base64url") !== token) throw Error();
        const open = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        open.setAAD(owner);
        open.setAuthTag(data.subarray(12, 28));
        const { until, turns } = JSON.parse(Buffer.concat([open.update(data.subarray(28)), open.final()]).toString("utf8"));
        if (!(until > Date.now()) || !Array.isArray(turns)) throw Error();
        return turns;
      } catch {
        fail(409, "这段对话已过期或登录发生了变化，请开启新对话。");
      }
    },
    write(turns, owner) {
      if (!Array.isArray(turns) || !turns.length || turns.length > 12) throw Error("INVALID_HISTORY");
      const payload = Buffer.from(JSON.stringify({ until: Date.now() + lifetime, turns }));
      if (payload.length > 64000) throw Error("HISTORY_LIMIT");
      const iv = randomBytes(12);
      const seal = createCipheriv("aes-256-gcm", key, iv);
      seal.setAAD(owner);
      const encrypted = Buffer.concat([seal.update(payload), seal.final()]);
      return Buffer.concat([iv, seal.getAuthTag(), encrypted]).toString("base64url");
    },
  };
}

// Deliberately outside the membership/price/ledger paths. No session data
// crosses the socket, even when the same user also has a service trial open.
export function createTriageTrial({ cloudTest = false, production = false, readBody, sendJson, revalidate, media, atlas, testSocket,
  prepare = extractFrames, run = runTrial, sessionToken = req => req.headers.authorization || req.headers.cookie }) {
  const thread = conversations();
  // Select the site from server configuration only. Conflicting flags fail closed.
  const fixture = !cloudTest && !production && process.env.NODE_ENV === "test" && Boolean(testSocket);
  const siteOrigins = production && !cloudTest ? ["https://marineforest.com.cn", "https://www.marineforest.com.cn"]
    : cloudTest && !production ? ["https://test.marineforest.com.cn"] : [];
  const enabled = fixture || siteOrigins.length > 0;
  const allowed = auth => enabled && auth?.user?.role === "admin" && auth.user.username === "admin" &&
    auth.account?.accessRole === "admin" && auth.account.username === "admin" && auth.account.accountEnabled === true &&
    !!auth.account.id && !Object.hasOwn(auth.account, "inventoryOnlySiteIds");
  let inFlight = false;
  let calls = [];
  async function handle(req, res, url) {
    if (url.pathname !== path) return false;
    const reply = (status, data) => {
      if (!res.destroyed && !res.writableEnded) sendJson(req, res, status, data, { "Cache-Control": "private, no-store" });
      return true;
    };
    const error = (status, message) => reply(status, { ok: false, error: message });
    if (!enabled || url.search || req.method !== "POST") return error(404, "未开放此功能");
    if (!allowed(req.auth)) return error(403, "仅限本站指定管理员试诊");
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    const sourceOk = fixture ? /^http:\/\/127\.0\.0\.1:\d+$/.test(origin) : siteOrigins.includes(origin);
    if (!sourceOk || (site && site !== "same-origin")) {
      return reply(403, { ok: false, code: "TRIAGE_ORIGIN_REJECTED", error: "当前访问来源未通过校验，请核对管理系统网址。" });
    }
    const type = req.headers["content-type"]?.split(";")[0];
    const binary = type === "application/octet-stream";
    if (!binary && type !== "application/json") return error(415, "请从管理系统提交文字、照片或视频");
    const sizeError = "照片合计不能超过 7 MB，较大视频请刷新后使用新版上传";
    if (!binary && Number(req.headers["content-length"]) > TRIAL_BODY_LIMIT) return error(413, sizeError);
    calls = calls.filter(at => at > Date.now() - 3600000);
    if (inFlight || calls.length >= 40 || calls.filter(at => at > Date.now() - 60000).length >= 6) {
      return error(429, "正在分析或次数过多，请稍后再试");
    }
    const actor = req.auth.account.id;
    const check = async () => {
      const auth = await revalidate(req);
      if (!allowed(auth) || actor !== auth.account.id) fail(403, "登录或权限已变化，请重新登录");
    };
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(binary ? 330000 : 300000)]);
    let identify = false;
    inFlight = true;
    try {
      const validate = body => {
        const { context, files, kind, continuation } = triageInput(body, binary);
        identify = body.mode === "identify";
        const owner = kind && Buffer.from(JSON.stringify([actor, origin, sessionToken(req), ...(identify ? ["identify"] : [])]));
        const turns = kind && thread.read(continuation, owner);
        return { context, files, kind, turns, owner };
      };
      let upload;
      if (binary) upload = await readVideoUpload(req, signal, validate);
      else {
        let body;
        try { body = JSON.parse(await readBody(req, TRIAL_BODY_LIMIT)); }
        catch (cause) {
          if (cause?.statusCode === 413) return error(413, sizeError);
          return error(400, "提交内容格式不正确");
        }
        upload = validate(body);
      }
      const { context, files, kind, turns, owner } = upload;
      const timeline = [], nearby = [];
      let frames;
      try {
        signal.throwIfAborted();
        frames = files.length ? await prepare(files, { ...media, trialDetail: true, timeline, nearby, signal }) : [];
      } finally {
        await upload.remove?.();
      }
      await check();
      signal.throwIfAborted();
      calls.push(Date.now());
      const input = { context, frames };
      if (identify) input.mode = "identify";
      if (kind) input.dialogue = { kind, turns, timeline, ...(nearby.length ? { nearby } : {}) };
      const address = fixture ? testSocket : socket;
      let report = await run(address, input, signal);
      if (identify && report.observations) {
        await check();
        signal.throwIfAborted();
        const { observations, clipped } = report;
        const details = await detailViews(observations, windows(frames,input.dialogue), media, signal);
        const gallery = await atlas(observations, signal, kind === "photo" ? frames : [], details);
        await check();
        signal.throwIfAborted();
        report = await run(address, { ...input, review: { observations, clipped, ...gallery, details } }, signal);
        if (report.observations) throw Error("IDENTIFICATION_INVALID");
        // Return each reference thumbnail once, after the socket has finished.
        // Never re-fetch by id in the browser. In particular an old tab must
        // not silently substitute a new photo for the one the reviewer saw.
        const used = new Set(report.fish.flatMap(f => f.references || []).map(r => r.id));
        report.previews = gallery.images.filter(r => used.has(r.id)).map(({ id, frame }) => ({ id, frame }));
      }
      await check();
      signal.throwIfAborted();
      if (!kind) return reply(200, { ok: true, report });
      const { nextTurns, ...answer } = report;
      return reply(200, { ok: true, report: answer, continuation: thread.write(nextTurns, owner) });
    } catch (cause) {
      if (cause?.analysisFailure && cause.statusCode < 500) return error(cause.statusCode, cause.message);
      if (identify) return error(503, "本次未能生成可靠的识别结果，请稍后重试。");
      return error(503, "本次未能生成可靠的试诊结果，请稍后重试。若鱼在急喘，请立即加强供氧并检查循环。");
    } finally { inFlight = false; }
  }
  return { allowed, handle };
}
