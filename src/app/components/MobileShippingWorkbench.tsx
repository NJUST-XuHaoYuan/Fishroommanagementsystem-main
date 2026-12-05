import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowLeft, Camera, CheckCircle2, ChevronRight, Images, Loader2, Play, RefreshCw, Search, Trash2, Truck, Video, X } from "lucide-react";
import { useStore, type Store } from "../store";
import { authHeaders, authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { usePermission } from "../utils/permissions";
import { MAX_ORIGINAL_IMAGE_BYTES, MAX_ORIGINAL_VIDEO_BYTES, originalMediaKind, uploadOriginalMedia } from "../utils/media";
import { distinctPackingMedia, packingMedia, packingProgress, packingReady, samePackingMedia } from "../utils/mobileShipping.mjs";
import { isPickingEntryForShipment, pickingRecordedTime, type ShipmentPickingEntry } from "../utils/shipmentPickingSlip";
import { retainNewerOwnerAssignments } from "../utils/orderOwnerAssignment";
import { retainNewerWholesaleOrderTags } from "./OrderWholesaleTag";
import { ShipmentPickingSlipContent } from "./ShipmentPickingSlipDialog";
import { MobileVideoCaptureDialog } from "./MobileVideoCaptureDialog";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import "./mobile-shipping.css";

type PackingMedia = { photos: string[]; videos: string[] };
type ListPage = { items: ShipmentPickingEntry[]; total: number; nextOffset: number | null; warnings: string[] };
type Step = "picking" | "media" | "confirm" | "done";
const MAX_MEDIA = 12;

async function requestShipping(path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(`/api/${path}`, { method: body === undefined ? "GET" : "POST", headers: body === undefined ? authHeaders() : authJsonHeaders(), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) {
    const error = new Error(result.error || (response.status === 401 ? "登录已过期，请重新登录。" : "请求失败，请重试。"));
    Object.assign(error, { code: result.code, status: response.status });
    throw error;
  }
  return result;
}

/** Dedicated server projection: never derive this work list from the owner's order list. */
export function MobileShippingWorkbench() {
  const { state, activeSiteId } = useStore();
  const { canUpdate } = usePermission("orders");
  const [tab, setTab] = useState<"outbound" | "shipped">("outbound");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<{ key: string; value: ListPage } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ key: string; id: string } | null>(null);
  const session = captureNewCustomerSession();
  const identity = JSON.stringify([activeSiteId, session?.key, state.user?.username, state.user?.role, state.user?.account, canUpdate]);
  const key = JSON.stringify([identity, tab, query, revision]);
  const currentKey = useRef(key); currentKey.current = key;
  const loadingRef = useRef(false);
  const list = page?.key === key ? page.value : null;
  const siteName = state.sites?.find(site => site.id === activeSiteId)?.name || "授权场地";

  useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => { setSelected(null); setSearch(""); setQuery(""); }, [identity]);

  const load = async (offset: number, signal?: AbortSignal) => {
    const captured = captureNewCustomerSession();
    const requestKey = key;
    const valid = () => !signal?.aborted && currentKey.current === requestKey && isNewCustomerSessionCurrent(captured);
    if (!captured || !canUpdate) return;
    loadingRef.current = true; setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ siteId: activeSiteId, status: tab, offset: String(offset), limit: "30", search: query });
      const result = await requestShipping(`shipping-workbench?${params}`, undefined, signal);
      if (!valid()) return;
      if (!Array.isArray(result.items) || !result.items.every((entry: ShipmentPickingEntry) => isPickingEntryForShipment(entry, entry?.shipment?.id))
        || !Number.isSafeInteger(result.total) || result.total < 0 || result.offset !== offset
        || (result.hasMore && (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset))) throw new Error("出库单列表不完整，请刷新后重试。");
      setPage(previous => ({ key: requestKey, value: {
        items: [...(offset && previous?.key === requestKey ? previous.value.items : []), ...result.items].filter((entry, index, all) => all.findIndex(other => other.shipment.id === entry.shipment.id) === index),
        total: result.total, nextOffset: result.hasMore ? result.nextOffset : null,
        warnings: (Array.isArray(result.warnings) ? result.warnings : []).flatMap((warning: { message?: unknown }) => typeof warning?.message === "string" ? [warning.message] : []),
      } }));
    } catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : "出库单加载失败，请重试。"); }
    finally { if (valid()) { loadingRef.current = false; setLoading(false); } }
  };

  useEffect(() => {
    const controller = new AbortController();
    setPage(null); setError(""); loadingRef.current = false; setLoading(false);
    if (canUpdate) void load(0, controller.signal);
    return () => controller.abort();
  }, [key]);

  if (!canUpdate) return <p className="ms-empty">当前账号没有发货操作权限，请联系管理员。</p>;
  return <section className="mobile-shipping" aria-label="发货工作台">
    <p className="ms-note mb-3">{siteName} · 选择出库单，按缸位找鱼并记录打包凭证。</p>
    <div className="ms-tabs" aria-label="发货状态"><button type="button" aria-pressed={tab === "outbound"} onClick={() => setTab("outbound")}>待打包</button><button type="button" aria-pressed={tab === "shipped"} onClick={() => setTab("shipped")}>已发货 / 自提</button></div>
    <div className="ms-search"><label><Search aria-hidden="true" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="订单号、鱼只编号或品种" aria-label="搜索出库单" /></label><Button variant="outline" size="icon" aria-label="刷新出库单" disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw /></Button></div>
    {error && <div role="alert" className="ms-error">{error}<Button variant="ghost" onClick={() => { if (!loadingRef.current) void load(list?.nextOffset ?? 0); }}>重试</Button></div>}
    {list && <p className="ms-note mb-2 text-sm">共 {list.total} 张出库单</p>}
    {list?.warnings.map(message => <p key={message} className="ms-note mb-3 text-sm" role="status">{message}</p>)}
    <div className="ms-list">{list?.items.map(entry => {
      const { shipment, pickingSlip: slip } = entry;
      return <button type="button" className="ms-order" key={shipment.id} onClick={() => setSelected({ key: identity, id: shipment.id })} aria-label={`打开出库单 ${slip.orderNo}`}>
        <div><strong>{slip.orderNo}</strong><div className="ms-order-meta"><span>{shipment.shipMethod === "pickup" ? "上门自提" : shipment.carrier || "快递 / 物流"}</span><span>{slip.items.length} 条鱼</span></div><span className={`ms-state ${packingReady(shipment) ? "ms-state-ready" : ""}`}>{shipment.status === "outbound" ? packingReady(shipment) ? "凭证已齐 · 待确认" : packingProgress(shipment) : shipment.shipMethod === "pickup" ? "已自提" : "已发货"}</span><small>{pickingRecordedTime(shipment.shippedAt || shipment.createdAt || shipment.outboundDate)}</small></div><ChevronRight aria-hidden="true" />
      </button>;
    })}</div>
    {loading && <p role="status" className="ms-empty">正在加载出库单…</p>}
    {!loading && !error && list?.items.length === 0 && <p className="ms-empty">{query ? "没有找到匹配的出库单，试试其他编号或品种。" : tab === "outbound" ? "暂无待打包的出库单。订单点击出库后，会出现在这里。" : "暂无已发货或已自提记录。"}</p>}
    {list?.nextOffset != null && <Button variant="outline" className="ms-primary mt-4" disabled={loading} onClick={() => { if (!loadingRef.current) void load(list.nextOffset!); }}>加载更多</Button>}
    {selected?.key === identity && <MobileShippingTask key={`${identity}:${selected.id}`} shipmentId={selected.id} onClose={() => { setSelected(null); setRevision(value => value + 1); }} />}
  </section>;
}

