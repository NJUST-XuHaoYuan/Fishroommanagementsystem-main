import { Activity, ChevronDown, CircleAlert, Fish, ScanLine } from "lucide-react";

type Cause = {
  id: string; name: string; basis: string; limits: string; care: string; avoid: string; sources: string[];
};
type Issue = {
  key: string; label: string; check: string; sources: string[]; possible: boolean; ids: string[];
};
type Scan = {
  source: string; limits?: string[]; overview: string; eyeTime: string; unseen: string[]; incomplete: boolean;
  visible: Array<{ region: string; level: "ok"; text: string; at: string }>;
  findings: Array<{ region: string; level: "seen" | "possible"; text: string; at: string }>;
};
export type TrialReply = {
  status: "insufficient" | "possible"; version: string; urgent: boolean; priority: string;
  answer: string; question: string; turn: number; changed: boolean; plan: boolean;
  issues?: Issue[]; missed?: number[];
  scans: Scan[]; timeline: number[]; unrelated: boolean;
  immediate: string[]; checks: string[]; possibilities: Cause[];
};

const nonempty = (v: unknown) => typeof v === "string" && !!v.trim();
const list = (v: unknown) => Array.isArray(v) && v.every(nonempty);
export function validReply(r: TrialReply, files: number, video: boolean) {
  return typeof r?.urgent === "boolean" && nonempty(r.answer) && nonempty(r.priority) &&
    typeof r.question === "string" && Number.isInteger(r.turn) && nonempty(r.version) &&
    Array.isArray(r.timeline) && (!video ? !r.timeline.length : r.timeline.length >= 3 && r.timeline.length <= 36 &&
      r.timeline.every((ms, i) => Number.isInteger(ms) && ms >= 0 && ms <= 180100 && (!i || ms > r.timeline[i - 1]))) &&
    (r.issues == null || Array.isArray(r.issues) && r.issues.every(v => v && list([v.key, v.label, v.check]) &&
      list(v.sources) && list(v.ids) && typeof v.possible === "boolean")) &&
    (r.missed == null || Array.isArray(r.missed) && r.missed.every(n => video && Number.isInteger(n) && n >= 1 && n <= 3)) &&
    Array.isArray(r.scans) && (r.unrelated ? !r.scans.length :
      video ? r.scans.length > 0 && r.scans.length <= 3 : r.scans.length === files) &&
    r.scans.every(s => s && nonempty(s.overview) && nonempty(s.source) && typeof s.eyeTime === "string" &&
      list(s.unseen) && (s.limits == null || list(s.limits)) && Array.isArray(s.visible) && s.visible.every(v => v && nonempty(v.region) &&
        v.level === "ok" && nonempty(v.text) && typeof v.at === "string") &&
      Array.isArray(s.findings) && s.findings.every(f => f && nonempty(f.text) &&
        nonempty(f.region) && typeof f.at === "string" && ["seen", "possible"].includes(f.level))) &&
    list(r.immediate) && list(r.checks) && Array.isArray(r.possibilities) && r.possibilities.length <= 21 &&
    r.status === (r.possibilities.length ? "possible" : "insufficient") &&
    r.possibilities.every(p => p && list([p.id, p.name, p.basis, p.limits, p.care, p.avoid]) && list(p.sources));
}
const summary = "group flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden";
const arrow = <ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" />;

function ScanResult({ scan }: { scan: Scan }) {
  return <div className="space-y-1.5 border-l-2 border-primary/30 pl-3 text-sm leading-6">
    <div className="flex flex-wrap items-center gap-1.5 font-medium text-primary">
      <ScanLine className="size-4" aria-hidden />{scan.source}所见
      {scan.eyeTime && <span className="text-xs font-normal text-muted-foreground">眼部参照约 {scan.eyeTime}</span>}
    </div>
    <p>{scan.overview}</p>
    {scan.findings.map((f, i) => <p key={i}>
      <strong className={f.level === "possible" ? "text-amber-800" : "text-primary"}>
        {f.region}{f.level === "possible" ? " · 待核实" : ""}
      </strong>{f.at && <span className="text-xs text-muted-foreground">（{f.at}）</span>}　{f.text}
    </p>)}
    {!!scan.limits?.length && <p className="text-muted-foreground">{scan.limits.join("。")}。</p>}
    {!!scan.unseen.length && <p className="text-muted-foreground">画面不足以判断{scan.unseen.join("、")}。</p>}
    {!!scan.visible.length && <details>
      <summary className="w-fit cursor-pointer py-1 text-primary">其他可见细节</summary>
      {scan.visible.map((v, i) => <p key={i} className="text-muted-foreground">
        <strong>{v.region}</strong>{v.at && <span className="text-xs">（{v.at}）</span>}　{v.text}
      </p>)}
    </details>}
    {scan.incomplete && <p className="text-amber-800">本轮独立细节复核未完成，眼部变化可补近照核对。</p>}
  </div>;
}

function IssueList({ issues, causes }: { issues: Issue[]; causes: Cause[] }) {
  if (issues.length < 2) return null;
  return <section aria-label="需同时核对的问题" className="space-y-2 border-y py-3 text-sm leading-6">
    <h4 className="font-semibold text-foreground">需要同时关注</h4>
    <ul className="space-y-2.5">
      {issues.map(item => {
        const names = causes.filter(c => item.ids.includes(c.id)).map(c => c.name);
        return <li key={item.label} className="border-l-2 border-primary/35 pl-3">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <strong className="text-primary">{item.label}</strong>
            <span className="text-xs text-muted-foreground">{item.sources.join("、")}{item.possible && " · 待核实"}</span>
          </div>
          <p>{item.check}</p>
          {!!names.length && <p className="text-muted-foreground">可能相关 · {names.join("、")}</p>}
        </li>;
      })}
    </ul>
    <p className="text-xs leading-5 text-muted-foreground">这些变化可能有共同原因，也可能是并存的问题。逐项核实，不要叠加用药。</p>
  </section>;
}

