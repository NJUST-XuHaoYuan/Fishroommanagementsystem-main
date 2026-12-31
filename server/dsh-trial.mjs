// The web app and private trial share a user session, never a credential.
// All routes, even the HTML and scripts, run AFTER management authentication.
import { request } from "node:http";
import { createHmac } from "node:crypto";
import { customerIndex, customerView, searchCustomers, TrialProblem } from "./dsh-trial-customers.mjs";

const prefix = "/api/dsh-trial";
const get = new Set(["/admin/", "/api/state", "/api/history", "/api/agent-prompt", "/api/rule-versions", "/api/management/status"]);
const post = new Set([
  "management/customers", "management/customer", "answer", "session", "session-input", "reset",
  "learn", "replay", "web-note", "change", "rule-version", "showcase", "showcase/detail", "sync", "dsh", "audit", "model",
].map(key => "/api/" + key));
const withView = new Set(["answer", "session", "session-input", "learn", "replay", "web-note"].map(key => "/api/" + key));
const json = "application/json; charset=utf-8";
const secure = {
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "microphone=(), camera=(), geolocation=()",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'self'",
};

function allowed(auth) {
  return auth?.user?.role === "admin" && auth.user.username === "admin" &&
    auth.account?.username === "admin" && auth.account.accessRole === "admin" &&
    auth.account.accountEnabled === true && !!auth.account.id && !Object.hasOwn(auth.account, "inventoryOnlySiteIds");
}
function sameSite(req, cloudTest) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && !(site === "none" && req.method === "GET")) return false;
  const origin = req.headers.origin;
  if (!origin) return req.method === "GET";
  if (process.env.NODE_ENV !== "production" && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return true;
  return cloudTest ? origin === "https://test.marineforest.com.cn" :
    ["https://marineforest.com.cn", "https://www.marineforest.com.cn"].includes(origin);
}

