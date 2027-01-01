import { useEffect, useRef, useState, type ReactNode } from "react";
import { Activity, ArrowLeft, ArrowRight, Camera, ChevronDown, CircleAlert, ImagePlus, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

type Photo = { file: File; url: string };
type Cause = {
  id: string; name: string; basis: string; limits: string; care: string; avoid: string; sources: string[];
};
type Report = {
  status: "insufficient" | "possible"; version: string; urgent: boolean; priority: string;
  observations: string[]; history: string[]; immediate: string[]; checks: string[]; possibilities: Cause[];
};
const blank = { species: "", symptoms: "", water: "", changes: "" };
const button = "min-h-11 sm:min-h-10";
const label = "mb-1.5 block text-sm font-medium";
const hint = "text-xs leading-5 text-muted-foreground";
const list = (value: unknown) => Array.isArray(value) && value.every(v => typeof v === "string" && v.trim());
function validReport(data: any): data is Report {
  return typeof data?.urgent === "boolean" && typeof data.priority === "string" && data.priority.trim() &&
    typeof data.version === "string" && [data.observations, data.history, data.immediate, data.checks].every(list) &&
    Array.isArray(data.possibilities) && data.possibilities.length <= 3 &&
    data.status === (data.possibilities.length ? "possible" : "insufficient") &&
    data.possibilities.every((p: Cause) => p && list([p.id, p.name, p.basis, p.limits, p.care, p.avoid]) && list(p.sources));
}

function encodedPhoto({ file }: Photo) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("照片读取失败，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

function ReportBody({ report, photos }: { report: Report; photos: ReactNode }) {
  return <div className="space-y-4 text-sm leading-6 [overflow-wrap:anywhere]">
    <div className={report.urgent ? "rounded-lg border border-red-200 bg-red-50 p-4 text-red-950" :
      "rounded-lg border border-primary/20 bg-primary/5 p-4"}>
      <div className="flex items-start gap-2">
        {report.urgent ? <CircleAlert className="mt-0.5 size-5 shrink-0 text-red-700" aria-hidden /> :
          <Activity className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />}
        <strong>{report.priority}</strong>
      </div>
      {report.immediate.map(value => <p key={value} className="mt-1.5 sm:pl-7">{value}</p>)}
    </div>
    <section className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 sm:gap-6 sm:p-5">
      <div className="min-w-0 space-y-2">
        <h3 className="font-medium">照片所见</h3>
        {photos}
        {report.observations.map((value, i) => <p key={i} className="text-muted-foreground">{value}</p>)}
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="font-medium">你提供的情况</h3>
        {report.history.map((value, i) => <p key={i} className="whitespace-pre-line text-muted-foreground">{value}</p>)}
      </div>
    </section>
    {report.possibilities.length > 0 && <section className="rounded-xl border bg-card">
      <div className="border-b p-4 sm:px-5">
        <h3 className="font-semibold">可能的病因与对应方案</h3>
        <p className="mt-1 text-muted-foreground">以下是推测，按目前线索排序。只在对应条件成立时考虑该方案，请勿叠加用药。</p>
      </div>
      <div className="divide-y">
        {report.possibilities.map((item, i) => <article key={item.id} className="space-y-3 p-4 sm:p-5">
          <h4 className="flex items-start gap-2 font-semibold text-primary">
            <span className="tabular-nums">{String(i + 1).padStart(2, "0")}</span>{item.name}
          </h4>
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[7rem_1fr] sm:gap-y-2">
            {[["支持线索", item.basis], ["还需区分", item.limits], ["若推测成立", item.care], ["注意避开", item.avoid]].map(([title, value]) =>
              <div key={title} className="contents">
                <dt className={"mt-1 font-medium sm:mt-0 " + (title === "若推测成立" ? "text-primary" : "text-muted-foreground")}>{title}</dt>
                <dd>{value}</dd>
              </div>)}
          </dl>
          <details className="group">
            <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground [&::-webkit-details-marker]:hidden">
              查看依据 <ChevronDown className="size-4 group-open:rotate-180" aria-hidden />
            </summary>
            <ul className="space-y-1 border-l-2 pl-3 text-muted-foreground">
              {item.sources.map(s => <li key={s}>{s}</li>)}
            </ul>
          </details>
        </article>)}
      </div>
    </section>}
    <section className="space-y-2 rounded-xl border bg-card p-4 sm:p-5">
      <h3 className="font-semibold">{report.status === "insufficient" ? "建议补充" : "下一步复查"}</h3>
      <ul className="list-disc space-y-1 pl-5 marker:text-primary">
        {report.checks.map(value => <li key={value}>{value}</li>)}
      </ul>
      {!report.urgent && <p className="mt-3 border-t pt-3 text-amber-900">出现急喘、失衡、病灶迅速扩大或同缸接连发病时，立即加强供氧、检查循环并尽快安排现场检查。</p>}
    </section>
    <p className={hint}>图文试诊仅供初步判断。需要镜检或化验才能区分的情况，不能凭照片确诊。技能版本 {report.version}</p>
  </div>;
}

export function FishTriageTrial() {
  const { state } = useStore();
  const [session] = useState(captureNewCustomerSession);
  const [fields, setFields] = useState(blank);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const urls = useRef(new Set<string>());
  const task = useRef<AbortController | null>(null);
  const check = () => isNewCustomerSessionCurrent(session, state.user);
  const dirty = photos.length > 0 || Object.values(fields).some(Boolean);
  const ready = photos.length > 0 && fields.symptoms.trim().length >= 2;

  function release(url: string) {
    URL.revokeObjectURL(url);
    urls.current.delete(url);
  }
  function clear() {
    task.current?.abort();
    task.current = null;
    urls.current.forEach(release);
    setBusy(false); setPreview(null); setFields(blank); setPhotos([]); setPhotoError(""); setError(""); setReport(null);
  }
  useEffect(() => {
    const stale = () => { if (!check()) { clear(); setError("登录已变化，已清空试诊内容，请重新登录。"); } };
    window.addEventListener("storage", stale);
    window.addEventListener("focus", stale);
    return () => {
      window.removeEventListener("storage", stale);
      window.removeEventListener("focus", stale);
      task.current?.abort();
      task.current = null;
      urls.current.forEach(release);
    };
  }, [session]);

  function add(files: FileList | null) {
    if (!files?.length || busy || report) return;
    setError("");
    const next = Array.from(files);
    if (next.length + photos.length > 3) return setPhotoError("一次最多选 3 张照片，请移除多余的照片后重选。");
    if (next.some(f => !f.size || !["image/jpeg", "image/png", "image/webp"].includes(f.type))) {
      return setPhotoError("请使用非空的 JPG、PNG 或 WebP 照片。");
    }
    if ([...photos.map(p => p.file), ...next].reduce((sum, f) => sum + f.size, 0) > 7 * 1024 * 1024) {
      return setPhotoError("照片合计超过 7 MB，请压缩或减少照片后重试。");
    }
    setPhotos([...photos, ...next.map(file => {
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      return { file, url };
    })]);
    setPhotoError("");
  }

  const scrollTop = () => requestAnimationFrame(() => {
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: "start" });
  });

  async function submit() {
    if (!ready || task.current) return;
    if (!check()) { clear(); setError("登录已变化，请重新登录。"); return; }
    if (!confirmWrite("确认提交这次试诊？", "将把所选照片和文字发给 DeepSeek，可能产生模型费用。请确认没有人脸、联系方式等隐私信息。管理系统不保存本次照片或报告，不扣会员积分。")) return;
    const controller = new AbortController();
    task.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 95000);
    setError(""); setPhotoError(""); setBusy(true);
    try {
      const files = await Promise.all(photos.map(encodedPhoto));
      if (task.current !== controller) return;
      if (!check()) { clear(); setError("登录已变化，请重新登录。"); return; }
      const response = await fetch("/api/fish-analysis/trial", {
        method: "POST", headers: authJsonHeaders(), signal: controller.signal, cache: "no-store", redirect: "error",
        body: JSON.stringify({ ...fields, files, consent: true }),
      });
      const data = await response.json().catch(() => null);
      if (task.current !== controller) return;
      const originRejected = response.status === 403 && data?.code === "TRIAGE_ORIGIN_REJECTED";
      if (!check() || response.status === 401 || (response.status === 403 && !originRejected)) {
        clear(); setError("登录或权限已变化，已清空试诊内容，请重新登录。"); return;
      }
      if (originRejected) {
        setError("当前访问来源未通过校验，照片和文字仍在本页。请核对管理系统网址后重试。");
        return;
      }
      if (!response.ok || data?.ok !== true || !validReport(data.report)) {
        throw new Error(typeof data?.error === "string" ? data.error : "没有收到完整报告，请稍后重试。");
      }
      setReport(data.report);
      scrollTop();
    } catch (cause) {
      if (task.current === controller) setError(controller.signal.aborted ? "本次等待超时，资料还在，请稍后重试。" :
        cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "网络连接中断，资料还在，请稍后重试。");
    } finally {
      window.clearTimeout(timer);
      if (task.current === controller) { task.current = null; setBusy(false); }
    }
  }
  const photoStrip = <div className="flex flex-wrap gap-3">
    {photos.map((photo, i) => <div key={photo.url} className="relative">
      <button type="button" className="block rounded-lg border bg-muted p-0.5" aria-label={"放大图 " + (i + 1)} onClick={() => setPreview(i)}>
        <img className="size-[76px] rounded-md object-contain sm:size-[92px]" src={photo.url} alt={"鱼只图 " + (i + 1)} />
        <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1.5 text-xs text-white">{i + 1}</span>
      </button>
      {!report && <button type="button" className="absolute -right-2 -top-2 grid size-11 place-items-center" disabled={busy}
        aria-label={"移除图 " + (i + 1)} onClick={() => {
          release(photo.url); setPhotos(photos.filter(p => p !== photo)); setPhotoError(""); setError("");
        }}><span className="grid size-6 place-items-center rounded-full border bg-card shadow-sm"><X size={14} /></span></button>}
    </div>)}
  </div>;

  return <div ref={top} tabIndex={-1} className="min-w-0 scroll-mt-20 space-y-4 pb-6 outline-none">
    {report ? <div id="triage-report" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold" role="status">{report.urgent ? "优先处理急症" : report.status === "insufficient" ? "暂不足以判断" : "图文试诊结果"}</h3>
        <div className="flex gap-2">
          <Button className={button} variant="outline" onClick={() => { setReport(null); scrollTop(); }}><ArrowLeft />补充资料</Button>
          <Button className={button} variant="ghost" onClick={() => { if (confirmWrite("清空照片、文字和本次结果？")) { clear(); scrollTop(); } }}>清空</Button>
        </div>
      </div>
      <ReportBody report={report} photos={photoStrip} />
    </div> : <>
      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm leading-6 text-amber-950">
        <CircleAlert className="mt-0.5 size-[18px] shrink-0" aria-hidden />
        <p><strong>急喘、浮头或失衡时</strong>，先增氧、检查循环和水温，暂停追加药物。多鱼同时异常或迅速恶化，不要等试诊结果。</p>
      </div>
      <form className="divide-y rounded-xl border bg-card" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 p-4 sm:p-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-7">
          <div className="min-w-0 space-y-3">
            <div className="flex items-center justify-between text-sm font-medium">
              <span>鱼只照片 <span className="text-destructive" aria-hidden>*</span></span>
              <span className={hint}>{photos.length} / 3 张</span>
            </div>
            <input ref={chooser} className="hidden" type="file" id="triage-files" accept="image/jpeg,image/png,image/webp" multiple
              onChange={e => { add(e.target.files); e.target.value = ""; }} />
            {photos.length > 0 && photoStrip}
            {photos.length < 3 && <button type="button"
              className={"flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-4 transition-colors hover:border-primary hover:bg-primary/5 " +
                (drag ? "border-primary bg-primary/5 " : "border-muted-foreground/45 bg-secondary/30 ") + (photos.length ? "min-h-20" : "min-h-40 sm:min-h-52")}
              onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
              onDrop={e => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }} onClick={() => chooser.current?.click()}>
              <ImagePlus className="size-7 text-primary" aria-hidden />
              <span className="text-sm font-medium text-primary">{photos.length ? "继续添加照片" : "选择或拖入照片"}</span>
              <span className={hint}>JPG、PNG、WebP，合计不超过 7 MB</span>
            </button>}
            {photoError && <p className="text-sm text-destructive" role="alert">{photoError}</p>}
            <p className={"flex gap-2 " + hint}><Camera className="mt-0.5 size-4 shrink-0" aria-hidden />白光下拍清整条鱼和异常部位。拍同一条鱼的不同角度，避免反光和滤镜。</p>
          </div>
          <div className="min-w-0 space-y-4">
            <div><label className={label} htmlFor="triage-species">鱼种 <span className={hint}>选填</span></label>
              <Input id="triage-species" placeholder="例如蓝吊、公子小丑" value={fields.species} autoComplete="off" maxLength={36}
                onChange={e => setFields({ ...fields, species: e.target.value })} /></div>
            <div><label className={label} htmlFor="triage-symptoms">异常描述 <span className="text-destructive" aria-hidden>*</span></label>
              <Textarea id="triage-symptoms" required minLength={2} maxLength={800} className="min-h-28" value={fields.symptoms}
                placeholder="从什么时候开始？哪里有变化？呼吸和吃食怎么样？同缸还有几条鱼异常？" onChange={e => setFields({ ...fields, symptoms: e.target.value })} /></div>
            <div><label className={label} htmlFor="triage-water">水质记录 <span className={hint}>选填</span></label>
              <Textarea id="triage-water" value={fields.water} maxLength={240} placeholder="水温、盐度或比重、pH、氨的读数和单位" onChange={e => setFields({ ...fields, water: e.target.value })} /></div>
            <div><label className={label} htmlFor="triage-changes">近期变化与用药 <span className={hint}>选填</span></label>
              <Textarea id="triage-changes" value={fields.changes} maxLength={240} placeholder="新鱼、换水、追咬、用药时间，是否有珊瑚或独立治疗缸" onChange={e => setFields({ ...fields, changes: e.target.value })} /></div>
          </div>
        </fieldset>
        <div className="space-y-3 p-4 sm:p-5">
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <p className={"flex items-start gap-2 " + hint}><ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>仅限管理员测试，不扣会员积分。照片和文字将提交给 DeepSeek，请先去除隐私信息。<br />管理系统不留存本次照片和报告。分析结果仅供初步判断。</span></p>
            <div className="flex items-center gap-2">
              <Button className={button} type="button" variant="ghost" disabled={!dirty || busy}
                onClick={() => { if (confirmWrite("清空已填写的资料和照片？")) clear(); }}>清空</Button>
              <Button className={button + " flex-1 sm:flex-none"} type="submit" disabled={!ready || busy}>
                {busy ? <><LoaderCircle className="motion-safe:animate-spin" />正在分析…</> : <>开始试诊<ArrowRight /></>}
              </Button>
            </div>
          </div>
          {busy && <p role="status" className="text-sm text-primary">正在核对照片和描述，请保持页面打开，不必重复提交。</p>}
        </div>
      </form>
    </>}
    {preview !== null && photos[preview] && <Dialog open onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent className="sm:max-w-3xl" aria-describedby={undefined}>
        <DialogTitle>鱼只图 {preview + 1}</DialogTitle>
        <img className="max-h-[70dvh] w-full object-contain" alt={"鱼只图 " + (preview + 1)} src={photos[preview].url} />
      </DialogContent>
    </Dialog>}
  </div>;
}
