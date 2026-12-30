import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ClipboardList, Download, Loader2, MapPin, PencilLine, RefreshCw, X } from "lucide-react";
import { useStore } from "../store";
import { authHeaders, authJsonHeaders } from "../utils/authSession";
import { shipmentJson } from "../utils/shipmentRequest";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import {
  groupPickingItems, isPendingPickingPreview, isPickingEntryForShipment, pickingItemKey, pickingPrintRequest, pickingRecordedTime,
  type PickingSafeShipment, type ShipmentPickingEntry, type ShipmentPickingItem, type ShipmentPickingSlip,
} from "../utils/shipmentPickingSlip";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import "./ShipmentPickingSlipDialog.css";

const statusLabels: Record<string, string> = { preparing: "已取消出库", outbound: "待打包发货", shipped: "运输中", delivered: "已签收", damaged: "已登记损耗" };

type PrintEditor = {
  notes: ReadonlyMap<string, string>;
  change: (key: string, value?: string) => void;
  disabled: boolean;
};

function PickingRow({ item, shipmentId, editor }: { item: ShipmentPickingItem; shipmentId: string; editor?: PrintEditor }) {
  const key = pickingItemKey(shipmentId, item.stockItemId);
  const fieldId = useId();
  const note = editor?.notes.get(key);
  const identity = [item.productName, item.fishCode || item.stockItemId].join(" ");
  return <li className="shipment-picking-row min-w-0 space-y-2 py-3">
    <div className="flex min-w-0 items-start gap-3">
      <span aria-hidden="true" className="shipment-picking-checkbox mt-2 hidden size-4 shrink-0 rounded-sm border border-foreground/60" />
      {item.imageUrl && <ImageWithFallback loading="lazy" src={item.imageUrl} alt={item.productName} className="shipment-picking-image size-14 shrink-0 rounded-md border object-cover" />}
      <div className="min-w-0 flex-1">
        <p className="break-words text-base font-semibold">{item.productName}</p>
        <p className="mt-0.5 break-words text-muted-foreground">{[item.size, item.origin].filter(Boolean).join(" · ") || "规格未留存"}</p>
        <p className="mt-1 break-all font-medium">{item.fishCode ? `鱼只编号 ${item.fishCode}` : `库存编号 ${item.stockItemId}`}</p>
        {item.fishCode && <p className="mt-0.5 break-all text-xs text-muted-foreground">库存编号 {item.stockItemId}</p>}
      </div>
      {editor && note === undefined
        ? <Button type="button" variant="outline" className="shipment-picking-no-print min-h-11 shrink-0 gap-1 px-2.5 text-primary"
            aria-label={`给${identity}加备注`} disabled={editor.disabled} onClick={() => editor.change(key, "")}>
            <PencilLine className="size-4" aria-hidden="true" />加备注
          </Button>
        : <span className="shrink-0 text-sm">1 条</span>}
    </div>
    {editor && note !== undefined && <div className="shipment-picking-no-print rounded-lg border border-primary/20 bg-primary/5 px-3 pb-3">
      <div className="flex items-center justify-between gap-2">
        <label className="text-sm font-medium" htmlFor={fieldId}>出库备注</label>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{note.length}/200</span>
        <Button type="button" variant="ghost" className="min-h-11 min-w-11" disabled={editor.disabled}
          aria-label={`移除${identity}的出库备注`} onClick={() => editor.change(key)}><X className="size-4" aria-hidden="true" /></Button>
      </div>
      <Textarea autoFocus id={fieldId} aria-label={`${identity}的出库备注`} rows={2} maxLength={200} autoComplete="off"
        placeholder="例如，单独装袋，袋上标记 2 号" value={note} disabled={editor.disabled}
        className="max-h-40 scroll-mt-20 scroll-mb-28 bg-background" onChange={event => editor.change(key, event.target.value)} />
    </div>}
  </li>;
}