function privateRequest(socketPath, path, owner, generation, body, signal) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: body ? "POST" : "GET", agent: false, signal, headers: {
      Host: "dsh.internal", Origin: "http://dsh.internal", "X-Haisen": "studio",
      "X-Trial-Owner": owner, "X-Trial-Generation": generation,
      ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
    }}, res => {
      const parts = [];
      let size = 0;
      res.on("error", reject);
      res.on("data", chunk => {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) res.destroy(new Error("Oversized response"));
        else parts.push(chunk);
      });
      res.on("end", () => {
        const status = res.statusCode;
        const type = res.headers["content-type"] || "";
        const expected = path === "/admin/" ? "text/html" : path.endsWith(".js") ? "text/javascript" :
          path.endsWith(".css") ? "text/css" : "application/json";
        if (status >= 200 && status < 300 && type.split(";")[0] === expected)
          resolve({ status, type: expected + "; charset=utf-8", bytes: Buffer.concat(parts) });
        else if (status >= 400 && status < 600 && type.split(";")[0] === "application/json")
          resolve({ status, type: json, bytes: Buffer.concat(parts) });
        else reject(new Error("Unexpected upstream response"));
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

export function createTrial({ secret, tokenFor, readBody, revalidate, snapshot, restoreCookie, cloudTest = false,
  socketPath = "/run/fishroom-dsh/desk.sock" }) {
  const sessions = new Map();
  const digest = value => createHmac("sha256", secret).update(value).digest("hex");
  async function customers(req, owner, force) {
    const prior = sessions.get(owner);
    const current = await snapshot(req, force ? undefined : prior?.version);
    if (!allowed(req.auth)) throw new TrialProblem("账号权限已变化。", 403);
    const index = current.data ? customerIndex(current.data, prior?.index) : prior?.index;
    if (!index) throw new TrialProblem("读取客户信息失败。", 503);
    clearTimeout(prior?.timer);
    const entry = { index, version: current.version, checked: Date.now() };
    entry.timer = setTimeout(() => { if (sessions.get(owner) === entry) sessions.delete(owner); }, 30 * 60000);
    entry.timer.unref();
    sessions.delete(owner);
    sessions.set(owner, entry);
    while (sessions.size > 4) {
      const id = sessions.keys().next().value;
      clearTimeout(sessions.get(id).timer);
      sessions.delete(id);
    }
    return entry;
  }
  let pending = 0;
  return async function handle(req, res, url) {
    const path = url.pathname.slice(prefix.length);
    const send = (status, output, type = json) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { ...secure, "Content-Type": type });
      res.end(Buffer.isBuffer(output) ? output : JSON.stringify(output));
    };
    const fail = (status, error) => send(status, { error });
    if (!allowed(req.auth) || !sameSite(req, cloudTest)) return fail(403, "此账号不能访问客服试聊。");
    // An already authenticated, same-origin admin may have lost only the
    // browser cookie. Mirror the same signed session, never extend its expiry
    // or let the embedded app receive credentials.
    if (path === "/session" && req.method === "POST" && !url.search) {
      if (!req.headers.origin || req.headers["x-haisen"] !== "studio" ||
          !/^Bearer /i.test(req.headers.authorization || "") || !restoreCookie) {
        return fail(403, "请从管理系统打开试聊。");
      }
      const header = restoreCookie(req);
      if (!header) return fail(401, "登录状态已过期。");
      res.setHeader("Set-Cookie", header);
      return send(200, { ok: true });
    }
    const asset = /^\/admin\/[a-z-]+\.(?:css|js)$/.test(path);
    const isPost = req.method === "POST";
    if (url.search || !(isPost ? post.has(path) : req.method === "GET" && (get.has(path) || asset)))
      return fail(404, "功能未开放。");
    if (path.startsWith("/api/") && req.headers["x-haisen"] !== "studio") return fail(403, "请从客服试聊页面操作。");
    if (isPost && req.headers["content-type"]?.split(";")[0] !== "application/json")
      return fail(415, "仅接受 JSON 请求。");
    if (pending >= 32) return fail(429, "试聊请求较多，请稍后再试。");
    pending++;
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    try {
      const token = tokenFor(req);
      if (!token) return fail(401, "请重新登录。");
      const owner = digest("dsh-owner:" + req.auth.account.id + ":" + token);
      const generation = digest("dsh-generation:" + owner).slice(0, 32);
      let body;
      if (isPost) {
        let input;
        try { input = JSON.parse(await readBody(req, path === "/api/change" ? 4250000 : 24 * 1024)); }
        catch (error) { return fail(error.statusCode === 413 ? 413 : 400, "请求体过大或格式错误。"); }
        if (!input || Array.isArray(input) || typeof input !== "object") return fail(400, "参数错误。");
        if (path === "/api/model" && input.action !== "check") return fail(403, "密钥由服务器管理。");
        if (path === "/api/management/customers" || path === "/api/management/customer" || (withView.has(path) && input.customer)) {
          const { index, checked } = await customers(req, owner, input.refresh === true);
          if (path === "/api/management/customers") return send(200, { ...searchCustomers(index, input.q), checked });
          const view = { ...customerView(index, input.customer, input.focus || "", checked), checked };
          if (path === "/api/management/customer") return send(200, view);
          // The browser sees the masked display identity separately. Even that
          // label and the order picker have no place in the model's input.
          body = JSON.stringify({ input, view: { customer: { ref: view.customer.ref }, focus: view.focus, context: view.context } });
          req.trialView = view;
        } else body = JSON.stringify({ input });
      }
      const reply = await privateRequest(socketPath, path, owner, generation, body,
        AbortSignal.any([abort.signal, AbortSignal.timeout(125000)]));
      if (isPost && !allowed(await revalidate(req))) return fail(403, "管理员权限已变化，请重新登录。");
      if (req.trialView && reply.status === 200 && (path === "/api/answer" || path === "/api/session")) {
        const data = JSON.parse(reply.bytes.toString());
        if (data.view) data.view = req.trialView;
        return send(reply.status, data);
      }
      send(reply.status, reply.bytes, reply.type);
    } catch (error) {
      if (error instanceof TrialProblem) return fail(error.status, error.message);
      if (error.statusCode === 403) return fail(403, "权限已变化，请重新登录。");
      fail(503, "客服试聊暂时不可用，请稍后重试。");
    } finally { pending--; }
  };
}
