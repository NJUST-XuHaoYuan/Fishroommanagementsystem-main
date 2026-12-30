import { useEffect, useRef, useState } from "react";
import { ArrowRight, Camera, ChevronLeft, ChevronRight, Download, FileText, Images, Loader2, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { useTransferPhotoDraft, TransferPhotoPicker } from "./TransferIssueFields";
import { captureNewCustomerSession } from "../utils/newCustomerEvidence";
import {
  MAX_SLIP_PHOTOS, fetchTransferSlip, fetchTransferSlips, fetchTransferPhoto, saveTransferPhotos, downloadTransferSlip,
  type TransferSlip, type TransferSlipSummary,
} from "../utils/transferSlip";

function displayTime(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Date(value).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
}

function message(e: unknown) { return e instanceof Error ? e.message : "加载失败，请重试"; }

function Counts({ slip }: { slip:TransferSlipSummary }) {
  const pending = slip.total - slip.received - slip.dispatched - slip.returned;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
    <span className="font-medium">共 {slip.total} 条</span>
    {pending > 0 && <span className="font-medium text-amber-800">待签收 {pending}</span>}
    {slip.received > 0 && <span className="text-primary">已签收 {slip.received}</span>}
    {slip.returned > 0 && <span>退回原缸 {slip.returned}</span>}
    {slip.dispatched > 0 && <span>在途直发 {slip.dispatched}</span>}
    <span className="inline-flex items-center gap-1 text-muted-foreground"><Images className="size-4" />{slip.photoCount} 张</span>
  </div>;
}

function SlipPhotos({ slip, onClose }: { slip:TransferSlip; onClose:()=>void }) {
  const [index, setIndex] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [image, setImage] = useState<{id:string;url:string}>();
  const photo = slip.photos[index];
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    setError("");
    void fetchTransferPhoto(slip.slipNo,photo.id,controller.signal).then(file => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(file);
      setImage({id:photo.id,url});
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  },[slip.slipNo,photo.id,retry]);
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent aria-describedby={undefined} data-order-operation="" className="flex max-h-[92dvh] flex-col sm:max-w-3xl">
      <DialogHeader><DialogTitle>出库照片 · {index+1} / {slip.photos.length}</DialogTitle>
        <div className="break-all text-xs text-muted-foreground">{photo.by} · {displayTime(photo.at)}</div>
      </DialogHeader>
      <div className="grid min-h-36 flex-1 place-items-center overflow-y-auto rounded-lg bg-muted">
        {error ? <div role="alert" className="p-3 text-center text-sm">{error}
          <Button className="ml-2" variant="outline" onClick={() => setRetry(value => value+1)}>重试</Button></div> :
          image?.id === photo.id ? <img src={image.url} alt={`第 ${index+1} 张出库照片`} className="max-h-[65dvh] max-w-full object-contain" /> :
          <Loader2 className="size-6 animate-spin" aria-label="正在加载照片" />}
      </div>
      <DialogFooter className="shrink-0">
        <Button type="button" className="min-h-11" variant="outline" disabled={!index} onClick={() => setIndex(index-1)}><ChevronLeft />上一张</Button>
        <Button type="button" className="min-h-11" variant="outline" disabled={index+1 >= slip.photos.length} onClick={() => setIndex(index+1)}>下一张<ChevronRight /></Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function SlipContent({ no, onClose, onUpdated }: { no:string; onClose:()=>void; onUpdated?:()=>void }) {
  const [slip,setSlip] = useState<TransferSlip>();
  const [revision,setRevision] = useState(0);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [gallery,setGallery] = useState(false);
  const [append,setAppend] = useState(false);
  const [saving,setSaving] = useState(false);
  const [working,setWorking] = useState(false);
  const [actionError,setActionError] = useState("");
  const lock = useRef(false);
  const download = useRef<AbortController|null>(null);
  const draft = useTransferPhotoDraft(append,slip?.photoCount);
  useEffect(() => {
    const controller = new AbortController();
    setError(""); setLoading(true); setActionError(""); setSlip(undefined);
    void fetchTransferSlip(no,controller.signal).then(result => {
      if (!controller.signal.aborted) setSlip(result.slip);
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); download.current?.abort(); };
  },[no,revision]);
  async function pdf() {
    if (download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setActionError(""); setWorking(true);
    try { await downloadTransferSlip(no,controller.signal); }
    catch (e) { if (!controller.signal.aborted) setActionError(message(e)); }
    finally { download.current = null; setWorking(false); }
  }
  async function save() {
    if (lock.current || draft.busy || draft.invalid || !draft.ids.length) return;
    lock.current = true;
    setActionError(""); setSaving(true);
    try {
      const result = await saveTransferPhotos(no,draft.ids);
      setSlip(result.slip);
      draft.forgetSaved(); setAppend(false);
      onUpdated?.();
      toast.success(`出库照片已补充，共 ${result.slip.photoCount} 张`);
    } catch (e) { setActionError(message(e)); }
    finally { lock.current = false; setSaving(false); }
  }

  return <Dialog open onOpenChange={next => { if (!next && !lock.current) onClose(); }}>
    <DialogContent aria-describedby={undefined} data-order-operation="" className="flex max-h-[90dvh] min-w-0 flex-col gap-3 overflow-hidden sm:max-w-[46rem]">
      <DialogHeader className="shrink-0">
        <DialogTitle>移缸出库单</DialogTitle>
        <div className="break-all text-sm tabular-nums text-muted-foreground">{no}</div>
      </DialogHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain">
        {loading && <p role="status" className="py-8 text-center text-muted-foreground">正在查看出库单…</p>}
        {error && <div className="space-y-3 py-4 text-center text-sm" role="alert"><p>{error}</p>
          <Button variant="outline" onClick={() => setRevision(r => r+1)}>重新加载</Button></div>}
        {slip && <>
          <div className="space-y-2 rounded-lg border bg-muted/35 p-3">
            <div className="flex flex-wrap items-center gap-2 text-lg font-semibold">
              <span>{slip.fromSiteNames.join("、")}</span><ArrowRight className="size-4 text-muted-foreground" />{slip.plannedSiteName}
            </div>
            <Counts slip={slip} />
            <p className="break-words text-xs text-muted-foreground">{slip.issuedBy} 签发 · {displayTime(slip.issuedAt)}</p>
            {slip.notes && <p className="whitespace-pre-wrap break-words border-t pt-2 text-sm">移缸备注　{slip.notes}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" className="min-h-11 flex-1 gap-1.5 px-2" variant="outline" disabled={saving || !slip.photoCount} onClick={() => setGallery(true)}>
              <Images className="size-4" />查看照片 {slip.photoCount}
            </Button>
            {slip.canAppend && slip.photoCount < MAX_SLIP_PHOTOS && !append &&
              <Button type="button" variant="outline" className="min-h-11 flex-1 gap-1.5 px-2 text-primary" onClick={() => setAppend(true)}><Camera />补拍照片</Button>}
          </div>
          {gallery && <SlipPhotos slip={slip} onClose={() => setGallery(false)} />}
          {append && <div className="grid gap-2 rounded-lg border p-3">
            <TransferPhotoPicker draft={draft} disabled={saving} />
            <p className="text-xs text-muted-foreground">保存后照片将随单留存，请先核对再提交。</p>
          </div>}
          <section>
            <div className="flex items-center justify-between">
              <h3 className="font-medium">鱼只明细 · {slip.total} 条</h3>
              {!append && <Button variant="ghost" className="min-h-10 gap-1 px-2 text-sm text-primary" disabled={working} onClick={() => setRevision(r => r+1)}>
                <RefreshCw className="size-4" />刷新进度
              </Button>}
            </div>
            <ol className="divide-y border-y">
              {slip.items.map((item,i) => <li key={item.transferId} className="grid min-w-0 gap-1.5 py-3 text-sm sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-1 break-words">
                  <p className="font-medium"><span className="mr-2 tabular-nums text-muted-foreground">{i+1}.</span>{[item.productName,item.size,item.origin].filter(Boolean).join(" · ")}</p>
                  <p className="break-all text-xs text-muted-foreground">{item.code ? `鱼只编号 ${item.code}` : `库存编号 ${item.stockItemId}`}</p>
                  <p className="text-xs text-muted-foreground">原缸　{item.fromTankName}</p>
                </div>
                {item.status === "in_transit" ? <span className="text-amber-800">待签收</span> :
                  <div className="min-w-0 space-y-1 break-words">
                    <p className="text-primary">{item.returned ? "退回原缸" : item.status === "received" ? "已签收" : "在途直发"} · {[item.siteName,item.tankName].filter(Boolean).join(" / ")}</p>
                    <p className="text-xs text-muted-foreground">{item.completedBy} · {displayTime(item.completedAt)}</p>
                  </div>}
              </li>)}
            </ol>
          </section>
        </>}
      </div>
      {actionError && <p role="alert" className="shrink-0 text-sm text-destructive">{actionError}</p>}
      <DialogFooter className="shrink-0 border-t pt-3">
        {append ? <>
          <Button variant="outline" className="min-h-11" disabled={saving} onClick={() => { setAppend(false); setActionError(""); }}>取消补拍</Button>
          <Button className="min-h-11" onClick={() => void save()} disabled={saving || !draft.ids.length || draft.invalid || draft.busy}>
            {saving ? "保存中…" : `保存 ${draft.ids.length} 张照片`}
          </Button>
        </> : <>
          <Button type="button" className="min-h-11" variant="outline" onClick={onClose}>关闭</Button>
          <Button type="button" className="min-h-11" disabled={!slip || working} onClick={() => void pdf()}>
            {working ? <Loader2 className="animate-spin" /> : <Download />}导出 PDF
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function TransferSlipDialog(props: { no?:string; onClose:()=>void; onUpdated?:()=>void }) {
  const viewer = props.no ? captureNewCustomerSession() : null;
  return props.no && viewer ? <SlipContent key={props.no + viewer.key} no={props.no} onClose={props.onClose} onUpdated={props.onUpdated} /> : null;
}

export function TransferSlipLink({ no }: { no: string }) {
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" aria-label={`出库单 ${no}`} className="flex min-h-10 max-w-full flex-wrap items-center gap-1 text-left text-xs font-medium text-primary underline-offset-4 hover:underline" onClick={() => setOpen(true)}>
      <span className="inline-flex items-center gap-1"><FileText className="size-4 shrink-0" />出库单</span><span className="break-all">{no}</span>
    </button>
    {open && <TransferSlipDialog no={no} onClose={() => setOpen(false)} />}
  </>;
}

export function TransferSlipList() {
  const [search,setSearch] = useState("");
  const [page,setPage] = useState(0);
  const [revision,setRevision] = useState(0);
  const [open,setOpen] = useState("");
  const [pending,setPending] = useState(true);
  const [error,setError] = useState("");
  const [result,setResult] = useState<{ items:TransferSlipSummary[]; more:boolean }>({items:[],more:false});
  const viewer = captureNewCustomerSession()?.key;
  useEffect(() => {
    const controller = new AbortController();
    setPending(true); setError("");
    const timer = window.setTimeout(() => {
      void fetchTransferSlips(search.trim(),page,controller.signal).then(data => {
        if (!controller.signal.aborted) setResult(data);
      }).catch(e => { if (!controller.signal.aborted) setError(message(e)); })
        .finally(() => { if (!controller.signal.aborted) setPending(false); });
    },search ? 240 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  },[page,search,revision,viewer]);
  const refresh = () => setRevision(r => r+1);
  return <div className="min-w-0 space-y-3">
    <div className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="absolute left-3 top-3.5 size-4 text-muted-foreground" />
        <Input aria-label="搜索移缸出库单" className="h-11 pl-9" placeholder="单号、鱼名、编号或场地" maxLength={100}
          value={search} onChange={e => {setSearch(e.target.value);setPage(0);}} />
      </div>
      <Button type="button" className="min-h-11 gap-1 px-2" variant="outline" onClick={refresh} disabled={pending}><RefreshCw className="size-4" />刷新</Button>
    </div>
    {pending ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">正在查询出库单…</p> :
      error ? <p role="alert" className="py-4 text-center text-sm text-destructive">{error}</p> :
      !result.items.length ? <div className="space-y-2 py-6 text-center text-sm text-muted-foreground">
        <p>{search || page ? "没有找到符合条件的出库单" : "暂无跨场地移缸出库单"}</p>
        <p>跨场地签发后自动生成出库单，同场地移缸不出单。</p>
      </div> :
      <ul className="divide-y overflow-hidden rounded-lg border">{result.items.map(slip => <li key={slip.slipNo}>
        <button type="button" onClick={() => setOpen(slip.slipNo)} className="flex min-h-11 w-full items-center gap-2 p-3 text-left hover:bg-muted/40">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 break-words text-sm">
              <strong>{slip.fromSiteNames.join("、")} → {slip.plannedSiteName}</strong>
              <span className="break-all text-xs text-primary">{slip.slipNo}</span>
            </div>
            <Counts slip={slip} />
            <p className="break-words text-xs text-muted-foreground">{slip.issuedBy} · {displayTime(slip.issuedAt)}</p>
          </div><ChevronRight className="size-4 shrink-0 text-primary" />
        </button>
      </li>)}</ul>}
    {(page > 0 || result.more) && <div className="flex items-center justify-center gap-3 text-sm">
      <Button variant="outline" disabled={!page || pending} onClick={() => setPage(page-1)}>上一页</Button>{page+1}
      <Button variant="outline" disabled={!result.more || pending} onClick={() => setPage(page+1)}>下一页</Button>
    </div>}
    <TransferSlipDialog no={open} onClose={() => setOpen("")} onUpdated={refresh} />
  </div>;
}