function PickingContacts({ info }: { info: ShipmentPickingSlip["orderInfo"] }) {
  return <>
    <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-muted-foreground">订单负责人</dt><dd className="min-w-0 break-words font-medium">{info?.ownerName || "未登记"}</dd></div>
    <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-muted-foreground">客户</dt><dd className="min-w-0 break-words font-medium">{info?.customerName || "未关联客户"}{info?.customerPhone && <span className="ml-2 font-normal">{info.customerPhone}</span>}</dd></div>
    {info?.shippingAddress && <div className="flex min-w-0 gap-2 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">收货地址</dt><dd className="min-w-0 whitespace-pre-wrap break-words">{info.shippingAddress}</dd></div>}
  </>;
}

/** Shared by the desktop picking-slip dialog and the phone's finding-fish step. */
export function ShipmentPickingSlipContent({ slip, shipment, editor, batchLabel }: { slip: ShipmentPickingSlip; shipment: PickingSafeShipment; editor?: PrintEditor; batchLabel?: string }) {
  const groups = groupPickingItems(slip.items);
  const pickup = shipment.shipMethod === "pickup";
  const status = pickup && shipment.status === "outbound" ? "待自提"
    : pickup && shipment.status === "delivered" ? "已自提"
    : statusLabels[shipment.status] || "状态待核对";
  return <article className="shipment-picking-content min-w-0 space-y-5 text-sm">
    <header className="space-y-3 border-b pb-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="break-all text-xl font-semibold">{batchLabel || slip.orderNo || "订单编号未留存"}</h2></div>
        <span className="rounded-md border px-2 py-1 text-sm">{status}</span>
      </div>
      <dl className="shipment-picking-summary grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {!batchLabel && <PickingContacts info={slip.orderInfo} />}
        <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-muted-foreground">配送方式</dt><dd className="min-w-0 break-words font-medium">{pickup ? "上门自提" : shipment.carrier || slip.carrier || "待填写"}</dd></div>
        <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-muted-foreground">出库数量</dt><dd>{slip.items.length} 条 · {groups.length} 个位置</dd></div>
        {!pickup && shipment.trackingNo && <div className="flex min-w-0 gap-2 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">运单号</dt><dd className="min-w-0 break-all">{shipment.trackingNo}</dd></div>}
      </dl>
      {slip.carrier && shipment.carrier && slip.carrier !== shipment.carrier && <p className="text-xs text-muted-foreground">出库时承运方：{slip.carrier}</p>}
      {slip.historicalFallback && <p className="flex items-start gap-2 text-sm text-amber-900"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span>历史单：缸位按当前档案显示，请现场核对。</span></p>}
      {shipment.status === "preparing" && <p className="font-medium text-amber-800">本次出库已取消，请勿按此单捞鱼。</p>}
    </header>
    <div className="space-y-5">{groups.map(group => <section key={group.key} className="shipment-picking-group min-w-0">
      <h3 className="mb-2 flex items-start justify-between gap-3 border-b pb-2 text-base font-semibold"><span className="flex min-w-0 items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="break-words">{group.location}</span></span><span className="shrink-0 text-sm font-normal">{group.items.length} 条</span></h3>
      {group.kind !== "tank" && group.kind !== "treatment" && <p className="mb-2 text-sm font-medium text-amber-800">{group.kind === "transfer" ? "移缸在途鱼，请向签发 / 转运人员核对实物。" : "缸位待核对，请确认实物所在位置。"}</p>}
      <ul className="divide-y">{group.items.map(item =>
        <PickingRow key={item.stockItemId} item={item} shipmentId={shipment.id} editor={editor} />
      )}</ul>
    </section>)}</div>
    <footer className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t pt-3 text-xs leading-5 text-muted-foreground"><span className="break-all">出库单号 {slip.id}</span>{!slip.historicalFallback && <span>出库时间 {pickingRecordedTime(slip.createdAt)}{(slip.createdByName || slip.createdBy) && ` · 出库人 ${slip.createdByName || slip.createdBy}`}</span>}</footer>
  </article>;
}

type PickingDialogProps = { shipmentId?: string | null; orderId?: string | null; onClose: () => void };

export function ShipmentPickingSlipDialog({ shipmentId, orderId, onClose }: PickingDialogProps) {
  const { state, activeSiteId } = useStore();
  if (!shipmentId && !orderId) return null;
  const session = captureNewCustomerSession();
  const key = JSON.stringify([shipmentId, orderId, activeSiteId, session?.key, state.user?.username, state.user?.role, state.user?.visibleSiteIds]);
  // Unmount the entire editor on close or context change. No draft lives in
  // order state, session storage, local storage or the user's next export.
  return <PickingDialog key={key} shipmentId={shipmentId} orderId={orderId} onClose={onClose} />;
}

