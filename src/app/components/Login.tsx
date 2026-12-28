import { useState } from "react";
import brandLogo from "../../assets/marine-forest-logo.jpg";
import { useStore } from "../store";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Button } from "./ui/button";
import { toast } from "sonner";
import { saveAuthSession } from "../utils/authSession";
import { ArrowRight, Loader2 } from "lucide-react";

export function Login() {
  const { setState } = useStore();
  const [u, setU] = useState("admin");
  const [p, setP] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const submit = async () => {
    if (loggingIn) return;
    const username = u.trim();
    if (!username || !p) {
      toast.error("请输入用户名和密码");
      return;
    }
    setLoggingIn(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: p }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        toast.error("用户名或密码错误");
        return;
      }
      if (response.status === 429 || response.status === 503) {
        toast.error("登录服务繁忙，请稍后重试");
        return;
      }
      if (!response.ok || !result.ok || !result.user) throw new Error("登录请求失败");
      const user = {
        username: String(result.user.username ?? ""),
        role: result.user.role === "admin" ? "admin" as const : result.user.role === "finance" ? "finance" as const : "staff" as const,
        ...(Array.isArray(result.user.visibleSiteIds) && result.user.visibleSiteIds.length > 0
          ? { visibleSiteIds: result.user.visibleSiteIds.map((item: unknown) => String(item ?? "").trim()).filter(Boolean) }
          : {}),
      };
      saveAuthSession(user, typeof result.token === "string" ? result.token : undefined, result.expiresAt);
      setState((s) => ({ ...s, user }));
      toast.success(`欢迎，${user.username}`);
    } catch {
      toast.error("暂时无法登录，请检查网络后重试");
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <main className="fishroom-login grid place-items-center px-4 py-6 sm:px-8">
      <div className="fishroom-login-panel grid w-full max-w-[31rem] overflow-hidden rounded-2xl bg-card md:max-w-[70rem] md:grid-cols-[1.14fr_1fr]">
        <div
          aria-hidden="true"
          className="h-[clamp(10rem,25svh,15rem)] bg-cover bg-center md:h-auto"
          style={{ backgroundImage: "url('/assets/hero-carousel/hero-05.jpg')" }}
        />
        <section aria-labelledby="login-title" className="px-6 py-8 sm:p-12 lg:p-16">
          <div className="flex items-center gap-4">
            <div className="fishroom-login-logo-mark size-16 shrink-0 sm:size-20">
              <img src={brandLogo} alt="Marine Forest" className="size-full object-contain" />
            </div>
            <div>
              <h1 id="login-title" className="text-xl font-bold leading-snug sm:text-2xl">海水鱼房管理系统</h1>
              <p className="mt-1 text-sm text-muted-foreground">员工登录</p>
            </div>
          </div>

          <form method="post" className="mt-9 grid gap-5" aria-busy={loggingIn} onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}>
            <div className="grid gap-2">
              <Label htmlFor="u">用户名</Label>
              <Input id="u" className="h-13 px-4" placeholder="请输入用户名" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="p">密码</Label>
              <Input
                id="p"
                type="password"
                className="h-13 px-4"
                placeholder="请输入密码"
                value={p}
                onChange={(e) => setP(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            <Button type="submit" className="mt-2 h-13 w-full text-base" disabled={loggingIn}>
              {loggingIn ? <>正在登录… <Loader2 className="size-4 animate-spin" /></> : <>登录后台 <ArrowRight className="size-4" /></>}
            </Button>
            <p className="text-center text-sm text-muted-foreground">忘记密码或没有账号？请联系管理员</p>
          </form>
        </section>
      </div>
    </main>
  );
}
