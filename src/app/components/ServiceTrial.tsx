import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

// Load in the management origin using its HttpOnly cookie. The embedded
// application never receives an auth token via a URL, storage or postMessage.
export function ServiceTrial() {
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<"checking" | "ready" | "unavailable" | "login">("checking");
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    setStatus("checking");
    fetch("/api/dsh-trial/api/management/status", {
      cache: "no-store", credentials: "same-origin", signal: controller.signal,
      headers: { "X-Haisen": "studio" },
    }).then(async response => {
      const ok = response.ok && (await response.json()).integrated === true;
      if (live) setStatus(ok ? "ready" : [401, 403].includes(response.status) ? "login" : "unavailable");
    }).catch(() => { if (live) setStatus("unavailable"); }).finally(() => clearTimeout(timeout));
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [attempt]);
  if (status === "ready") {
    return <iframe title="AI 客服试聊" className="block h-full w-full border-0 bg-card"
      referrerPolicy="no-referrer" src="/api/dsh-trial/admin/#chat" />;
  }
  return <section className="flex h-full flex-col items-center justify-center gap-3 text-center" aria-live="polite">
    <h2 className="text-lg font-semibold">AI 客服试聊</h2>
    <p className="text-sm text-muted-foreground">{status === "checking" ? "正在打开试聊…" :
      status === "login" ? "请用 admin 账号重新登录管理系统。" : "试聊服务暂时无法连接。"}</p>
    {status !== "checking" && <button type="button" onClick={() => retry(value => value + 1)}
      className="inline-flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm">
      <RefreshCw size={15} />重新连接</button>}
  </section>;
}