export function TimeLinks({ points, viewFrame }: { points: number[]; viewFrame: (seconds: number) => void }) {
  const links = (
    <div className="flex flex-wrap gap-1.5">
    {points.map(ms => <button key={ms} type="button" aria-label={"回看视频 " + ms + " 毫秒"}
      onClick={() => viewFrame(ms / 1000)} className="min-h-9 min-w-11 rounded-md bg-muted px-2 tabular-nums text-primary hover:bg-accent">
      {ms < 60000 ? (ms / 1000).toFixed(2) + " s" :
        Math.floor(ms / 60000) + ":" + ((ms % 60000) / 1000).toFixed(2).padStart(5, "0")}
    </button>)}
    </div>
  );
  return points.length <= 12 ? links : <details>
    <summary className={summary}>查看全部时间点{arrow}</summary>
    {links}
  </details>;
}

function CauseDetails({ item, open }: { item: Cause; open: boolean }) {
  return <details className="border-t" open={open}>
    <summary className={summary}><span>可能原因 · {item.name}</span>{arrow}</summary>
    <div className="space-y-2 pb-3 text-sm leading-6">
      <p>{item.basis}</p>
      <p className="text-muted-foreground">{item.limits}</p>
      <p><strong className="text-primary">若推测成立　</strong>{item.care}</p>
      <p><strong>注意避开　</strong>{item.avoid}</p>
      <details><summary className="w-fit cursor-pointer py-1 text-muted-foreground">查看依据</summary>
        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">{item.sources.map(s => <li key={s}>{s}</li>)}</ul>
      </details>
    </div>
  </details>;
}

export function FishTriageReply({ reply: r, viewFrame }: { reply: TrialReply; viewFrame: (seconds: number) => void }) {
  const showFirst = r.urgent || r.plan || r.possibilities.some(p => p.id === "injury");
  const actions = showFirst ? r.immediate : r.immediate.slice(1);
  return <article aria-label={"第 " + r.turn + " 轮回复"} className="min-w-0 space-y-3 text-[15px] leading-[1.75] [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-primary">
      <Fish className="size-5" aria-hidden />海森试诊
      {r.changed && <span className="text-xs font-normal text-muted-foreground">已按另一条鱼单独分析</span>}
    </div>
    {r.urgent && <div role="alert" className="space-y-1.5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm leading-6 text-red-950">
      <strong className="flex items-start gap-2"><CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />{r.priority}</strong>
      {actions.map(s => <p key={s}>{s}</p>)}
    </div>}
    {(!r.urgent || r.priority !== r.answer) && <p className="whitespace-pre-line">{r.answer}</p>}
    {r.unrelated && !r.answer.includes("可供判断的海水观赏鱼") && <p className="text-sm text-muted-foreground">本轮影像未提供可判断的海水鱼画面，只参考文字和此前的观察。</p>}
    <IssueList issues={r.issues || []} causes={r.possibilities} />
    {!!r.missed?.length && <p className="text-sm text-amber-800">视频第 {r.missed.join("、")} 段未能辨认出可供判断的鱼，不能据此判断该段正常。</p>}
    {r.scans.map(s => r.scans.length > 1 && r.timeline.length ?
      <details key={s.source} className="border-b">
        <summary className={summary}>{s.source}所见{arrow}</summary>
        <div className="pb-3"><ScanResult scan={s} /></div>
      </details> : <ScanResult key={s.source} scan={s} />)}
    {!!r.timeline.length && <div className="space-y-1 text-xs leading-5 text-muted-foreground">
      <p>本次对照 {r.timeline.length} 个时间点，可能漏掉短暂动作。点时间可回看原视频。</p>
      <TimeLinks points={r.timeline} viewFrame={viewFrame} />
    </div>}
    {!r.urgent && !!actions.length && <div className="space-y-1 text-sm leading-6">{actions.map(s => <p key={s}>{s}</p>)}</div>}
    {!!r.possibilities.length && <section aria-label="可能的病因与对应方案" className="border-b">
      {r.possibilities.length > 1 && <h4 className="pb-2 text-sm font-semibold">各项可能原因与对应处理</h4>}
      {r.possibilities.map((item, i) => <CauseDetails key={item.id} item={item} open={r.plan && (r.possibilities.length === 1 || i === 0 && (r.issues?.length ?? 0) < 2)} />)}
      {r.possibilities.length > 1 && <p className="pb-2 text-xs leading-5 text-muted-foreground">各方案只在对应条件成立时考虑，不要叠加使用。</p>}
    </section>}
    {r.question && <p className="font-medium">{r.question}</p>}
    <details>
      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
        <Activity className="size-3.5" aria-hidden />复查与判断依据<ChevronDown className="size-3.5" aria-hidden />
      </summary>
      <div className="space-y-2 pt-1 text-sm leading-6 text-muted-foreground">
        {!r.urgent && <p>{r.priority}</p>}
        {!showFirst && r.immediate[0] && <p>{r.immediate[0]}</p>}
        <ul className="list-disc space-y-1 pl-4">{r.checks.map(s => <li key={s}>{s}</li>)}</ul>
        <p className="text-xs leading-5">仅供初步判断。需要镜检或化验才能区分的情况，不能靠影像确诊。技能版本 {r.version}</p>
      </div>
    </details>
  </article>;
}