function PickingDialog({ shipmentId, orderId, onClose }: PickingDialogProps) {
  const { state } = useStore();
  const target = orderId ? `orderId=${encodeURIComponent(orderId)}` : `shipmentId=${encodeURIComponent(shipmentId || "")}`;
  const [entries, setEntries] = useState<ShipmentPickingEntry[]>([]);
  const [notes, setNotes] = useState(new Map<string, string>());
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [stale, setStale] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const downloadController = useRef<AbortController | null>(null);
  const downloadUrls = useRef(new Set<string>());

  useEffect(() => () => {
    downloadController.current?.abort();
    downloadController.current = null;
    for (const url of downloadUrls.current) URL.revokeObjectURL(url);
    downloadUrls.current.clear();
  }, []);

  useEffect(() => {
    setEntries([]); setError(""); setDownloadError(""); setStale(false);
    const controller = new AbortController();
    const capturedSession = captureNewCustomerSession();
    const valid = () => !controller.signal.aborted && isNewCustomerSessionCurrent(capturedSession);
    if (!capturedSession) { setError("登录已过期，请重新登录后查看出库单。"); return; }
    void (async () => {
      try {
        const { response, result: payload } = await shipmentJson(`/api/shipments/picking-slip?${target}`, { headers: authHeaders(), cache: "no-store", signal: controller.signal });
        if (!valid()) return;
        if (!response.ok || payload.ok !== true) throw new Error(response.status === 403 ? "当前账号无权查看这张出库单。" : payload.error || "出库单加载失败，请重试。");
        let items: ShipmentPickingEntry[] | undefined;
        if (orderId && isPendingPickingPreview(payload.entries, orderId)) items = payload.entries;
        else if (shipmentId && isPickingEntryForShipment(payload, shipmentId)) items = [payload];
        if (!items) throw new Error("出库单资料不完整，请刷新后重试。");
        const keys = new Set(items.flatMap(({ shipment, pickingSlip }) =>
          pickingSlip.items.map(item => pickingItemKey(shipment.id, item.stockItemId))));
        setNotes(old => new Map([...old].filter(([key]) => keys.has(key))));
        setEntries(items);
      } catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : "出库单加载失败，请重试。"); }
    })();
    return () => controller.abort();
  }, [shipmentId, orderId, target, revision]);

  const editor: PrintEditor = {
    notes, disabled: downloading || stale,
    change(key, value) {
      setNotes(old => {
        const next = new Map(old);
        if (value === undefined) next.delete(key);
        else next.set(key, value);
        return next;
      });
    },
  };
  const entry = entries[0];
  const total = entries.reduce((sum, item) => sum + item.pickingSlip.items.length, 0);
  const noted = [...notes.values()].filter(note => note.trim()).length;
  const multiple = entries.length > 1;
  const pickup = entry?.shipment.shipMethod === "pickup";

  const downloadPdf = async () => {
    if (!entry || stale || downloadController.current) return;
    const capturedSession = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(capturedSession, state.user)) {
      setDownloadError("登录状态已变化，请重新登录后下载出库单。");
      return;
    }
    const controller = new AbortController();
    downloadController.current = controller;
    const valid = () => !controller.signal.aborted && downloadController.current === controller && isNewCustomerSessionCurrent(capturedSession, state.user);
    setDownloading(true); setDownloadError("");
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 60_000);
    try {
      const response = await fetch(`/api/shipments/picking-slip.pdf?${target}`, {
        method: "POST", headers: authJsonHeaders(), body: JSON.stringify(pickingPrintRequest(entries, notes)),
        cache: "no-store", signal: controller.signal,
      });
      if (!valid()) return;
      if (!response.ok || response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/pdf") {
        const payload = await response.json().catch(() => null);
        if (!valid()) return;
        if (response.status === 409 || response.status === 404) setStale(true);
        throw new Error(response.status === 401 ? "登录已过期，请重新登录后下载。" : response.status === 403 ? "当前账号无权下载这张出库单。" : typeof payload?.error === "string" ? payload.error : "PDF 生成失败，请重试。");
      }
      const blob = await response.blob();
      if (!valid()) return;
      if (!blob.size || await blob.slice(0, 5).text() !== "%PDF-") throw new Error("出库单 PDF 文件不完整，请重新下载。");
      if (!valid()) return;
      const orderNo = (entry.pickingSlip.orderNo || "未编号").normalize("NFKC")
        .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100) || "未编号";
      const objectUrl = URL.createObjectURL(blob);
      downloadUrls.current.add(objectUrl);
      const link = document.createElement("a");
      link.href = objectUrl; link.download = `出库单-${orderNo}.pdf`; link.hidden = true;
      document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); }
      window.setTimeout(() => { URL.revokeObjectURL(objectUrl); downloadUrls.current.delete(objectUrl); }, 1_000);
    } catch (cause) {
      if ((valid() || timedOut && downloadController.current === controller && isNewCustomerSessionCurrent(capturedSession, state.user))) {
        setDownloadError(timedOut ? "PDF 生成超时，请重试。" : cause instanceof TypeError ? "网络连接失败，请检查网络后重试。" : cause instanceof Error ? cause.message : "PDF 下载失败，请重试。");
      }
    } finally {
      window.clearTimeout(timeout);
      if (downloadController.current === controller) { downloadController.current = null; setDownloading(false); }
    }
  };

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent ref={dialogRef} data-shipment-picking-print="true" className="shipment-picking-dialog min-w-0 sm:max-w-3xl" aria-describedby={undefined}
      onOpenAutoFocus={event => { event.preventDefault(); dialogRef.current?.focus({ preventScroll: true }); }}
      onInteractOutside={event => { if (noted || downloading) event.preventDefault(); }}>
      <DialogHeader>
        <DialogTitle className="flex flex-wrap items-center gap-2 pr-9">
          <ClipboardList className="size-5" aria-hidden="true" />
          {orderId ? pickup ? "待自提出库单" : "待发货出库单" : "出库单"}
          {entry && <span className="text-sm font-normal text-muted-foreground">{multiple && `${entries.length} 批 · `}共 {total} 条</span>}
        </DialogTitle>
      </DialogHeader>
      <div className="picking-scroll min-h-0 min-w-0 overflow-y-auto overscroll-contain">
        {entry ? <>
          {multiple && <div className="mb-4 space-y-2">
            <h2 className="break-all text-xl font-semibold">{entry.pickingSlip.orderNo}</h2>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2"><PickingContacts info={entry.pickingSlip.orderInfo} /></dl>
          </div>}
          <div className="space-y-4">{entries.map(({ shipment, pickingSlip }, index) =>
            <div key={shipment.id} className={multiple ? "rounded-lg border p-3 sm:p-4" : ""}>
              <ShipmentPickingSlipContent slip={pickingSlip} shipment={shipment} editor={editor}
                batchLabel={multiple ? `第 ${index + 1} / ${entries.length} 批` : undefined} />
            </div>
          )}</div>
        </> : error ? <div role="alert" className="py-5">
          <p className="text-sm text-destructive">{error}</p>
          <Button className="mt-3 min-h-11" variant="outline" onClick={() => setRevision(value => value + 1)}><RefreshCw className="size-4" />重新加载</Button>
        </div> : <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在加载出库单…</p>}
      </div>
      {entry && <div className="shipment-picking-no-print space-y-2 border-t bg-background pt-3">
        {downloadError && <p role="alert" className="text-sm text-destructive">{downloadError}</p>}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-muted-foreground">
            {noted > 0 && <span className="mr-2 font-medium text-primary">已备注 {noted} 条</span>}
            备注仅用于本次 PDF，关闭后清空。
          </p>
          {stale ? <Button type="button" variant="outline" className="min-h-11" onClick={() => setRevision(value => value + 1)}>
            <RefreshCw className="size-4" />刷新出库单
          </Button> : <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={downloading} onClick={() => void downloadPdf()}>
            {downloading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Download className="size-4" aria-hidden="true" />}
            {downloading ? "正在生成 PDF…" : downloadError ? "重新下载 PDF" : "下载 PDF 出库单"}
          </Button>}
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