function MobileShippingTask({ shipmentId, onClose }: { shipmentId: string; onClose: () => void }) {
  const { state, setState, activeSiteId } = useStore();
  const { canUpdate } = usePermission("orders");
  const [entry, setEntry] = useState<ShipmentPickingEntry | null>(null);
  const [step, setStep] = useState<Step>("picking");
  const [media, setMedia] = useState<PackingMedia>({ photos: [], videos: [] });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const albumInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const saved = useRef<PackingMedia>({ photos: [], videos: [] });
  const draft = useRef(media); draft.current = media;
  const fileDigests = useRef(new Map<string, string>());
  const captured = useRef(captureNewCustomerSession());
  const context = JSON.stringify([shipmentId, activeSiteId, state.user?.username, state.user?.role, state.user?.account, canUpdate]);
  const initialContext = useRef(context);
  const latestContext = useRef(context); latestContext.current = context;
  const current = () => mounted.current && initialContext.current === latestContext.current && isNewCustomerSessionCurrent(captured.current);
  const shipment = entry?.shipment;
  const pickup = shipment?.shipMethod === "pickup";
  const editable = shipment?.status === "outbound" && canUpdate;
  const dirty = !samePackingMedia(media, saved.current);
  const ready = Boolean(shipment && packingReady(shipment, media));

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [step]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (busyRef.current || !samePackingMedia(draft.current, saved.current)) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setEntry(null); setError(""); setConflict(false);
    void (async () => {
      try {
        if (!current()) return;
        const result = await requestShipping(`shipments/picking-slip?shipmentId=${encodeURIComponent(shipmentId)}`, undefined, controller.signal);
        if (!current() || controller.signal.aborted) return;
        if (!isPickingEntryForShipment(result, shipmentId)) throw new Error("出库单资料不完整，请刷新后重试。");
        const initial = packingMedia(result.shipment);
        saved.current = initial; draft.current = initial; setMedia(initial); setEntry(result);
      } catch (cause) { if (current() && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "出库单加载失败。"); }
    })();
    return () => controller.abort();
  }, [shipmentId, reload]);

  const mergeResult = (result: { shipment?: Store["shipments"][number]; orders?: Store["orders"]; operationLog?: Store["operationLogs"][number] }) => {
    if (!current()) return;
    setState(previous => {
      if (!current() || !isNewCustomerSessionCurrent(captured.current, previous.user) || result.shipment?.id !== shipmentId) return previous;
      const updatedOrder = result.orders?.find(order => order.id === result.shipment!.orderId);
      return { ...previous,
        shipments: previous.shipments.some(item => item.id === shipmentId) ? previous.shipments.map(item => item.id === shipmentId ? result.shipment! : item) : previous.shipments,
        orders: updatedOrder ? retainNewerOwnerAssignments(previous.orders, retainNewerWholesaleOrderTags(previous.orders, previous.orders.map(item => item.id === updatedOrder.id ? updatedOrder : item))) : previous.orders,
        operationLogs: result.operationLog ? [result.operationLog, ...(previous.operationLogs || []).filter(item => item.id !== result.operationLog!.id)].slice(0, 10000) : previous.operationLogs,
      };
    });
  };

  const saveMedia = async (next: PackingMedia) => {
    if (!current() || !editable) return false;
    const result = await requestShipping("shipments/packing-proof", { shipmentId, packingProof: next.photos, packingVideos: next.videos, expectedPackingProof: saved.current.photos, expectedPackingVideos: saved.current.videos });
    if (!current()) return false;
    if (result.shipment?.id !== shipmentId) throw new Error("返回的出库单不匹配，请刷新核对。");
    const persisted = packingMedia(result.shipment);
    if (!samePackingMedia(next, persisted)) throw new Error("打包凭证尚未完整保存，请重试。");
    saved.current = persisted; draft.current = persisted; setMedia(persisted);
    setEntry(previous => previous ? { ...previous, shipment: result.shipment } : previous);
    mergeResult(result); return true;
  };

  const reportError = (cause: unknown) => {
    if (!current()) return;
    const stale = ["PACKING_PROOF_CONFLICT", "PACKING_STATUS_CONFLICT"].includes((cause as { code?: string })?.code || "");
    setConflict(stale);
    setError(cause instanceof Error ? cause.message : "保存失败，请重试。");
  };

  const perform = async (action: () => Promise<void>) => {
    if (busyRef.current || !current() || !editable) return;
    busyRef.current = true; setBusy(true); setError("");
    try { await action(); } catch (cause) { reportError(cause); }
    finally { if (current()) { busyRef.current = false; setBusy(false); setProgress(""); } }
  };

  const upload = async (files: File[]) => {
    if (!files.length || busyRef.current || dirty || conflict || !editable || !current()) return false;
    let complete = false;
    await perform(async () => {
      const expected = pickup ? "video" : "image";
      if (media.photos.length + media.videos.length + files.length > MAX_MEDIA) throw new Error(`每张出库单最多上传 ${MAX_MEDIA} 个附件。`);
      for (const file of files) {
        if (originalMediaKind(file) !== expected || file.size <= 0) throw new Error(pickup ? "请选择非空视频文件。" : "请选择非空照片文件。");
        if (file.size > (pickup ? MAX_ORIGINAL_VIDEO_BYTES : MAX_ORIGINAL_IMAGE_BYTES)) throw new Error(pickup ? "单段视频不能超过 300 MB。" : "单张照片不能超过 50 MB。");
      }
      for (let index = 0; index < files.length; index += 1) {
        if (!current()) return;
        const file = files[index];
        // Content comparison prevents selecting the same photo twice in this session.
        // The server also validates the stored content for submissions across sessions.
        const digest = !pickup && globalThis.crypto?.subtle ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))).map(byte => byte.toString(16).padStart(2, "0")).join("") : "";
        if (!current()) return;
        if (digest && [...draft.current.photos, ...draft.current.videos].includes(fileDigests.current.get(digest) || "")) throw new Error("这张照片已经上传，请再拍一张不同的打包照片。");
        setProgress(`正在上传 ${index + 1}/${files.length}…`);
        const url = await uploadOriginalMedia(file, { preserveOriginal: pickup, onProgress: event => { if (current()) setProgress(`正在上传 ${index + 1}/${files.length} · ${event.percent}%`); } });
        if (!current()) return;
        if (digest) fileDigests.current.set(digest, url);
        const next = { photos: distinctPackingMedia([...draft.current.photos, ...(!pickup ? [url] : [])]), videos: distinctPackingMedia([...draft.current.videos, ...(pickup ? [url] : [])]) };
        draft.current = next; setMedia(next); setProgress("正在保存到出库单…");
        if (!await saveMedia(next)) return;
      }
      complete = true;
    });
    return complete;
  };

  const picked = (event: ChangeEvent<HTMLInputElement>) => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; void upload(files); };
  const close = () => {
    if (busyRef.current) return;
    if (dirty && !window.confirm("有打包凭证尚未保存到出库单。离开将放弃这些未保存的更改，确定离开？")) return;
    onClose();
  };
  const refreshTask = () => {
    if (busyRef.current) return;
    if (dirty && !window.confirm("重新加载将放弃本页未保存的更改，以服务器上的凭证为准。继续？")) return;
    setReload(value => value + 1);
  };
  const remove = (kind: keyof PackingMedia, index: number) => void perform(async () => {
    const next = { ...draft.current, [kind]: draft.current[kind].filter((_, i) => i !== index) };
    draft.current = next; setMedia(next); setProgress("正在保存…"); await saveMedia(next);
  });
  const confirm = () => void perform(async () => {
    if (dirty || conflict || !ready) throw new Error("请先上传并保存完整的打包凭证。");
    setProgress(pickup ? "正在确认自提…" : "正在确认发货…");
    const result = await requestShipping("shipments/confirm", { shipmentId, expectedPackingProof: saved.current.photos, expectedPackingVideos: saved.current.videos });
    if (!current()) return;
    if (result.shipment?.id !== shipmentId || !["shipped", "delivered"].includes(result.shipment.status)) throw new Error("尚未确认成功，请刷新核对后重试。");
    mergeResult(result); setEntry(previous => previous ? { ...previous, shipment: result.shipment } : previous); setStep("done");
  });

  const title = step === "picking" ? "找鱼清单" : step === "media" ? pickup ? "打包前视频" : "打包照片" : step === "confirm" ? pickup ? "确认自提" : "确认发货" : pickup ? "自提已完成" : "已确认发货";
  const mediaDisplay = <div className="ms-media-grid">{media.photos.map((src, index) => <div className="ms-media-item" key={`photo:${src}`}><MediaPreviewTrigger src={src} allowDownload={false} title={`打包照片 ${index + 1}`} ariaLabel={`预览打包照片 ${index + 1}`} className="ms-media-preview"><ImageWithFallback src={src} alt={`打包照片 ${index + 1}`} /></MediaPreviewTrigger>{editable && step === "media" && <Button variant="ghost" disabled={busy || dirty || conflict} onClick={() => remove("photos", index)} aria-label={`移除照片 ${index + 1}`}><Trash2 />移除</Button>}</div>)}{media.videos.map((src, index) => <div className="ms-media-item" key={`video:${src}`}><MediaPreviewTrigger src={src} mediaType="video" allowDownload={false} title={`打包前视频 ${index + 1}`} ariaLabel={`预览打包前视频 ${index + 1}`} className="ms-media-preview"><Play /><span>视频 {index + 1}</span></MediaPreviewTrigger>{editable && step === "media" && <Button variant="ghost" disabled={busy || dirty || conflict} onClick={() => remove("videos", index)} aria-label={`移除视频 ${index + 1}`}><Trash2 />移除</Button>}</div>)}</div>;

  return <Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent className="mobile-shipping-dialog" onEscapeKeyDown={event => { event.preventDefault(); close(); }} onInteractOutside={event => event.preventDefault()}>
    <header className="ms-dialog-head" data-no-dialog-drag><button type="button" aria-label="返回上一步" disabled={busy} onClick={() => { if (step === "picking" || step === "done") close(); else setStep(step === "confirm" ? "media" : "picking"); }}><ArrowLeft /></button><div><DialogTitle>{title}</DialogTitle>{editable && <p>第 {step === "picking" ? 1 : step === "media" ? 2 : 3} 步 / 共 3 步</p>}</div><button type="button" aria-label="关闭发货单" disabled={busy} onClick={close}><X /></button></header>
    <DialogDescription className="sr-only">按出库单找鱼，记录打包凭证后确认发货。快递物流至少两张照片，自提至少一段打包前视频。</DialogDescription>
    <div className="ms-dialog-body" ref={bodyRef}><div className="ms-dialog-inner">
      {error && <div role="alert" className="ms-error">{error}{!busy && <div className="mt-2">{dirty && !conflict ? <Button variant="outline" onClick={() => void perform(async () => { setProgress("正在重试保存…"); await saveMedia(draft.current); })}>重试保存</Button> : <Button variant="outline" onClick={refreshTask}>重新加载出库单</Button>}</div>}</div>}
      {busy && <p role="status" className="ms-progress"><Loader2 className="size-4 animate-spin" />{progress || "正在保存…"}</p>}
      {!entry && !error && <p role="status" className="ms-empty">正在加载出库单…</p>}
      {entry && step === "picking" && <><ShipmentPickingSlipContent slip={entry.pickingSlip} shipment={entry.shipment} />{!editable && <section><h3 className="mb-3 text-base font-semibold">已保存的打包凭证</h3>{media.photos.length + media.videos.length ? mediaDisplay : <p className="ms-note">历史发货未留存打包凭证。</p>}</section>}</>}
      {entry && step === "media" && <><div className="ms-step-heading"><p className="mb-2">{entry.pickingSlip.orderNo} · {entry.pickingSlip.items.length} 条鱼</p><h3>{pickup ? "先拍下交给客户的鱼" : "拍两张，留下打包记录"}</h3>{pickup ? <p>在打包前拍清鱼只，至少上传 1 段视频，之后才能确认自提。</p> : <ol className="ms-guide"><li>捞鱼后：拍清本次发出的鱼。</li><li>封箱前：拍清鱼袋与装箱情况。</li></ol>}</div>
        <input ref={photoInput} className="hidden" type="file" accept="image/*" capture="environment" disabled={busy || dirty || conflict || !editable} onChange={picked} aria-label="拍摄打包照片" />
        <input ref={albumInput} className="hidden" type="file" accept={pickup ? "video/*" : "image/*"} multiple disabled={busy || dirty || conflict || !editable} onChange={picked} aria-label={pickup ? "选择自提视频文件" : "选择打包照片文件"} />
        {editable && <div className="ms-capture-actions"><Button className="ms-primary" disabled={busy || dirty || conflict || media.photos.length + media.videos.length >= MAX_MEDIA} onClick={() => pickup ? setCameraOpen(true) : photoInput.current?.click()}>{pickup ? <Video /> : <Camera />}{pickup ? "拍打包前视频" : "拍打包照片"}</Button><Button variant="ghost" disabled={busy || dirty || conflict || media.photos.length + media.videos.length >= MAX_MEDIA} onClick={() => albumInput.current?.click()}><Images />从相册选择</Button></div>}
        <div><p className="mb-3 font-medium">{packingProgress(shipment, media)}</p>{mediaDisplay}</div><p className="ms-note text-sm">{dirty ? "有附件尚未保存，请重试保存后继续。" : media.photos.length + media.videos.length ? "附件已保存到出库单，可关闭页面，稍后继续。" : "附件上传后自动保存，可关闭页面，稍后继续。"}{pickup ? "视频按原文件上传。" : "照片调用手机相机拍摄，按原文件上传。"}</p>
      </>}
      {entry && step === "confirm" && <><div className="ms-step-heading"><h3>{pickup ? "鱼已交给客户？" : "确认本次打包已完成"}</h3><p>{pickup ? "确认后，本次自提记为已完成。" : "确认后，本次出库单进入运输中。"}</p></div><dl className="ms-facts"><div><dt>订单</dt><dd>{entry.pickingSlip.orderNo}</dd></div><div><dt>本次鱼只</dt><dd>{entry.pickingSlip.items.length} 条</dd></div><div><dt>运输方式</dt><dd>{pickup ? "上门自提" : shipment?.carrier || "快递 / 物流"}</dd></div>{!pickup && <div><dt>运单号</dt><dd>{shipment?.trackingNo || "待补录"}</dd></div>}<div><dt>打包凭证</dt><dd>{pickup ? `${media.videos.length} 段视频` : `${media.photos.length} 张照片`}已保存</dd></div></dl>{mediaDisplay}{!pickup && <p className="ms-note text-sm">运单号及实际运费可在订单的「物流运输」中补录。</p>}</>}
      {entry && step === "done" && <div className="ms-success"><CheckCircle2 /><h3>{pickup ? "自提已完成" : "已确认发货"}</h3><p>{entry.pickingSlip.orderNo}<br />打包凭证已保存在本次出库单，可在「已发货 / 自提」中查看。</p></div>}
    </div></div>
    <footer className="ms-dialog-footer"><div>{entry ? step === "done" || !editable ? <Button onClick={close}>返回发货工作台</Button> : step === "picking" ? <Button disabled={busy} onClick={() => setStep("media")}>{pickup ? "下一步：拍自提视频" : "下一步：打包拍照"}<ChevronRight /></Button> : step === "media" ? <><Button disabled={busy || dirty || conflict || !ready} onClick={() => setStep("confirm")}>{pickup ? "下一步：确认自提" : "下一步：确认发货"}<ChevronRight /></Button>{!ready && <small>{pickup ? "保存至少 1 段打包前视频后继续" : "保存至少 2 张不同的打包照片后继续"}</small>}</> : <Button disabled={busy || dirty || conflict || !ready} onClick={confirm}><Truck />{busy ? "正在确认…" : pickup ? "确认已交给客户" : "确认发货"}</Button> : <Button variant="outline" onClick={close}>返回发货工作台</Button>}</div></footer>
    {cameraOpen && <MobileVideoCaptureDialog onClose={() => setCameraOpen(false)} onChooseAlbum={() => { setCameraOpen(false); albumInput.current?.click(); }} onUse={async file => { const success = await upload([file]); if (success && current()) setCameraOpen(false); return success; }} uploadStatus={progress} />}
  </DialogContent></Dialog>;
}
