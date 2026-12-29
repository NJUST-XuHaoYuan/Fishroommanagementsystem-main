import { useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { ArrowLeft, Check, ChevronRight, ClipboardList, Eye, ListChecks, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { useStore, type StockItem } from "../store";
import { usePermission } from "../utils/permissions";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { ALL_SITE_ID, siteName } from "../utils/sites";
import { formatBioRecordTime, nowDatetimeLocal } from "../utils/localDateTime";
import { createMaintenanceClientMutationId, maintenanceMutationTicket, type MaintenanceMutationTicket } from "../utils/maintenanceMutation";
import { batchTreatmentChange, bucketHistory, bucketMatches, bucketRecordChange, selectedTreatmentGroups,
  type TreatmentBucket, type BatchTreatmentDraft, type BucketDraft, type BucketHistoryRow } from "../utils/treatmentBuckets";
import { useRecordMediaUpload } from "../utils/useRecordMediaUpload";
import { BatchTreatmentPicker } from "./BatchTreatmentPicker";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { MobileMaintenanceMedia } from "./MobileMaintenanceMedia";
import { RecordMediaPasteArea } from "./RecordMediaPasteArea";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type BoardProps = { mobile?: boolean; onOpenFish: (fish: StockItem) => void };
type BucketData = { buckets: TreatmentBucket[]; records: BucketHistoryRow[] };
const timeLabel = (date: string) => formatBioRecordTime(date).slice(0, 16);
const recent = (date: string) => timeLabel(date).replace(nowDatetimeLocal().slice(0, 10), "今天");

function useBuckets(siteId: string, bucketNo?: string, placementKey?: string) {
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<BucketData>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    const params = new URLSearchParams({ siteId });
    if (bucketNo) params.set("bucketNo", bucketNo);
    setLoading(true);
    setError("");
    async function read() {
      try {
        if (!session) throw new Error("登录已过期，请重新登录");
        const response = await fetch("/api/maintenance/treatment-buckets?" + params, {
          signal: controller.signal, headers: authJsonHeaders(), cache: "no-store",
        });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (!isNewCustomerSessionCurrent(session)) throw new Error("登录信息已变化");
        if (!response.ok || !body.ok || !Array.isArray(body.buckets)) throw new Error(body.error || "读取治疗桶失败");
        const buckets = body.buckets.filter((b: TreatmentBucket) => b.siteId === siteId && (!bucketNo || b.bucketNo === bucketNo));
        setData({ buckets, records: Array.isArray(body.records) ? body.records : [] });
      } catch (cause) {
        if (controller.signal.aborted) return;
        setData(undefined);
        setError(cause instanceof Error ? cause.message : "无法读取治疗桶");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void read();
    return () => controller.abort();
  }, [siteId, bucketNo, refresh, placementKey]);
  return { data, error, loading, reload: () => setRefresh(value => value + 1) };
}

export function TreatmentBucketBoard(props: BoardProps) {
  const { state, activeSiteId } = useStore();
  const { canCreate, canUpdate, canDelete } = usePermission("daily");
  if (!canCreate && !canUpdate && !canDelete) return <p>当前账号没有日常管理权限。</p>;
  if (!activeSiteId || activeSiteId === ALL_SITE_ID) return <p>请在顶部选择具体场地，再查看治疗桶。</p>;
  return <BucketList key={JSON.stringify([activeSiteId, state.user?.username, state.user?.role])} {...props} siteId={activeSiteId} />;
}

function BucketList({ siteId, ...props }: BoardProps & { siteId: string }) {
  const { state } = useStore();
  const { canCreate } = usePermission("daily");
  // A return or transfer in the fish detail dialog changes the list, never the open draft.
  const placementKey = useMemo(() => JSON.stringify(state.stock.filter(fish => fish.offTankTreatment)
    .map(fish => [fish.id, fish.offTankTreatmentRevision, fish.lost, fish.status])), [state.stock]);
  const { data, loading, error, reload } = useBuckets(siteId, undefined, placementKey);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<{ bucketNo?: string } | null>(null);
  const products = useMemo(() => new Map(state.products.map(product => [product.id, product.name])), [state.products]);
  const name = (fish: StockItem) => products.get(fish.productId) || "未命名商品";
  const buckets = data?.buckets || [];
  const visible = buckets.filter(bucket => bucketMatches(bucket, query, name));
  return <section className="min-w-0 space-y-3" aria-label="治疗桶列表">
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 basis-full sm:mr-auto sm:max-w-sm sm:basis-0">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" placeholder="搜索桶号、鱼名或编号" aria-label="搜索治疗桶" value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 pl-9" />
      </div>
      <Button variant="outline" className="min-h-11" aria-label="刷新治疗桶" disabled={loading} onClick={reload}><RefreshCw className={loading ? "animate-spin" : ""} />刷新</Button>
      {canCreate && <Button className="min-h-11 flex-1 sm:flex-none" disabled={loading || !buckets.length} onClick={() => setDialog({})}>
        <ListChecks />批量治疗
      </Button>}
    </div>
    {error ? <p role="alert" className="text-destructive">{error}，请刷新重试。</p>
      : !data ? <p role="status">正在读取治疗桶…</p>
      : !buckets.length ? <p className="py-6 text-center text-muted-foreground">{siteName(state, siteId)}暂无使用中的治疗桶。</p>
      : !visible.length ? <p role="status">没有匹配的桶号或鱼只，请检查场地和关键词。</p>
      : <>
        <p className="text-sm text-muted-foreground">{siteName(state, siteId)}　{visible.length} 个治疗桶，{visible.reduce((n, b) => n + b.items.length, 0)} 条鱼</p>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map(bucket => {
            const counts = new Map<string, number>();
            for (const fish of bucket.items) counts.set(name(fish), (counts.get(name(fish)) || 0) + 1);
            return <button key={bucket.bucketNo} type="button" className="min-w-0 rounded-xl border bg-card p-4 text-left hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setDialog({ bucketNo: bucket.bucketNo })}>
              <span className="flex items-center gap-2"><strong className="min-w-0 text-lg [overflow-wrap:anywhere]">{bucket.bucketNo}</strong>
                <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-sm">{bucket.items.length} 条</span>
                <ChevronRight aria-hidden className="ml-auto size-5 shrink-0 text-primary" /></span>
              <span className="mt-1 block truncate text-sm">{[...counts].map(([title, n]) => n === 1 ? title : title + " × " + n).join("、")}</span>
              <span className="mt-3 grid gap-1 border-t pt-2 text-sm text-muted-foreground">
                <span>整桶维护　{bucket.lastCareAt ? recent(bucket.lastCareAt) : "暂无记录"}</span>
                <span>整桶观察　{bucket.lastObservationAt ? recent(bucket.lastObservationAt) : "暂无记录"}</span>
                {bucket.lastTreatmentAt && <span>整桶治疗　{recent(bucket.lastTreatmentAt)}</span>}
              </span>
            </button>;
          })}
        </div>
      </>}
    {dialog && <BucketDialog {...props} siteId={siteId} bucketNo={dialog.bucketNo} name={name} onClose={() => { setDialog(null); reload(); }} />}
  </section>;
}

function Attachments({ photos, videos = [], remove }: { photos: string[]; videos?: string[]; remove?: (url: string) => void }) {
  return <div className="flex flex-wrap gap-2">{[...photos, ...videos].map((url, index) => {
    const photo = index < photos.length;
    const title = photo ? "照片 " + (index + 1) : "视频 " + (index - photos.length + 1);
    return <div key={index} className="flex items-center rounded-lg border">
      <MediaPreviewTrigger src={url} mediaType={photo ? "image" : "video"} title={title} ariaLabel={"查看" + title} allowDownload={false} className="min-h-11 px-3 text-sm text-primary">{title}</MediaPreviewTrigger>
      {remove && <Button variant="ghost" aria-label={"移除" + title} onClick={() => remove(url)}><X /></Button>}
    </div>;
  })}</div>;
}

function BucketRecords({ records }: { records: BucketHistoryRow[] }) {
  return <div className="mt-5">
    <h3 className="font-semibold">本桶最近记录</h3>
    {!records.length && <p className="pt-2 text-sm text-muted-foreground">还没有维护、观察或治疗记录。</p>}
    {bucketHistory(records).map(rows => {
      const first = rows[0];
      const kind = first.bucketRecordKind;
      const labels = rows.map(item => [item.productName, item.fishCode || item.stockItemId].filter(Boolean).join(" "));
      return <article key={first.id} className="space-y-1 border-b py-3 last:border-0">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <strong className="text-primary">{kind || "单鱼记录"}</strong>
          {timeLabel(first.date)}　{first.operator}
        </div>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{kind ? first.text.replace(/^【(维护|观察|治疗)】\s*/, "") : first.text}</p>
        <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{first.bucketRecordScope === "all" ? "整桶" : "鱼只"}　{labels.join("、")}</p>
        <Attachments photos={first.photos || []} videos={first.videos} />
      </article>;
    })}
  </div>;
}

function BucketDialog({ siteId, bucketNo, mobile, name, onOpenFish, onClose }: BoardProps & {
  siteId: string; bucketNo?: string; name: (fish: StockItem) => string; onClose: () => void;
}) {
  const { state, saveMaintenanceAction } = useStore();
  const { canCreate } = usePermission("daily");
  const { data, error, loading, reload } = useBuckets(siteId, bucketNo);
  const bucket = bucketNo ? data?.buckets[0] : undefined;
  const [draft, setDraft] = useState<BucketDraft | BatchTreatmentDraft | null>(() => bucketNo ? null : {
    kind: "治疗", scope: "batch", selectedIds: [], date: nowDatetimeLocal(), text: "", photos: [], videos: [],
  });
  const [picking, setPicking] = useState(!bucketNo);
  const batch = draft?.scope === "batch";
  const groups = useMemo(() => batch ? selectedTreatmentGroups(data?.buckets || [], draft.selectedIds) : [],
    [batch, data, draft?.selectedIds]);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
  const [stale, setStale] = useState(false);
  const [recheck, setRecheck] = useState(false);
  const lock = useRef(false);
  const ticket = useRef<MaintenanceMutationTicket | null>(null);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const upload = useRecordMediaUpload(setDraftMedia, !mobile && !!draft && !picking && !saving && canCreate, bucketNo);
  const busy = saving || mediaBusy || upload.isBusy;
  const dirty = draft && (draft.text.trim() || draft.photos.length || draft.videos.length);
  function setDraftMedia(change: SetStateAction<{ photos: string[]; videos: string[] }>) {
    setDraft(current => current && { ...current, ...(typeof change === "function" ? change(current) : change) });
  }
  function start(kind: BucketDraft["kind"]) {
    ticket.current = null;
    setFailed(""); setRecheck(false); setStale(false);
    setDraft({ kind, scope: "all", selectedIds: [], date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
  }
  function leave(close: boolean) {
    if (busy || lock.current || (dirty && !window.confirm("放弃本次未保存的记录？"))) return;
    if (close) onClose();
    else { setDraft(null); setFailed(""); if (stale) reload(); }
  }
  function checkOccupants() {
    // Keep the work, never silently carry a previous audience over to a changed bucket.
    setDraft(current => current && { ...current, selectedIds: [] });
    if (batch) setPicking(true);
    setStale(false); setRecheck(true); setFailed("");
    reload();
  }
  async function save() {
    if (!draft || !data || picking || !canCreate || busy || loading || stale || lock.current) return;
    const session = captureNewCustomerSession();
    if (!session) { setFailed("登录已过期，请重新登录。"); return; }
    lock.current = true; setSaving(true); setFailed("");
    try {
      const change = draft.scope === "batch" ? batchTreatmentChange(siteId, data.buckets, draft) : bucket && bucketRecordChange(bucket, draft);
      if (!change) throw new Error("桶内鱼只已变化，请重新核对");
      const attempt = maintenanceMutationTicket(ticket.current, change, createMaintenanceClientMutationId);
      ticket.current = attempt;
      const result = await saveMaintenanceAction({ ...change, clientMutationId: attempt.clientMutationId });
      if (!alive.current || !isNewCustomerSessionCurrent(session)) return;
      if (!result.ok) {
        setFailed(result.error || "记录未保存，请重试。");
        setStale(!!result.conflict || result.code === "MAINTENANCE_STALE");
        return;
      }
      if (draft.scope === "batch") {
        toast.success(`已为 ${groups.length} 个治疗桶的 ${change.itemIds.length} 条鱼保存治疗记录`);
        onClose();
        return;
      }
      toast.success("治疗桶 " + bucketNo + " 的" + draft.kind + "记录已保存");
      setDraft(null); reload();
    } catch (cause) {
      if (alive.current) setFailed(cause instanceof Error ? cause.message : "保存失败，请重试。");
    } finally {
      lock.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const count = draft && draft.scope !== "all" ? draft.selectedIds.length : bucket?.items.length || 0;
  const fishLabel = (fish: StockItem) => name(fish) + "　" + (fish.code || fish.id);
  function openFish(fish: StockItem) {
    if (!bucketNo) return;
    const local = state.stock.find(item => item.id === fish.id);
    if (!local || local.offTankTreatmentRevision !== fish.offTankTreatmentRevision || local.offTankTreatment?.bucketNo !== bucketNo) {
      toast.error("本机鱼只档案已变化，请刷新页面后查看。"); return;
    }
    onClose();
    onOpenFish(local);
  }
  return <Dialog open onOpenChange={open => { if (!open) leave(true); }}>
    <DialogContent className={"flex max-h-[min(92dvh,var(--fishroom-viewport-height,92dvh))] flex-col gap-0 overflow-hidden p-0 sm:p-0 " +
      (picking ? "h-[min(92dvh,46rem)] sm:max-w-3xl" : "sm:max-w-xl")}
      onOpenAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
      <DialogHeader className="shrink-0 border-b px-4 py-3 pr-12 sm:px-5 sm:pr-14">
        <DialogTitle className="flex min-w-0 items-center gap-2">
          {draft && !picking && <Button variant="ghost" size="icon" aria-label={batch ? "返回选鱼" : "返回治疗桶"}
            disabled={busy || (batch && stale)} onClick={() => batch ? setPicking(true) : leave(false)}><ArrowLeft /></Button>}
          {batch ? <span>批量治疗 · {picking ? "选择鱼只" : "填写记录"}</span>
            : <span className="[overflow-wrap:anywhere]">治疗桶 {bucketNo}{draft && " · 写" + draft.kind}</span>}
        </DialogTitle>
        <DialogDescription>{siteName(state, siteId)}{bucket && " · 桶内 " + bucket.items.length + " 条鱼"}
          {batch && (picking ? " · 可跨桶勾选，统一填写治疗记录" : ` · 已选 ${groups.length} 个桶，${count} 条鱼`)}
        </DialogDescription>
      </DialogHeader>
      <div key={picking ? "pick" : draft?.kind || "view"} className={"min-h-0 overflow-y-auto overscroll-contain " + (picking ? "flex-1 scroll-pt-28" : "p-4 sm:p-5")}>
        {loading && <p role="status" className="p-3 text-sm">正在核对桶内鱼只…</p>}
        {error && <p role="alert" className="p-3 text-destructive">{error} <Button variant="outline" onClick={reload}>重试</Button></p>}
        {data && !bucket && !batch && <p role="status">桶内已没有鱼，请返回列表选择其他治疗桶。</p>}
        {batch && picking && !loading && data && (data.buckets.length
          ? <BatchTreatmentPicker buckets={data.buckets} selectedIds={draft.selectedIds} name={name}
            onSelect={selectedIds => { setDraft({ ...draft, selectedIds }); setRecheck(false); }} />
          : <p role="status" className="p-4 text-muted-foreground">当前场地已没有治疗桶内的鱼只。</p>)}
        {!draft && data && <>
          {bucket && canCreate && <div className="mb-4 grid grid-cols-2 gap-3">
            <Button className="min-h-12 text-base" disabled={loading} onClick={() => start("维护")}><ClipboardList />写维护</Button>
            <Button className="min-h-12 text-base" variant="outline" disabled={loading} onClick={() => start("观察")}><Eye />写观察</Button>
          </div>}
          {bucket && <div className="divide-y rounded-lg border">
            {bucket.items.map(fish => <button key={fish.id} type="button" className="flex w-full min-w-0 items-center gap-2 px-3 py-3 text-left hover:bg-muted" onClick={() => openFish(fish)}>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{fishLabel(fish)}
                {fish.diseaseNote && fish.status === "sick" && <span className="mt-1 block text-sm text-muted-foreground">{fish.diseaseNote}</span>}
              </span>
              <span className={fish.status === "sick" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{fish.status === "sick" ? "疾病" : "健康"}</span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>)}
          </div>}
          <BucketRecords records={data.records} />
        </>}
        {draft && !picking && <div className="space-y-4">
          {batch && <div className="max-h-36 divide-y overflow-y-auto rounded-lg border bg-muted/30 px-3 text-sm" role="region" aria-label="已选鱼只">
            {groups.map(group => <div key={group.bucket.bucketNo} className="grid grid-cols-[minmax(3.5rem,auto)_1fr] gap-3 py-2 [overflow-wrap:anywhere]">
              <strong className="max-w-24 text-primary">桶 {group.bucket.bucketNo}</strong>
              <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                {group.items.map(fish => <span key={fish.id} className="min-w-0">{name(fish)} <span className="text-muted-foreground">{fish.code || fish.id}</span></span>)}
              </div>
            </div>)}
          </div>}
          {!batch && bucket && <fieldset className="min-w-0 space-y-2" disabled={busy || loading}>
            <legend className="mb-2 text-sm font-medium">记录对象</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["all","selected"] as const).map(scope => <Button type="button" key={scope} aria-pressed={draft.scope === scope}
                variant={draft.scope === scope ? "default" : "outline"} className="min-h-11"
                onClick={() => setDraft({ ...draft, scope })}>{scope === "all" ? "整桶（" + bucket.items.length + " 条）" : "指定鱼只"}</Button>)}
            </div>
            {recheck && <p role="status" className="text-sm text-amber-800">已重新读取，请核对鱼只后再保存。</p>}
            {draft.scope === "selected" ? <div className="divide-y rounded-lg border">
              {bucket.items.map(fish => <label key={fish.id} className="flex min-h-11 cursor-pointer items-center gap-3 p-3 [overflow-wrap:anywhere]">
                <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={draft.selectedIds.includes(fish.id)}
                  onChange={e => setDraft({ ...draft, selectedIds: e.target.checked ? [...draft.selectedIds, fish.id] : draft.selectedIds.filter(id => id !== fish.id) })} />
                {fishLabel(fish)}
              </label>)}
            </div> : <p className="max-h-28 overflow-y-auto text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">{bucket.items.map(fishLabel).join("、")}</p>}
          </fieldset>}
          <label className="grid min-w-0 gap-2 text-sm font-medium">{draft.kind}内容
            <Textarea className="min-h-24 text-base" maxLength={9996} value={draft.text} disabled={saving} onPaste={mobile ? undefined : upload.pasteFiles}
              placeholder={batch ? "填写本次治疗内容、实际用药等" : draft.kind === "维护" ? "填写本次维护，如清洁桶底、换水情况" : "填写观察到的体表、活动或进食情况"}
              onChange={event => setDraft({ ...draft, text: event.target.value })} />
          </label>
          <label className="grid min-w-0 gap-2 text-sm font-medium">记录时间
            <Input type="datetime-local" className="min-h-11 min-w-0 max-w-full text-base" step={1} value={draft.date} disabled={saving} onChange={event => setDraft({ ...draft, date: event.target.value })} />
          </label>
          <details className="min-w-0">
            <summary className="cursor-pointer py-2 text-sm font-medium">照片或视频（选填）{draft.photos.length + draft.videos.length > 0 && " · 已添加 " + (draft.photos.length + draft.videos.length) + " 个"}</summary>
            {mobile ? <MobileMaintenanceMedia photos={draft.photos} videos={draft.videos} onChange={setDraftMedia} disabled={saving} onBusyChange={setMediaBusy} />
              : <div className="space-y-2">
                <label className="grid gap-1 text-sm">上传照片
                  <Input aria-label="上传照片" disabled={busy} type="file" accept="image/*" multiple onChange={event => { void upload.uploadImages(event.target.files); event.target.value = ""; }} />
                </label>
                <label className="grid gap-1 text-sm">上传视频
                  <Input aria-label="上传视频" disabled={busy} type="file" accept="video/*" multiple onChange={event => { void upload.uploadVideos(event.target.files); event.target.value = ""; }} />
                </label>
                <RecordMediaPasteArea onPaste={upload.pasteFiles} onPasteUpload={upload.pasteFromClipboard} dropZoneProps={upload.dropZoneProps} disabled={saving} busy={upload.isBusy} status={upload.uploadStatus} dragging={upload.isDragging} />
                <Attachments photos={draft.photos} videos={draft.videos} remove={busy ? undefined : url => setDraftMedia({ photos: draft.photos.filter(src => src !== url), videos: draft.videos.filter(src => src !== url) })} />
              </div>}
          </details>
        </div>}
      </div>
      {batch && picking && <div className="shrink-0 space-y-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
        {recheck && <p role="status" className="text-sm text-amber-800">已保留治疗内容，请重新勾选鱼只。</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm">已选 <strong className="text-primary">{groups.length}</strong> 个桶 · <strong className="text-primary">{count}</strong> 条鱼</p>
          <Button type="button" className="min-h-11" disabled={!canCreate || loading || !count || !data}
            onClick={() => { setPicking(false); setFailed(""); }}>填写记录<ChevronRight /></Button>
        </div>
      </div>}
      {draft && !picking && <div className="shrink-0 space-y-2 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {failed && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{failed}</p>}
        {!stale && <p className="text-sm text-muted-foreground">同步到 {count} 条鱼的历史记录，默认不在小程序展示。</p>}
        {stale ? <Button className="min-h-11 w-full" onClick={checkOccupants}>重新核对桶内鱼只</Button>
          : <Button className="min-h-11 w-full" disabled={busy || loading || (!batch && !bucket) || !count || !canCreate || !draft.text.trim() || !draft.date} onClick={() => void save()}>
            <Check />{saving ? "保存中…" : busy ? "上传中…" : batch ? `保存 ${count} 条治疗记录` : "保存记录"}
          </Button>}
      </div>}
    </DialogContent>
  </Dialog>;
}
