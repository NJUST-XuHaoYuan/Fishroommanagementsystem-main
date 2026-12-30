import { useEffect, useId, useRef, useState } from "react";
import { Camera, Check, ImagePlus, Loader2, RotateCcw, X } from "lucide-react";
import { useStore, type StockItem } from "../store";
import { getSites, normalizeSiteId } from "../utils/sites";
import { captureNewCustomerSession } from "../utils/newCustomerEvidence";
import { discardTransferPhotos, MAX_SLIP_PHOTOS, prepareTransferImage, uploadTransferPhoto } from "../utils/transferSlip";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

type Draft = {
  key: number; file: File; url?: string; photoId?: string; fingerprint?: string;
  error?: string; controller: AbortController;
};
export function useTransferPhotoDraft(active: boolean, existing = 0) {
  const [entries, setEntries] = useState<Draft[]>([]);
  const [notice, setNotice] = useState("");
  const items = useRef<Draft[]>([]);
  const sequence = useRef(0);
  const queue = useRef(Promise.resolve());
  const sessionKey = active ? captureNewCustomerSession()?.key : undefined;

  function dispose(dropDrafts: boolean) {
    const prev = items.current;
    items.current = [];
    for (const item of prev) {
      item.controller.abort();
      if (item.url) URL.revokeObjectURL(item.url);
    }
    if (dropDrafts) discardTransferPhotos(prev.flatMap(entry => entry.photoId ? [entry.photoId] : []));
    queue.current = Promise.resolve();
  }

  useEffect(() => {
    setEntries([]);
    setNotice("");
    return () => dispose(true);
  },[active,sessionKey]);

  const forgetSaved = () => { dispose(false); setEntries([]); setNotice(""); };
  const remove = (entry: Draft) => {
    entry.controller.abort();
    if (entry.url) URL.revokeObjectURL(entry.url);
    if (entry.photoId) discardTransferPhotos([entry.photoId]);
    items.current = items.current.filter(item => item !== entry);
    setEntries([...items.current]); setNotice("");
  };
  function enqueue(entry: Draft) {
    entry.error = undefined;
    queue.current = queue.current.then(async () => {
      const { signal } = entry.controller;
      if (signal.aborted) return;
      try {
        const image = await prepareTransferImage(entry.file);
        if (signal.aborted) return;
        if (!entry.url) entry.url = URL.createObjectURL(image);
        setEntries([...items.current]);
        const result = await uploadTransferPhoto(image, signal);
        if (signal.aborted) { discardTransferPhotos([result.id]); return; }
        if (items.current.some(item => item.fingerprint === result.fingerprint)) {
          discardTransferPhotos([result.id]);
          throw new Error("和已选照片重复，请移除此张");
        }
        entry.photoId = result.id;
        entry.fingerprint = result.fingerprint;
      } catch (error) {
        if (!signal.aborted) entry.error = error instanceof Error ? error.message : "上传失败，请重试";
      } finally {
        if (!signal.aborted) setEntries([...items.current]);
      }
    });
  }
  function select(files: File[]) {
    const slots = Math.max(0,MAX_SLIP_PHOTOS - existing - items.current.length);
    if (!files.length) return;
    if (files.length > slots) {
      setNotice(`本单最多 ${MAX_SLIP_PHOTOS} 张，还能添加 ${slots} 张，请重新选择。`);
      return;
    }
    setNotice("");
    for (const file of files) {
      const entry = { file, key:++sequence.current, controller:new AbortController() };
      items.current.push(entry);
      enqueue(entry);
    }
    setEntries([...items.current]);
  }
  const retry = (entry:Draft) => { if (entry.error) { enqueue(entry); setEntries([...items.current]); } };
  const ids = entries.flatMap(entry => entry.photoId ? [entry.photoId] : []);
  return { entries, select, remove, retry, ids, existing, notice, forgetSaved,
    busy: entries.some(entry => !entry.error && !entry.photoId),
    invalid: entries.some(entry => !!entry.error) || existing + entries.length > MAX_SLIP_PHOTOS };
}

