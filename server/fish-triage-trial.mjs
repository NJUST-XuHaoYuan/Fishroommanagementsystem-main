import { request } from "node:http";
import { ANALYSIS_BODY_LIMIT, decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { analysisError as fail, analysisText, onlyFields } from "./fish-analysis-schema.mjs";

const path = "/api/fish-analysis/trial";
const socket = "/run/fishroom-triage/triage.sock";
export function triageInput(body) {
  onlyFields(body, ["species", "symptoms", "water", "changes", "files", "consent"]);
  if (body.consent !== true) fail(400, "请确认本次提交的图片和文字将交给 DeepSeek 分析");
  const context = {
    species: analysisText(body.species ?? "", 36, "鱼种", false),
    symptoms: analysisText(body.symptoms, 800, "异常描述", true, true),
    water: analysisText(body.water ?? "", 240, "水质记录", false, true),
    changes: analysisText(body.changes ?? "", 240, "近期变化", false, true),
  };
  if (context.symptoms.length < 2) fail(400, "请补充异常表现和持续时间");
  for (const value of Object.values(context)) {
    if (/https?:|www\.|[\w.+-]+@[\w.-]+\.|1[3-9](?:[\s-]*\d){9}|(?:电话|手机号码?|微信号?|住址|身份证|密钥|订单号)\s*[:：]|sk-[a-z0-9]{10,}|[\p{Cf}\p{Cs}]/iu.test(value.normalize("NFKC"))) {
      fail(400, "请删除联系方式、链接、身份信息或私密内容后再试");
    }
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
          if ((size += chunk.length) > 64 * 1024) throw Error("TRIAGE_RESPONSE_LIMIT");
          parts.push(chunk);
        }
        if (res.statusCode !== 200 || res.headers["content-type"] !== "application/json") throw Error("TRIAGE_UNAVAILABLE");
        const { report } = JSON.parse(Buffer.concat(parts).toString());
        if (!["possible", "insufficient"].includes(report?.status) || !Array.isArray(report.possibilities) ||
            typeof report.urgent !== "boolean" || !report.version) throw Error("TRIAGE_INVALID");
        resolve(report);
      } catch (error) { reject(error); }
    });
    req.once("error", reject);
    req.end(body);
  });
}

// Deliberately outside the membership/price/ledger paths. No session data
// crosses the socket, even when the same user also has a service trial open.
export function createTriageTrial({ cloudTest = false, production = false, readBody, sendJson, revalidate, media, testSocket,
  prepare = extractFrames, run = runTrial }) {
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
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") return error(415, "仅支持 JSON 提交");
    if (Number(req.headers["content-length"]) > ANALYSIS_BODY_LIMIT) return error(413, "照片合计不能超过 7 MB");
    calls = calls.filter(at => at > Date.now() - 3600000);
    if (inFlight || calls.length >= 40 || calls.filter(at => at > Date.now() - 60000).length >= 6) {
      return error(429, "试诊正在进行或次数过多，请稍后再试");
    }
    const actor = req.auth.account.id;
    const check = async () => {
      const auth = await revalidate(req);
      if (!allowed(auth) || actor !== auth.account.id) fail(403, "登录或权限已变化，请重新登录");
    };
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(85000)]);
    inFlight = true;
    try {
      let body;
      try { body = JSON.parse(await readBody(req, ANALYSIS_BODY_LIMIT)); }
      catch (cause) {
        if (cause?.statusCode === 413) return error(413, "照片合计不能超过 7 MB");
        return error(400, "提交内容格式不正确");
      }
      const { context, files } = triageInput(body);
      signal.throwIfAborted();
      const frames = await prepare(files, { ...media, trialDetail: true });
      await check();
      signal.throwIfAborted();
      calls.push(Date.now());
      const report = await run(fixture ? testSocket : socket, { context, frames }, signal);
      await check();
      signal.throwIfAborted();
      return reply(200, { ok: true, report });
    } catch (cause) {
      if (cause?.analysisFailure && cause.statusCode < 500) return error(cause.statusCode, cause.message);
      return error(503, "本次未能生成可靠的试诊结果，请稍后重试。若鱼在急喘，请立即加强供氧并检查循环。");
    } finally { inFlight = false; }
  }
  return { allowed, handle };
}
