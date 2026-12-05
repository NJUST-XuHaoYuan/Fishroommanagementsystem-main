import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ClipboardList, Loader2, MapPin, Printer, RefreshCw, Truck } from "lucide-react";
import { useStore } from "../store";
import { authHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { groupPickingItems, isPickingEntryForShipment, pickingRecordedTime, type ShipmentPickingEntry, type ShipmentPickingSlip, type PickingSafeShipment } from "../utils/shipmentPickingSlip";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import "./ShipmentPickingSlipDialog.css";

const statusLabels: Record<string, string> = { preparing: "已取消出库", outbound: "待打包发货", shipped: "运输中", delivered: "已签收", damaged: "已登记损耗" };

/** Shared by the desktop print dialog and the phone's finding-fish step. */
export function ShipmentPickingSlipContent({ slip, shipment }: { slip: ShipmentPickingSlip; shipment: PickingSafeShipment }) {
  const groups = groupPickingItems(slip.items);
  const pickup = shipment.shipMethod === "pickup";
  return <article className="shipment-picking-content min-w-0 space-y-5 text-sm">
    <header className="space-y-3 border-b pb-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="break-all text-xl font-semibold">{slip.orderNo || "订单编号未留存"}</h2><p className="mt-1 text-muted-foreground">本次出库 {slip.items.length} 条 · {groups.length} 个位置</p></div>
        <span className="rounded-md border px-2 py-1 text-sm">{statusLabels[shipment.status] || "状态待核对"}</span>
      </div>
      <div className="rounded-lg border p-3"><p className="flex items-center gap-2 text-base font-semibold"><Truck className="size-4 shrink-0" aria-hidden="true" />{pickup ? "上门自提" : shipment.carrier || "快递 / 物流待填写"}</p>{!pickup && <p className="mt-1 break-all text-muted-foreground">{shipment.trackingNo ? `运单号 ${shipment.trackingNo}` : "运单号待填写，可在打包完成后补录"}</p>}{slip.carrier && slip.carrier !== shipment.carrier && <p className="mt-1 text-xs text-muted-foreground">出库时承运方：{slip.carrier}</p>}</div>
      {slip.historicalFallback ? <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span>历史发货单未保存出库位置。下方按当前可查档案补显，请现场核对，不能作为当时缸位的依据。</span></p> : <p className="text-xs leading-5 text-muted-foreground">出库时间 {pickingRecordedTime(slip.createdAt)}{(slip.createdByName || slip.createdBy) && ` · 操作人 ${slip.createdByName || slip.createdBy}`}<br />下方为出库时记录的位置，按位置逐条核对鱼只。</p>}
      {shipment.status === "preparing" && <p className="font-medium text-amber-800">本次出库已取消，请勿按此单捞鱼。</p>}
    </header>
    <div className="space-y-5">{groups.map(group => <section key={group.key} className="shipment-picking-group min-w-0">
      <h3 className="mb-2 flex items-start justify-between gap-3 border-b pb-2 text-base font-semibold"><span className="flex min-w-0 items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="break-words">{group.location}</span></span><span className="shrink-0 text-sm font-normal">{group.items.length} 条</span></h3>
      {group.kind !== "tank" && <p className="mb-2 text-sm font-medium text-amber-800">{group.kind === "transfer" ? "移缸在途鱼，请向签发 / 转运人员核对实物。" : "缸位待核对，请确认实物所在位置。"}</p>}
      <ul className="divide-y">{group.items.map(item => <li key={item.stockItemId} className="shipment-picking-row flex items-start gap-3 py-3">
        <span aria-hidden="true" className="shipment-picking-checkbox hidden mt-2 size-4 shrink-0 rounded-sm border border-foreground/60" />
        {item.imageUrl && <ImageWithFallback loading="eager" src={item.imageUrl} alt={item.productName} className="shipment-picking-image size-14 shrink-0 rounded-md border object-cover" />}
        <div className="min-w-0 flex-1"><p className="break-words text-base font-semibold">{item.productName}</p><p className="mt-0.5 break-words text-muted-foreground">{[item.size, item.origin].filter(Boolean).join(" · ") || "规格未留存"}</p><p className="mt-1 break-all font-medium">{item.fishCode ? `鱼只编号 ${item.fishCode}` : `库存编号 ${item.stockItemId}`}</p>{item.fishCode && <p className="mt-0.5 break-all text-xs text-muted-foreground">库存编号 {item.stockItemId}</p>}</div>
        <span className="shrink-0 text-sm">1 条</span>
      </li>)}</ul>
    </section>)}</div>
    <footer className="border-t pt-3 text-xs leading-5 text-muted-foreground"><p className="break-all">出库单号 {slip.id}</p><p>核对鱼只 → 拍摄打包凭证 → 确认{pickup ? "自提" : "发货"}。{pickup ? "自提需至少 1 段打包前鱼只视频。" : "快递 / 物流需至少 2 张打包照片。"}</p></footer>
  </article>;
}

export function ShipmentPickingSlipDialog({ shipmentId, onClose }: { shipmentId: string | null; onClose: () => void }) {
  const { state, activeSiteId } = useStore();
  const [result, setResult] = useState<{ key: string; entry: ShipmentPickingEntry } | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const session = captureNewCustomerSession();
  const contextKey = JSON.stringify([shipmentId, activeSiteId, session?.key, state.user?.username, state.user?.role, state.user?.visibleSiteIds]);
  const currentContext = useRef(contextKey); currentContext.current = contextKey;
  const entry = result?.key === contextKey ? result.entry : null;

  useEffect(() => {
    setResult(null); setError("");
    if (!shipmentId) return;
    const controller = new AbortController();
    const capturedSession = captureNewCustomerSession();
    const valid = () => !controller.signal.aborted && currentContext.current === contextKey && isNewCustomerSessionCurrent(capturedSession);
    if (!capturedSession) { setError("登录已过期，请重新登录后查看出库单。"); return; }
    void (async () => {
      try {
        const response = await fetch(`/api/shipments/picking-slip?shipmentId=${encodeURIComponent(shipmentId)}`, { headers: authHeaders(), signal: controller.signal });
        const payload = await response.json().catch(() => ({}));
        if (!valid()) return;
        if (!response.ok || payload.ok !== true) throw new Error(response.status === 403 ? "当前账号无权查看这张出库单。" : payload.error || "出库单加载失败，请重试。");
        if (!isPickingEntryForShipment(payload, shipmentId)) throw new Error("出库单资料不完整，请刷新后重试。");
        setResult({ key: contextKey, entry: payload });
      } catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : "出库单加载失败，请重试。"); }
    })();
    return () => controller.abort();
  }, [shipmentId, contextKey, revision]);

  return <Dialog open={Boolean(shipmentId)} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-shipment-picking-print="true" className="shipment-picking-dialog min-w-0 sm:max-w-3xl" aria-describedby={undefined}>
      <DialogHeader><DialogTitle className="flex items-center gap-2"><ClipboardList className="size-5" aria-hidden="true" />出库单</DialogTitle></DialogHeader>
      {entry ? <ShipmentPickingSlipContent slip={entry.pickingSlip} shipment={entry.shipment} /> : error ? <div role="alert" className="py-5"><p className="text-sm text-destructive">{error}</p><Button className="mt-3 min-h-11" variant="outline" onClick={() => setRevision(value => value + 1)}><RefreshCw className="size-4" />重新加载</Button></div> : <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在加载出库单…</p>}
      {entry && <div className="shipment-picking-no-print sticky bottom-0 border-t bg-background pt-3"><Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => window.print()}><Printer className="size-4" aria-hidden="true" />打印出库单</Button></div>}
    </DialogContent>
  </Dialog>;
}
