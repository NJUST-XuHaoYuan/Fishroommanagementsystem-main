import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, CircleAlert, Fish, ImagePlus, LoaderCircle, Play, ScanLine, ShieldCheck, Square, SquarePen, Video, X } from "lucide-react";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { FishTriageReply, validReply, type TrialReply } from "./FishTriageReply";
import { FishIdentificationReply, validIdentification, type IdentificationReply } from "./FishIdentificationReply";

type Media = { file: File; url: string; video: boolean; duration?: number };
type Exchange = { text: string; media: Media[]; reply: TrialReply | IdentificationReply };
type Preview = { item: Media; title: string; seek?: number };
type Message = { mode?: "identify"; consent: true; message: string; continuation: string };

const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const videoTypes = ["video/mp4", "video/quicktime", "video/x-m4v"];
const isVideo = (f: File) => videoTypes.includes(f.type) || (!f.type && /\.(mov|mp4)$/i.test(f.name));
const hint = "text-xs leading-5 text-muted-foreground";
const tool = "min-h-11 gap-1.5 px-2 text-sm text-secondary-foreground sm:min-h-10";
const textLimit = 1200;

// Keep large video outside JSON/FileReader. This one-shot Blob contains no
// filename. Progress here means bytes sent, not completion of analysis.
function sendVideo(file: File, message: Message, signal: AbortSignal,
  reportProgress: (percent: number) => void): Promise<Response> {
  signal.throwIfAborted();
  const meta = new TextEncoder().encode(JSON.stringify({ kind: "video", ...message }));
  const prefix = new DataView(new ArrayBuffer(4));
  prefix.setUint32(0, meta.byteLength);
  const body = new Blob([prefix, meta, file], { type: "application/octet-stream" });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/fish-analysis/trial");
    for (const [key, value] of Object.entries(authJsonHeaders())) {
      if (key.toLowerCase() !== "content-type") xhr.setRequestHeader(key, value);
    }
    xhr.setRequestHeader("Content-Type", body.type);
    const stop = () => xhr.abort();
    signal.addEventListener("abort", stop, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", stop);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) reportProgress(Math.min(99, Math.floor(event.loaded * 100 / event.total)));
    };
    xhr.upload.onload = () => reportProgress(100);
    xhr.onerror = xhr.onabort = () => reject(new Error("视频传输中断，已保留本次消息。"));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status > 599 || xhr.status === 204 ||
          (xhr.responseURL && new URL(xhr.responseURL).origin !== location.origin)) {
        reject(new Error("没有收到有效回复，已保留本次消息。")); return;
      }
      resolve(new Response(xhr.responseText, { status: xhr.status }));
    };
    xhr.send(body);
  });
}


