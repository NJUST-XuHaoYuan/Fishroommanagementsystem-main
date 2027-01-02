import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CirclePause, KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { useStore } from "../store";
import { authHeaders, authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { FishTriageTrial } from "./FishTriageTrial";
import { LocalFishSearch } from "./LocalFishSearch";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Switch } from "./ui/switch";

type Settings = {
  revision: number; price: number; enabled: boolean; model: string; trialAvailable?: boolean;
  available: boolean; configured: boolean; testedAt: string | null;
};
type Change = { action: "connect"; apiKey?: string } | { action: "remove" }
  | { action: "save"; price: number; enabled: boolean };
const time = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" });
const button = "min-h-11 sm:min-h-9";
const description = "text-sm leading-6 text-muted-foreground";

export function FishAnalysisSettings() {
  const { state } = useStore();
  const admin = state.user?.role === "admin";
  const [session] = useState(captureNewCustomerSession);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tab, setTab] = useState("trial");
  const [online, setOnline] = useState(false);
  const [price, setPrice] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operation, setOperation] = useState("");
  const [stale, setStale] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const dirty = settings && (String(settings.price) !== price || settings.enabled !== enabled);
  const busy = !!operation;
  const blocked = busy || stale;
  const validPrice = /^[1-9]\d{0,5}$/.test(price) && Number(price) <= 100000;

  useEffect(() => {
    if (admin) void run();
    return () => { current.current?.abort(); current.current = null; };
  }, [admin]);

  // Both conversations must be discarded if either request reports revoked access.
  function lostAccess() {
    current.current?.abort();
    current.current = null;
    setOperation("");
    setSettings(null);
    setTab("trial");
    setOnline(false);
    setError("登录或权限已变化，已清空对话内容，请重新登录。");
  }

  async function run(change?: Change) {
    if (current.current || (change && (!settings || stale))) return;
    const controller = new AbortController();
    current.current = controller;
    const timer = window.setTimeout(() => controller.abort(), change?.action === "connect" ? 35000 : 15000);
    setOperation(change?.action ?? "load");
    setError("");
    setNotice("");
    const check = () => admin && isNewCustomerSessionCurrent(session, state.user);
    let uncertain = !!change;
    try {
      if (!check()) throw new Error("登录已变化，请重新登录。");
      const response = await fetch("/api/fish-analysis/settings", {
        method: change ? "POST" : "GET", signal: controller.signal, cache: "no-store", redirect: "error",
        headers: change ? authJsonHeaders() : authHeaders(),
        body: change ? JSON.stringify({ ...change, revision: settings!.revision }) : undefined,
      });
      const payload = await response.json().catch(() => null);
      if (current.current !== controller) return;
      if (!check() || response.status === 401 || response.status === 403) {
        setSettings(null);
        throw new Error("登录或权限已变化，请重新登录。");
      }
      if (!response.ok || payload?.ok !== true) {
        uncertain = response.status === 409 || response.status >= 500;
        throw new Error(typeof payload?.error === "string" ? payload.error : "无法确认设置，请刷新。");
      }
      const next = payload.settings;
      if (!next || !Number.isSafeInteger(next.price) || next.price < 1 || !Number.isSafeInteger(next.revision) ||
          !["available", "configured", "enabled"].every(field => typeof next[field] === "boolean") ||
          typeof next.model !== "string" || (next.testedAt && !Number.isFinite(Date.parse(next.testedAt)))) {
        throw new Error("设置不完整，请刷新重试。");
      }
      setStale(false);
      setSettings(next);
      const retainDraft = change?.action === "connect" && dirty;
      if (!retainDraft) setPrice(String(next.price));
      setEnabled(retainDraft && !change.apiKey ? enabled : next.enabled);
      if (input.current) input.current.value = "";
      if (change) setNotice(change.action === "remove" ? "密钥已移除，服务已暂停。" : change.action === "connect"
        ? "识图测试通过。" + (retainDraft ? "服务设置的修改还未保存。" : next.enabled ? "服务已开启。" : "密钥已加密保存。开启后，请保存服务设置。")
        : next.enabled ? `已开启，每份有效报告收取 ${next.price} 积分。` : "设置已保存，服务处于关闭状态。");
    } catch (cause) {
      if (current.current !== controller) return;
      if (uncertain) setStale(true);
      setError(uncertain ? "操作结果未确认，请先刷新查看最新设置。" :
        cause instanceof Error && !(cause instanceof TypeError) && !controller.signal.aborted ? cause.message : "网络连接失败，请重新读取设置。");
    } finally {
      window.clearTimeout(timer);
      if (current.current === controller) {
        current.current = null;
        setOperation("");
      }
    }
  }

  function connect() {
    const key = input.current?.value.trim();
    if (!key && !settings?.configured) {
      setError("请先填写 DeepSeek API 密钥。");
      input.current?.focus();
      return;
    }
    if (!confirmWrite("确认发送测试图？", "将调用一次 DeepSeek 识图，可能产生模型费用。不会扣会员积分。" +
        (key && settings?.configured ? "通过后会替换旧密钥并暂停分析，需重新开启。" : ""))) return;
    if (input.current) input.current.value = "";
    void run({ action: "connect", ...(key ? { apiKey: key } : {}) });
  }

  if (!admin) return null;
  const hasTrial = settings?.trialAvailable === true;
  const trial = hasTrial && tab !== "settings";
  return <div className={trial ? "fr-stack mx-auto h-full w-full max-w-5xl" : "fr-stack max-w-4xl"}>
    <div className="fr-page-head shrink-0">
      <h2 className={hasTrial ? "fishroom-page-title hidden sm:block" : "fishroom-page-title"}>AI 鱼病分析</h2>
      {hasTrial && <Tabs value={tab} onValueChange={setTab} className="w-full sm:w-auto">
        <TabsList aria-label="鱼病分析功能" className="w-full">
          <TabsTrigger className="px-1.5 sm:px-4" value="trial" id="fish-trial-tab" aria-controls="fish-trial-panel">对话试诊</TabsTrigger>
          <TabsTrigger className="px-1.5 sm:px-4" value="identify" id="fish-identify-tab" aria-controls="fish-identify-panel">海水鱼识别</TabsTrigger>
          <TabsTrigger className="px-1.5 sm:px-4" value="settings" id="fish-settings-tab" aria-controls="fish-settings-panel">服务设置</TabsTrigger>
        </TabsList>
      </Tabs>}
      {!hasTrial && <Button size="icon" variant="outline" disabled={busy} aria-label="刷新分析设置" onClick={() => {
        if ((!dirty && !input.current?.value) || confirmWrite("放弃未保存的修改并刷新？")) void run();
      }}><RefreshCw aria-hidden /></Button>}
    </div>
    {hasTrial && (["trial", "identify"] as const).map(mode =>
      <div key={mode} role="tabpanel" className="min-h-0 flex-1" id={`fish-${mode}-panel`}
        aria-labelledby={`fish-${mode}-tab`} hidden={tab !== mode}>
        {mode === "trial" ? <FishTriageTrial mode="trial" active={tab === mode} onLostAccess={lostAccess} /> :
          <div className="flex h-full min-h-0 flex-col gap-2">
            <div role="group" aria-label="识别方式" className="flex shrink-0 flex-wrap gap-2">
              <Button size="sm" variant={online ? "outline":"default"} aria-pressed={!online}
                onClick={()=>setOnline(false)}>本地查图</Button>
              <Button size="sm" variant={online ? "default":"outline"} aria-pressed={online}
                onClick={()=>setOnline(true)}>DeepSeek 联网识别</Button>
              {online && <span className="self-center text-xs text-muted-foreground">发送会使用外部模型并产生费用</span>}
            </div>
            <div hidden={online} className="min-h-0 flex-1">
              <LocalFishSearch active={tab === mode && !online} onLostAccess={lostAccess} />
            </div>
            <div hidden={!online} className="min-h-0 flex-1">
              <FishTriageTrial mode="identify" active={tab === mode && online} onLostAccess={lostAccess} />
            </div>
          </div>}
      </div>)}
    <div className={trial ? "hidden" : "fr-stack"} role={hasTrial ? "tabpanel" : undefined} id="fish-settings-panel"
      aria-labelledby={hasTrial ? "fish-settings-tab" : undefined}>
    {hasTrial && <Button className="self-end" variant="outline" disabled={busy} onClick={() => {
      if ((!dirty && !input.current?.value) || confirmWrite("放弃未保存的修改并刷新？")) void run();
    }}><RefreshCw aria-hidden />刷新分析设置</Button>}
    {error && <div className="flex flex-wrap items-center justify-between gap-2 border p-3 text-sm text-destructive" role="alert">
      {error}{(stale || !settings) && <Button variant="outline" disabled={busy} onClick={() => run()}>重新读取</Button>}
    </div>}
    {notice && <p className="text-sm text-emerald-800" role="status">{notice}</p>}
    {!settings && !error && <div className="h-64 animate-pulse rounded-lg bg-muted" aria-label="读取设置中" />}
    {hasTrial && <p className={description}>这里是会员服务设置。管理员可直接使用对话试诊和海水鱼识别，无需开启会员服务。</p>}
    {settings && <div className="divide-y rounded-xl border bg-card text-card-foreground">
      <section className="space-y-4 p-4 sm:p-6" aria-labelledby="vision-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="vision-title" className="flex items-center gap-2 font-medium"><KeyRound size={18} aria-hidden />DeepSeek 接口</h3>
          <span className={`flex items-center gap-1.5 text-sm ${settings.configured ? "text-emerald-800" : "text-muted-foreground"}`}>
            {settings.configured ? <CheckCircle2 size={16} aria-hidden /> : <CirclePause size={16} aria-hidden />}
            {!settings.available ? "当前环境未开放" : settings.configured ? "识图测试已通过" : "未配置"}
          </span>
        </div>
        <div className="space-y-1">
          <p className="text-sm">图像模型　<span className="font-medium">{settings.model}</span></p>
          {settings.testedAt && <p className={description}>上次测试　{time.format(new Date(settings.testedAt))}</p>}
        </div>
        {!settings.available ? <p className={description}>此环境未启用小程序密钥或外部调用，可预设积分单价。</p> :
        <div className="space-y-2">
          <label className="block text-sm font-medium" htmlFor="vision-key">API 密钥</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id="vision-key" type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false}
              ref={input} maxLength={256} disabled={blocked} className="min-h-11 min-w-0 flex-1 sm:min-h-9"
              placeholder={settings.configured ? "已保存，留空可测试现有密钥" : "粘贴 DeepSeek API 密钥"} />
            <Button className={button} disabled={blocked} variant="outline" onClick={connect}>
              {operation === "connect" ? "正在识别测试图…" : "测试连接并保存"}
            </Button>
            {settings.configured && <Button className={button + " text-destructive"} variant="ghost" disabled={blocked}
              onClick={() => { if (confirmWrite("确认移除密钥并暂停服务？", "会员仍可查看以往的报告。")) void run({ action: "remove" }); }}>
              <Trash2 aria-hidden />移除密钥
            </Button>}
          </div>
          <p className={description}>密钥加密保存，不能查看明文。测试只发送一张双色图，不使用会员照片。</p>
        </div>}
      </section>
      <section className="space-y-5 p-4 sm:p-6" aria-labelledby="billing-title">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 id="billing-title" className="font-medium">小程序分析服务</h3>
            <p className={description}>{settings.enabled ? "当前已开放" : settings.configured ? "当前已暂停" : "通过识图测试后可开启"}</p>
          </div>
          <Switch checked={enabled} disabled={blocked || !settings.configured} onCheckedChange={setEnabled} aria-label="开启小程序分析" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="analysis-price" className="mr-3 text-sm font-medium">每份有效报告</label>
          <Input id="analysis-price" className="min-h-11 w-28 text-right tabular-nums sm:min-h-9" inputMode="numeric"
            value={price} maxLength={6} disabled={blocked} onChange={e => setPrice(e.target.value)} aria-invalid={!validPrice} />
          <span className="text-sm">积分</span>
        </div>
        {!validPrice && <p role="alert" className="text-sm text-destructive">请输入 1 到 100000 之间的整数。</p>}
        <p className={description}>生成报告后计费。上传失败、资料不足、分析失败和重看报告均不扣分。调整单价或暂停服务时，尚未完成的分析将停止结算。</p>
        <Button className={button + " w-full sm:w-auto"} disabled={blocked || !dirty || !validPrice} onClick={() => {
          if (input.current?.value) { setError("请先测试并保存新密钥，或清空密钥框后保存服务设置。"); return; }
          if (confirmWrite("确认保存服务设置？", enabled ? `开启会员分析，每份有效报告收取 ${price} 积分。` : `暂停会员分析，保留每次 ${price} 积分的设置。`)) {
            void run({ action: "save", price: Number(price), enabled });
          }
        }}>{operation === "save" ? "保存中…" : "保存服务设置"}</Button>
      </section>
    </div>}
    </div>
  </div>;
}