export function TransferPhotoPicker({ draft, disabled, minimum = 0 }: {
  draft:ReturnType<typeof useTransferPhotoDraft>; disabled:boolean; minimum?:number;
}) {
  const camera = useRef<HTMLInputElement>(null), album = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Draft|null>(null);
  const full = draft.entries.length + draft.existing >= MAX_SLIP_PHOTOS;
  const done = draft.ids.length + draft.existing;
  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    draft.select(files);
  };
  return <section className="grid min-w-0 gap-2" aria-label="出库照片">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="text-sm font-medium">{minimum ? "出库照片" : "补拍出库照片"}{minimum > 0 && <span className="ml-1 text-destructive">*</span>}</span>
      <span className="text-xs font-medium tabular-nums text-muted-foreground" role="status">
        {draft.busy ? "上传中 · " : ""}{done} / {MAX_SLIP_PHOTOS} 张
      </span>
    </div>
    <input ref={camera} hidden type="file" accept="image/*" capture="environment" aria-label="拍摄出库照片" onChange={onChange} />
    <input ref={album} hidden type="file" accept="image/*" multiple aria-label="多选出库照片" onChange={onChange} />
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" variant="outline" className="min-h-11 gap-1.5 px-2 text-primary" disabled={disabled || full} onClick={() => camera.current?.click()}>
        <Camera className="size-4" />{draft.entries.length || draft.existing ? "继续拍照" : "拍照"}
      </Button>
      <Button type="button" variant="outline" className="min-h-11 gap-1.5 px-2" disabled={disabled || full} onClick={() => album.current?.click()}>
        <ImagePlus className="size-4" />相册多选
      </Button>
    </div>
    {minimum > 0 && <p className="text-xs leading-relaxed text-muted-foreground">至少拍 2 张不同的照片，最多 12 张。签发后可补拍。</p>}
    {draft.notice && <p role="alert" className="text-sm text-destructive">{draft.notice}</p>}
    {!!draft.entries.length && <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {draft.entries.map((entry,i) => <li key={entry.key} className="relative min-w-0">
        <button type="button" aria-label={`预览第 ${i+1} 张出库照片`} className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg border bg-muted" disabled={!entry.url} onClick={() => setPreview(entry)}>
          {entry.url ? <img className="size-full object-cover" src={entry.url} alt="" /> : !entry.error && <Loader2 className="size-5 animate-spin" />}
          <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/70 px-1.5 py-1 text-xs text-white">
            {entry.photoId ? <><Check className="size-3" />已上传</> : entry.error ? "未上传" : entry.url ? "上传中" : "待处理"}
          </span>
        </button>
        <button type="button" aria-label={`移除第 ${i+1} 张出库照片`} disabled={disabled} onClick={() => draft.remove(entry)}
          className="absolute right-0 top-0 grid size-10 place-items-center rounded-lg text-white"><span className="rounded-full bg-black/70 p-1"><X className="size-4" /></span></button>
      </li>)}
    </ul>}
    {draft.entries.map((entry,i) => entry.error && <div key={entry.key} className="flex items-center gap-2 text-sm text-destructive" role="alert">
      <p className="min-w-0 flex-1 break-words">第 {i+1} 张 · {entry.error}</p>
      <Button variant="outline" size="sm" type="button" disabled={disabled} onClick={() => draft.remove(entry)}>移除</Button>
      {!entry.error.includes("重复") && <Button variant="outline" size="sm" type="button" disabled={disabled} onClick={() => draft.retry(entry)}><RotateCcw className="size-3" />重试</Button>}
    </div>)}
    {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-3xl">
        <DialogHeader><DialogTitle>出库照片预览</DialogTitle></DialogHeader>
        <img src={preview.url} className="max-h-[75dvh] w-full object-contain" alt="待提交的出库照片" />
      </DialogContent>
    </Dialog>}
  </section>;
}

export function useTransferIssue(open: boolean, moving: StockItem[]) {
  const { state } = useStore();
  const [destination, setDestination] = useState("");
  const draft = useTransferPhotoDraft(open);
  const sites = getSites(state);
  useEffect(() => { if (!open) setDestination(""); },[open]);
  const crossing = destination ? moving.filter(item => normalizeSiteId(item.siteId) !== destination) : [];
  const sources = [...new Set(crossing.map(item => normalizeSiteId(item.siteId)))];
  const cross = crossing.length > 0;
  const issueError = !sites.some(site => site.id === destination) ? "请选择目的场地"
    : sources.length > 1 ? "请按发出场地分开签发"
    : cross && draft.busy ? "请等待照片上传完成"
    : cross && draft.invalid ? "请重试或移除上传失败的照片"
    : cross && draft.ids.length < 2 ? "跨场地移缸至少需要 2 张出库照片" : "";
  return { destination, setDestination, sites, draft, cross, sources, count:crossing.length, issueError,
    payload: { plannedSiteId:destination, ...(cross ? {transferPhotoIds:draft.ids} : {}) } };
}

export function TransferIssueFields({ issue, disabled }: { issue:ReturnType<typeof useTransferIssue>; disabled:boolean }) {
  const name = useId();
  const { sites, destination, setDestination, sources, count, draft } = issue;
  return <div className="grid min-w-0 gap-3">
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">目的场地<span className="ml-1 text-destructive">*</span></legend>
      <div className="flex flex-wrap gap-2">{sites.map(site => <label key={site.id}
        className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium ${destination === site.id ? "border-primary bg-primary/5 text-primary" : "bg-background"}`}>
        <input type="radio" className="size-4 accent-primary" name={name} value={site.id} checked={destination === site.id}
          onChange={() => setDestination(site.id)} />{site.name}
      </label>)}</div>
    </fieldset>
    {destination && <p className="text-sm leading-relaxed text-muted-foreground" role="status">
      {sources.length > 1 ? "选中的鱼来自不同发出场地，请分开签发。" : count
        ? <><strong className="font-medium text-primary">{sites.find(s => s.id === sources[0])?.name} → {sites.find(s => s.id === destination)?.name}</strong> · {count} 条跨场地鱼将生成一张出库单。</>
        : <>同场地移缸，无需出库单和照片。{draft.entries.length > 0 && "已选照片不会提交。"}</>}
    </p>}
    {sources.length === 1 && <TransferPhotoPicker draft={draft} disabled={disabled} minimum={2} />}
  </div>;
}
