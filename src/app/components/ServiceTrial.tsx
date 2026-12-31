import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { authHeaders } from "../utils/authSession";

const messages = {
  checking: "正在打开试聊…",
  login: "管理系统登录已过期，请重新登录。",
  denied: "当前账号没有试聊权限，仅限 admin 管理员。",
  cookie: "浏览器未保存登录状态。请允许本站使用 Cookie 后重试。",
  unavailable: "客服试聊暂时无法连接。",
};
type TrialState = keyof typeof messages | "ready";

// A frame navigation cannot attach an Authorization header. Restore a missing
// cookie on the encrypted management site, then test it exactly as the frame will.
export async function checkTrialSession(signal: AbortSignal): Promise<TrialState> {
  const options = { cache: "no-store", credentials: "same-origin", redirect: "error", signal } as const;
  const headers = { "X-Haisen": "studio" };
  const check = () => fetch("/api/dsh-trial/api/management/status", { ...options, headers });
  let response = await check();
  if (response.status === 401 || response.status === 403) {
    const auth = authHeaders();
    if (!auth.Authorization) return response.status === 401 ? "login" : "denied";
    const restore = await fetch("/api/dsh-trial/session", {
      ...options, method: "POST", headers: { ...headers, ...auth },
    });
    if (!restore.ok) return restore.status === 401 ? "login" : restore.status === 403 ? "denied" : "unavailable";
    response = await check();
    if (response.status === 401) return "cookie";
  }
  if (response.status === 403) return "denied";
  return response.ok && (await response.json()).integrated === true ? "ready" : "unavailable";
}

export function ServiceTrial() {
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<TrialState>("checking");
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    setStatus("checking");
    checkTrialSession(controller.signal)
      .then(result => { if (live) setStatus(result); })
      .catch(() => { if (live) setStatus("unavailable"); })
      .finally(() => clearTimeout(timeout));
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [attempt]);
  if (status === "ready") {
    return <iframe title="AI 客服试聊" className="block h-full w-full border-0 bg-card"
      referrerPolicy="no-referrer" src="/api/dsh-trial/admin/#chat" />;
  }
  return <section className="flex h-full flex-col items-center justify-center gap-3 text-center" aria-live="polite">
    <h2 className="text-lg font-semibold">AI 客服试聊</h2>
    <p className="text-sm text-muted-foreground">{messages[status]}</p>
    {status !== "checking" && <button type="button" onClick={() => status === "login" ? window.location.reload() : retry(value => value + 1)}
      className="inline-flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm">
      <RefreshCw size={15} />{status === "login" ? "重新登录" : "重新连接"}</button>}
  </section>;
}