async function encode({ file }: Media, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal.addEventListener("abort", stop, { once: true });
    reader.onloadend = () => signal.removeEventListener("abort", stop);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onabort = reader.onerror = () => reject(new Error("影像读取未完成，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

function Attachments({ items, show, remove, measured }: {
  items: Media[]; show: (preview: Preview) => void; remove?: (i: number) => void;
  measured?: (url: string, duration: number) => void;
}) {
  return <div className={"flex flex-wrap gap-2 " + (remove ? "py-1.5" : "justify-end")}>
    {items.map((item, i) => {
      const title = item.video ? "视频" : "图 " + (i + 1);
      return <div className="relative" key={item.url}>
        <button type="button" aria-label={"查看" + title} onClick={() => show({ item, title })}
          className={"relative block overflow-hidden rounded-lg border bg-muted " + (remove ? "size-16 sm:size-20" : "size-[76px] sm:size-28")}>
          {item.video ? <>
            <video className="size-full object-cover" preload="metadata" src={item.url} muted playsInline
              onLoadedMetadata={e => measured?.(item.url, e.currentTarget.duration)} />
            <Play className="absolute inset-0 m-auto size-7 rounded-full bg-black/60 p-1.5 text-white" aria-hidden />
          </> : <img className="size-full object-contain" alt={title} src={item.url} />}
          <span className="absolute bottom-0 left-0 rounded-tr-md bg-black/65 px-1.5 py-0.5 text-xs text-white">{title}</span>
        </button>
        {remove && <button type="button" aria-label={"移除" + title} onClick={() => remove(i)}
          className="absolute -right-1.5 -top-1.5 grid size-8 place-items-center rounded-full border bg-card text-muted-foreground hover:text-destructive">
          <X className="size-4" aria-hidden />
        </button>}
      </div>;
    })}
  </div>;
}

function Welcome({ identify }: { identify: boolean }) {
  if (identify) return <div className="m-auto w-full max-w-xl py-4 text-center sm:py-8">
    <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-accent text-primary">
      <ScanLine aria-hidden className="size-8" strokeWidth={1.6} />
    </div>
    <h3 className="text-xl font-semibold tracking-tight">这是什么鱼？</h3>
    <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
      先发照片或视频，尽量拍清侧面全身和尾鳍。<br />我会按位置逐条看鱼，对照海森品种库的实拍图，再回看原画面核对相似种。
    </p>
  </div>;
  return <div className="m-auto w-full max-w-xl py-4 text-center sm:py-8">
    <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-accent text-primary">
      <Fish aria-hidden className="size-8" strokeWidth={1.6} />
    </div>
    <h3 className="text-xl font-semibold tracking-tight">这条鱼怎么了？</h3>
    <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
      直接描述情况，或发照片、视频。<br />我会检查整个画面，分开说明需要留意的变化。
    </p>
    <div className="mx-auto mt-6 flex max-w-md items-start gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-left text-sm leading-6 text-amber-950">
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />
      <p>若有急喘、浮头或失衡，先增氧、检查循环和水温。多条鱼同时异常时不要等待回复。</p>
    </div>
  </div>;
}

export function FishTriageTrial({ mode, active, onLostAccess }: {
  mode: "trial" | "identify"; active: boolean; onLostAccess: () => void;
}) {
  const identify = mode === "identify";
  const prefix = identify ? "identify" : "triage";
  const messageLabel = identify ? "识别消息" : "试诊消息";
  const { state } = useStore();
  const [session] = useState(captureNewCustomerSession);
  const [turns, setTurns] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState("");
  const [items, setItems] = useState<Media[]>([]);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const photos = useRef<HTMLInputElement>(null);
  const videos = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLDivElement>(null);
  const continuation = useRef("");
  const urls = useRef(new Set<string>());
  const task = useRef<AbortController | null>(null);
  const check = () => isNewCustomerSessionCurrent(session, state.user);
  const dirty = !!(items.length || draft || turns.length || busy);
  const video = !!items[0]?.video;
  // Unsupported HEVC playback in the browser does not block server decoding.
  const duration = items[0]?.duration;
  const badLength = duration != null && Number.isFinite(duration) && duration > 0 && (duration < 1 || duration > 180.1);
  const needMedia = identify && !turns.length && !items.length;
  const ready = active && !needMedia && !badLength && !expired && !busy && !!(items.length || draft.trim());
  const kind = video ? "video" : items.length ? "photo" : "text";

  function release(url: string) {
    URL.revokeObjectURL(url);
    urls.current.delete(url);
  }
  function discard() {
    task.current?.abort();
    task.current = null;
    urls.current.forEach(release);
    continuation.current = "";
  }
  function clear() {
    discard();
    setPreview(null); setBusy(false); setError(""); setDraft(""); setItems([]); setTurns([]);
    setExpired(false); setDrag(false);
  }
  function lostAccess() {
    clear(); onLostAccess();
  }
  useEffect(() => {
    const stale = () => { if (!check()) lostAccess(); };
    window.addEventListener("storage", stale);
    window.addEventListener("focus", stale);
    window.addEventListener("pageshow", stale);
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("storage", stale);
      window.removeEventListener("focus", stale);
      window.removeEventListener("pageshow", stale);
      window.removeEventListener("pagehide", clear);
      discard();
    };
  }, [session]);

  useLayoutEffect(() => {
    if (!active) {
      if (task.current) stop();
      setDrag(false);
      setPreview(null);
    }
  }, [active]);

  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (busy) el.scrollTop = el.scrollHeight;
    else if (last.current) el.scrollTop += last.current.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
  }, [turns, busy]);

  function add(files: File[]) {
    if (!active || !files.length || busy) return;
    const all = [...items.map(m => m.file), ...files];
    const clip = all.some(isVideo);
    if (clip && all.length !== 1) return setError("视频请单独发送，照片可以接着补发。");
    if (all.length > 3) return setError("每条消息最多 3 张照片，可以分次发送。");
    if (files.some(f => !f.size || (!isVideo(f) && !imageTypes.includes(f.type)))) {
      return setError("请使用 JPG、PNG、WebP 照片或 MP4、MOV 视频。");
    }
    if (all.reduce((sum, f) => sum + f.size, 0) > (clip ? 300 : 7) * 1024 * 1024) {
      return setError(clip ? "视频超过 300 MB，请剪短或压缩后重试。" : "照片合计超过 7 MB，请压缩或分次发送。");
    }
    setError("");
    setItems([...items, ...files.map(file => {
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      return { file, url, video: isVideo(file) };
    })]);
  }

  function stop() {
    task.current?.abort(); task.current = null;
    setBusy(false); setError("已停止，消息保留在输入框里。");
  }
  async function submit() {
    if (!ready || task.current) return;
    if (!check()) { lostAccess(); return; }
    if ((!turns.length || items.length) && !confirmWrite(items.length ? "确认发送这次的画面和消息？" : "确认开始本次对话？",
      (video ? "视频会临时上传到管理系统，分段选取画面。文字和选中画面会交给 DeepSeek，不提交声音。较长视频会增加分析时间和模型费用。" :
        "对话文字和选中的照片将交给 DeepSeek 分析，可能产生模型费用。") +
      (identify ? "识别时还会将少量海水鱼品种库参考图和鉴别特征交给 DeepSeek，多次比对会增加模型费用。" : "") +
      "不扣会员积分。请先移除人脸、联系方式等隐私信息。管理系统不保存病例或报告。")) return;
    const controller = new AbortController();
    task.current = controller;
    const timer = window.setTimeout(() => controller.abort(), video ? 900000 : 125000);
    setProgress(0);
    setBusy(true); setError(""); setPreview(null);
    const text = draft.trim();
    try {
      const files = video ? [] : await Promise.all(items.map(f => encode(f, controller.signal)));
      if (task.current !== controller) return;
      if (!check()) { lostAccess(); return; }
      const message: Message = {
        ...(identify ? { mode: "identify" } : {}), consent: true, message: text, continuation: continuation.current,
      };
      const response = video ? await sendVideo(items[0].file, message, controller.signal, percent => {
        if (task.current === controller) setProgress(percent);
      }) : await fetch("/api/fish-analysis/trial", {
        method: "POST", headers: authJsonHeaders(), signal: controller.signal, cache: "no-store", redirect: "error",
        body: JSON.stringify({ ...message, kind, files }),
      });
      const data = await response.json().catch(() => null);
      if (task.current !== controller) return;
      const originRejected = response.status === 403 && data?.code === "TRIAGE_ORIGIN_REJECTED";
      if (!check() || response.status === 401 || (response.status === 403 && !originRejected)) { lostAccess(); return; }
      if (originRejected) {
        setError("当前访问来源未通过校验，照片和文字仍在本页。请核对管理系统网址后重试。"); return;
      }
      if (response.status === 409) { setExpired(true); setError(""); return; }
      if (!response.ok || data?.ok !== true || typeof data.continuation !== "string" || !data.continuation ||
          !(identify ? validIdentification(data.report, video) :
            validReply(data.report, items.length, video) && !("mode" in data.report))) {
        throw new Error(data?.error || "没有收到完整回复，请重试。");
      }
      continuation.current = data.continuation;
      setTurns([...turns, { text, media: items, reply: data.report }]);
      setDraft(""); setItems([]);
    } catch (e) {
      if (task.current !== controller) return;
      if (!check()) { lostAccess(); return; }
      setError(controller.signal.aborted ? "本次分析超时，已保留草稿，请稍后重试。" :
        e instanceof Error && !(e instanceof TypeError) ? e.message : "连接中断，已保留草稿，请重试。");
    } finally {
      window.clearTimeout(timer);
      if (task.current === controller) {
        task.current = null;
        setBusy(false);
        if (window.matchMedia("(pointer: fine)").matches) requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
      }
    }
  }

  const own = (text: string, media: Media[]) => <div className="ml-auto max-w-[90%] space-y-2 sm:max-w-[82%]" aria-label="我的消息">
    {!!media.length && <Attachments items={media} show={setPreview} />}
    {text && <p className="ml-auto w-fit whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-accent px-4 py-2.5 text-[15px] leading-6 text-accent-foreground [overflow-wrap:anywhere]">{text}</p>}
  </div>;

  return <section aria-label={identify ? "海水鱼识别对话" : "鱼病试诊对话"}
    className={"flex h-full min-h-[320px] min-w-0 flex-col rounded-xl border bg-card " + (drag ? "ring-2 ring-primary" : "")}
    onDragOver={e => { e.preventDefault(); if (!busy) setDrag(true); }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
    onDrop={e => { e.preventDefault(); setDrag(false); add(Array.from(e.dataTransfer.files)); }}>
    <header className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b pl-3 pr-1.5 sm:px-5">
      <div className={"flex min-w-0 items-center gap-1.5 " + hint}>
        <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden />
        <span>仅限管理员<span className="hidden sm:inline">测试 · 不扣会员积分</span> · 刷新后清空</span>
      </div>
      <Button type="button" variant="ghost" size="sm" className={tool} disabled={!dirty}
        onClick={() => { if (confirmWrite("清空当前对话、影像和输入，开始新对话？")) clear(); }}>
        <SquarePen aria-hidden />新对话
      </Button>
    </header>
    <div ref={log} role="log" aria-label={messageLabel} aria-live="polite" aria-relevant="additions" tabIndex={0}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-3 focus-visible:outline-primary sm:px-6">
      {!turns.length && !busy ? <Welcome identify={identify} /> :
        <div className="mx-auto w-full max-w-3xl space-y-6">
          {turns.map(({ media, text, reply }, i) => <div key={i} className="space-y-4">
            {own(text, media)}
            <div ref={i === turns.length - 1 ? last : null}>
              {"mode" in reply ?
                <FishIdentificationReply reply={reply} turn={i + 1} viewFrame={seek => setPreview({ item: media[0], title: "视频", seek })} /> :
                <FishTriageReply reply={reply} viewFrame={seek => setPreview({ item: media[0], title: "视频", seek })} />}
            </div>
          </div>)}
          {busy && <div className="space-y-4">
            {own(draft, items)}
            <p role="status" className="flex items-center gap-2 pb-2 text-sm text-primary">
              <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
              {video && progress < 100 ? "正在上传视频 " + progress + "%" :
                identify ? items.length ? "正在看原片、比对海森品种库实拍图…" : "正在结合前面的识别结果核对…" :
                video ? "已上传，正在分段检查鱼体和动作，复核相邻画面…" :
                items.length ? "正在逐张检查整条鱼和周围环境…" : "正在结合前面的情况分析…"}
            </p>
          </div>}
        </div>}
    </div>

    <form className="mx-auto w-full max-w-[840px] shrink-0 space-y-1.5 p-2 pt-0 sm:px-5 sm:pb-3"
      onSubmit={e => { e.preventDefault(); void submit(); }}>
      {(badLength || error) && <p role="alert" className="px-1 text-sm text-destructive">
        {badLength ? "请换成 1 秒至 3 分钟的视频，较长片段可以分次发送。" : error}
      </p>}
      {expired && <div role="alert" className="flex flex-wrap items-center justify-between gap-1 p-1 text-sm text-amber-900">
        <span>对话已过期，可保留草稿重新开始。</span>
        <Button variant="outline" size="sm" type="button" onClick={() => {
          if (!confirmWrite("清除过期对话并保留未发送的草稿？")) return;
          turns.flatMap(t => t.media).forEach(m => release(m.url));
          continuation.current = ""; setTurns([]); setExpired(false);
        }}>保留草稿重开</Button>
      </div>}
      <div className="rounded-xl border border-input bg-card p-1.5 shadow-xs focus-within:border-primary/65 focus-within:ring-2 focus-within:ring-ring/10">
        {items.length > 0 && !busy && <div className="px-2 pt-1">
          <Attachments items={items} show={setPreview} measured={(url, seconds) => {
            setItems(current => current.map(item => item.url === url ? { ...item, duration: seconds } : item));
          }} remove={i => {
            release(items[i].url); setItems(items.filter((_, k) => i !== k)); setError("");
          }} />
        </div>}
        <textarea id={prefix + "-symptoms"} ref={editor} aria-label={messageLabel}
          placeholder={turns.length ? "继续追问，或补充新的照片、视频…" :
            identify ? "可说明要辨认哪一条，如左上角那条…" : "描述鱼的情况，或直接发送照片、视频…"}
          autoComplete="off" disabled={busy} rows={2} maxLength={textLimit} value={busy ? "" : draft}
          className="block max-h-32 min-h-14 w-full resize-none field-sizing-content border-0 bg-transparent px-2 py-1.5 text-[16px] leading-6 outline-none placeholder:text-muted-foreground md:text-[15px]"
          onChange={e => { setDraft(e.target.value); setError(""); }}
          onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); add(Array.from(e.clipboardData.files)); } }}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 &&
                (e.ctrlKey || e.metaKey || window.matchMedia("(pointer: fine)").matches)) {
              e.preventDefault(); void submit();
            }
          }} />
        <input ref={photos} className="hidden" type="file" id={prefix + "-files"} multiple accept={imageTypes.join(",")}
          onChange={e => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
        <input ref={videos} className="hidden" type="file" id={prefix + "-video"} accept="video/mp4,video/quicktime,video/x-m4v,.mp4,.mov"
          onChange={e => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
        <div className="flex min-w-0 items-center gap-1">
          <Button type="button" variant="ghost" size="sm" className={tool} disabled={busy || video || items.length >= 3}
            onClick={() => photos.current?.click()} title="每次 1 至 3 张，合计最多 7 MB">
            <ImagePlus className="size-[18px]" aria-hidden />照片
          </Button>
          <Button type="button" variant="ghost" size="sm" className={tool} disabled={busy || !!items.length}
            onClick={() => videos.current?.click()} title="1 秒至 3 分钟 MP4 或 MOV，最多 300 MB">
            <Video className="size-[18px]" aria-hidden />视频
          </Button>
          <div className="flex-1" />
          {draft.length > 1000 && !busy && <span className={hint + " hidden sm:inline"}>{draft.length}/{textLimit}</span>}
          {busy ? <Button key="cancel" type="button" variant="outline" className="min-h-11" onClick={stop}><Square aria-hidden />停止</Button> :
            <Button key="submit" type="submit" className="min-h-11 gap-1.5 rounded-lg sm:min-h-10" disabled={!ready}>
              发送<ArrowUp aria-hidden />
            </Button>}
        </div>
      </div>
      <p className={hint + " px-1 text-center"}>
        {needMedia && draft.trim() ? "首次识别请先添加照片或视频。" :
          items.length || !turns.length ? "最多 3 张照片（共 7 MB）或 1 段视频（1 秒至 3 分钟，300 MB）。" : ""}
        <span className="inline-block">{identify ? "DeepSeek 对照品种库参考图，不接收音频，不扣会员积分" : "DeepSeek 分析 · 仅供初步判断"}</span>
      </p>
    </form>

    {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent className="sm:max-w-3xl" aria-describedby={undefined}>
        <DialogTitle>{preview.title}</DialogTitle>
        {preview.item.video ? <video key={preview.item.url} src={preview.item.url} controls playsInline preload="metadata"
          className="max-h-[70dvh] w-full bg-black object-contain"
          onLoadedMetadata={e => { if (preview.seek != null) e.currentTarget.currentTime = preview.seek; }} /> :
          <img className="max-h-[70dvh] w-full object-contain" alt={preview.title} src={preview.item.url} />}
      </DialogContent>
    </Dialog>}
  </section>;
}
