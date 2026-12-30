import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { AlertTriangle, Check, Crosshair, Loader2, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import type { Store, User } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import {
  emptyReturnDraft, originalTankChoice, reviewShipmentReturns, shipmentCancellationPayload,
  shipmentCancelPreviewFromPayload, updateReturnDraft,
  type ShipmentCancelChoice, type ShipmentCancelItem, type ShipmentCancelPreview,
} from "../utils/shipmentCancellation";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

export type ShipmentCancelResult = Partial<Pick<Store, "orders" | "shipments" | "stock" | "batches" | "bioRecords" | "publicCatalogPolicy" | "inventoryProjection">> & {
  ok: true;
  operationLog?: Store["operationLogs"][number];
};

const PREVIEW_TIMEOUT_MS = 15_000;
const SESSION_CHANGED = "登录状态或权限已变化，请重新进入订单后操作。";
const fishLabel = (item: Pick<ShipmentCancelItem, "fishCode" | "stockItemId">) =>
  item.fishCode && item.fishCode !== item.stockItemId ? `编号 ${item.fishCode}` : `库存 ID ${item.stockItemId}`;

const ReturnRow = memo(function ReturnRow({ item, index, choice, tanks, canRestore, usedDuplicates, issue, saving, onChoose }: {
  item: ShipmentCancelItem;
  index: number;
  choice?: ShipmentCancelChoice;
  tanks: ShipmentCancelPreview["tanks"];
  canRestore: boolean;
  usedDuplicates?: Set<string>;
  issue?: string;
  saving: boolean;
  onChoose: (id: string, choice: ShipmentCancelChoice) => void;
}) {
  const id = `shipment-cancel-${index}`;
  const original = choice?.mode === "restore" && canRestore && choice.subTankId === item.subTankId;
  const other = choice?.mode === "restore" && !original;
  const merge = choice?.mode === "merge";
  const candidate = merge ? item.candidates.find(row => row.stockItemId === choice.duplicateStockItemId) : null;
  const choose = (next: ShipmentCancelChoice) => onChoose(item.stockItemId, next);
  const action = (label: string, selected: boolean, enabled: boolean, next: ShipmentCancelChoice) =>
    <button type="button" disabled={saving || !enabled} aria-pressed={selected}
      className="flex min-h-11 items-center justify-center gap-1 rounded-md border px-1 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
      onClick={() => { if (!selected) choose(next); }}>
      {selected && <Check className="size-4 shrink-0" aria-hidden="true" />}{label}
    </button>;
  return <fieldset id={id} aria-labelledby={`${id}-label`} tabIndex={-1}
    className={`min-w-0 px-4 py-3 outline-none sm:px-6 ${issue ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}>
    <div className="grid min-w-0 items-center gap-2 md:grid-cols-[minmax(0,1fr)_minmax(20rem,0.9fr)] md:gap-5">
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <p id={`${id}-label`} className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="tabular-nums text-muted-foreground">第 {index + 1} 条</span>
          <strong>{item.productName}</strong><span className="text-xs text-muted-foreground">{item.batchNo || "批次未记录"}</span>
        </p>
        <p className="text-sm">原缸位　{item.tankName || "未记录"}</p>
        <p className="select-text text-xs leading-5 text-muted-foreground">{fishLabel(item)}</p>
      </div>
      {item.restoreTransfer ? <p className="text-sm leading-6">恢复移缸在途，到达目的缸后再签收入缸。</p> :
        <div className="min-w-0 space-y-2">
          <div className={`grid gap-1.5 ${item.candidates.length ? "grid-cols-3" : "grid-cols-2"}`}>
            {action("回原缸", original, canRestore, originalTankChoice(item))}
            {action("回其他缸", other, true, { mode: "restore", subTankId: "", duplicateStockItemId: "" })}
            {item.candidates.length > 0 && action("合并补录", merge, true, { mode: "merge", subTankId: "", duplicateStockItemId: "" })}
          </div>
          {other && <label className="grid gap-1.5 text-sm" htmlFor={`${id}-tank`}>实物回缸位置
            <select id={`${id}-tank`} value={choice.subTankId} disabled={saving} required aria-invalid={!!issue}
              className="fishroom-control min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm"
              onChange={event => choose({ ...choice, subTankId: event.target.value })}>
              <option value="">请选择缸位</option>
              {tanks.map(tank => tank.id !== item.subTankId && <option key={tank.id} value={tank.id}>{tank.name}</option>)}
            </select>
          </label>}
          {merge && <>
            <label className="grid gap-1.5 text-sm" htmlFor={`${id}-duplicate`}>选择已核实为同一条鱼的补录记录
              <select id={`${id}-duplicate`} value={choice.duplicateStockItemId} disabled={saving} required aria-invalid={!!issue}
                className="fishroom-control min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm"
                onChange={event => {
                  const selected = item.candidates.find(row => row.stockItemId === event.target.value);
                  choose({ mode: "merge", duplicateStockItemId: selected?.stockItemId || "", subTankId: selected?.subTankId || "" });
                }}>
                <option value="">请选择对应的补录记录</option>
                {item.candidates.map(row => <option key={row.stockItemId} value={row.stockItemId}
                  disabled={row.stockItemId !== choice.duplicateStockItemId && usedDuplicates?.has(row.stockItemId)}>
                  {row.tankName} · {fishLabel(row)}
                </option>)}
              </select>
            </label>
            {candidate && <div className="text-sm [overflow-wrap:anywhere]">
              <p>回到 {candidate.tankName}</p>
              <p>{fishLabel(candidate)} · {candidate.notes || "无备注，请核对实物和编号"}</p>
            </div>}
            <p className="text-xs leading-5 text-muted-foreground">合并后只计一条，保留原鱼、订单关联和两条记录的维护历史。</p>
          </>}
          {issue && <p role="alert" className="text-sm font-medium text-amber-900 dark:text-amber-200">{issue}</p>}
        </div>}
    </div>
  </fieldset>;
});

type Props = {
  shipmentId: string;
  viewer: User;
  canUpdate: boolean;
  onClose: () => void;
  onApplied: (result: ShipmentCancelResult, session: NewCustomerSession) => void;
};

export function ShipmentCancelDialog({ shipmentId, viewer, canUpdate, onClose, onApplied }: Props) {
  const [preview, setPreview] = useState<ShipmentCancelPreview | null>(null);
  const [{ choices, filledIds, confirmation }, dispatch] = useReducer(updateReturnDraft, emptyReturnDraft);
  const confirmed = confirmation === "confirmed";
  const [located, setLocated] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const mountedRef = useRef(false);
  const sequenceRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const previewSessionRef = useRef<NewCustomerSession | null>(null);
  const propsRef = useRef({ viewer, canUpdate, onApplied, onClose });
  propsRef.current = { viewer, canUpdate, onApplied, onClose };
  const errorRef = useRef<HTMLDivElement | null>(null);

  const reload = useCallback(async (message = "") => {
    const sequence = ++sequenceRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    previewSessionRef.current = null;
    setPreview(null); dispatch({ type: "reset" }); setLocated(null); setLoading(true); setError(message);
    const session = captureNewCustomerSession();
    const active = () => mountedRef.current && sequence === sequenceRef.current && !controller.signal.aborted;
    const authorized = () => propsRef.current.canUpdate && isNewCustomerSessionCurrent(session, propsRef.current.viewer);
    if (!authorized()) {
      setLoading(false); setError(SESSION_CHANGED); return;
    }
    // The timeout covers both the response headers and a stalled body. Only
    // the read-only preview may be retried. Ignore any late completion.
    const timer = window.setTimeout(() => {
      if (!active()) return;
      controller.abort();
      setError(authorized() ? "加载回缸核对信息超时，请检查网络后重新加载。" : SESSION_CHANGED);
      setLoading(false);
    }, PREVIEW_TIMEOUT_MS);
    controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    try {
      const response = await fetch(`/api/shipments/cancel-preview?shipmentId=${encodeURIComponent(shipmentId)}`, {
        headers: authJsonHeaders(), signal: controller.signal, cache: "no-store",
      });
      const result = await response.json().catch(() => ({}));
      if (!active()) return;
      if (!authorized()) { setError(SESSION_CHANGED); return; }
      if (!response.ok || result.ok !== true) throw new Error(result.error || "回缸核对信息加载失败，请重试。");
      const data = shipmentCancelPreviewFromPayload(result, shipmentId);
      if (!data) throw new Error("服务器返回的鱼只核对信息不完整，请重新加载。");
      previewSessionRef.current = session;
      setPreview(data);
    } catch (cause) {
      if (active()) setError(!authorized() ? SESSION_CHANGED : cause instanceof TypeError ? "网络连接失败，请重新加载核对信息。" : cause instanceof Error ? cause.message : "加载失败，请重试。");
    } finally {
      window.clearTimeout(timer);
      if (active()) setLoading(false);
    }
  }, [shipmentId]);

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    return () => { mountedRef.current = false; sequenceRef.current += 1; controllerRef.current?.abort(); };
  }, [reload, canUpdate]);

  const choose = useCallback((stockItemId: string, choice: ShipmentCancelChoice) => {
    dispatch({ type: "choose", stockItemId, choice });
    setError("");
  }, []);
  const review = useMemo(() => preview && reviewShipmentReturns(preview, choices), [preview, choices]);
  const first = review?.issues[0];
  const locate = () => {
    if (!first) return;
    setLocated(first.index);
    const row = document.getElementById(`shipment-cancel-${first.index}`);
    const target = row?.querySelector<HTMLElement>(first.field === "mode" ? "button:enabled" : "select");
    target?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  };
  const submit = async () => {
    if (busyRef.current || loading || !preview || !propsRef.current.canUpdate) return;
    if (first || !confirmed) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, propsRef.current.viewer)) { setError("登录状态已变化，请重新登录后操作。"); return; }
    if (session?.key !== previewSessionRef.current?.key) { await reload("登录状态已变化，已重新加载，请重新核对后再提交。"); return; }
    busyRef.current = true; setSaving(true); setError("");
    const current = () => mountedRef.current && isNewCustomerSessionCurrent(session, propsRef.current.viewer);
    try {
      const response = await fetch("/api/shipments/cancel", {
        method: "POST", headers: authJsonHeaders(), cache: "no-store",
        body: JSON.stringify(shipmentCancellationPayload(preview, choices, confirmed)),
      });
      const result = await response.json().catch(() => ({}));
      if (!current()) return;
      if (!response.ok || result.ok !== true) {
        const message = result.error || "取消出库未成功，请刷新核对后重试。";
        if (response.status === 409) { await reload(`${message} 已重新加载，请逐条重新核对。`); return; }
        throw new Error(message);
      }
      if (!Array.isArray(result.stock) || !Array.isArray(result.shipments) || !Array.isArray(result.orders)
        || result.shipments.some((shipment: { id?: string }) => shipment.id === shipmentId)) {
        throw new Error("服务器未返回完整的库存处理结果，请刷新核对，勿重复提交。");
      }
      propsRef.current.onApplied(result, session!);
      propsRef.current.onClose();
    } catch (cause) {
      if (current()) { setError(cause instanceof TypeError ? "网络连接失败，请刷新核对处理结果后再操作。" : cause instanceof Error ? cause.message : "操作失败，请重试。"); requestAnimationFrame(() => errorRef.current?.focus()); }
    } finally { busyRef.current = false; if (mountedRef.current) setSaving(false); }
  };

  const hasCandidates = preview?.hasStocktakeHints || preview?.items.some(item => item.candidates.length > 0);
  const errorNotice = error && <div ref={errorRef} tabIndex={-1} role="alert"
    className="rounded-md border border-destructive/40 px-3 py-2 text-sm leading-5 text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring">{error}</div>;

  return <Dialog open onOpenChange={open => { if (!open && !busyRef.current) onClose(); }}>
    <DialogContent aria-busy={loading || saving}
      onEscapeKeyDown={event => { if (busyRef.current) event.preventDefault(); }}
      onPointerDownOutside={event => { if (busyRef.current || Object.keys(choices).length > 0) event.preventDefault(); }}
      className="shipment-return-dialog flex max-h-[90dvh] min-h-0 flex-col gap-0 overflow-y-auto p-0 sm:w-[calc(100%-2rem)] sm:max-w-4xl sm:p-0">
      <DialogHeader className="shrink-0 gap-1 border-b px-4 py-3 pr-12 sm:px-6 sm:py-4 sm:pr-14">
        <DialogTitle>取消出库 · 回缸核对</DialogTitle>
        <DialogDescription className="break-words text-sm">
          {preview && <span className="mr-2 font-medium text-foreground">{preview.orderNo} · 共 {preview.items.length} 条</span>}
          撤销本批次后，商品仍在原订单中。
        </DialogDescription>
      </DialogHeader>
      {loading || !preview || !review ? <div className="space-y-3 p-5">
        {errorNotice}
        {loading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />正在核对鱼只、缸位和可关联的库存记录…
        </p> : <p className="text-sm text-muted-foreground">本次加载不会更改库存。</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>返回</Button>
          {!loading && <Button type="button" className="min-h-11" onClick={() => void reload()}><RefreshCw aria-hidden="true" />重新加载</Button>}
        </div>
      </div> : <>
        {preview.items.length > 1 && (review.fillable.length > 0 || filledIds.length > 0) &&
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2 text-sm sm:px-6">
            {filledIds.length ? <>
              <span>批量填入 {filledIds.length} 条，尚未提交</span>
              <Button type="button" variant="outline" disabled={saving} className="min-h-11" onClick={() => {
                dispatch({ type: "undo" }); setLocated(null); setError("");
              }}><Undo2 aria-hidden="true" />撤销填入</Button>
            </> : <>
              <span className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground sm:text-sm">换缸或合并补录的鱼，请先单独选择。</span>
              <Button type="button" variant="outline" disabled={saving} className="min-h-11 text-primary" onClick={() => {
                dispatch({ type: "fill", preview }); setLocated(null); setError("");
              }}>未选项填回原缸</Button>
            </>}
          </div>}
        <div role="region" aria-label="逐条核对鱼只" className="min-h-32 shrink divide-y overflow-y-auto overscroll-contain">
          {hasCandidates && <div className="flex items-start gap-2 bg-amber-50 px-4 py-2.5 text-sm leading-5 text-amber-950 sm:px-6 dark:bg-amber-950/40 dark:text-amber-100">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div>{preview.warnings?.length ? preview.warnings.map((warning, index) => <p key={index}>{warning}</p>) :
              <p>确认同一条鱼已被盘库补录时，请选“合并补录”，避免重复计数。</p>}</div>
          </div>}
          {preview.items.map((item, index) => <ReturnRow key={item.stockItemId} item={item} index={index}
            choice={choices[item.stockItemId]} tanks={preview.tanks} canRestore={review.tanks.has(item.subTankId)}
            usedDuplicates={choices[item.stockItemId]?.mode === "merge" ? review.usedDuplicates : undefined}
            issue={located === index && first?.index === index ? first.message : undefined} saving={saving} onChoose={choose} />)}
        </div>
        <footer className="shrink-0 space-y-2 border-t bg-card px-4 pt-3 sm:px-6 sm:pb-4">
          {errorNotice}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm tabular-nums" role="status">
            <strong className={first ? "" : "text-primary"}>已填 {preview.items.length - review.issues.length} / {preview.items.length} 条</strong>
            <span className="text-xs text-muted-foreground sm:text-sm">
              回原缸 {review.original} · 其他缸 {review.moved} · 合并 {review.usedDuplicates.size}{review.transfers > 0 && ` · 恢复在途 ${review.transfers}`}
            </span>
          </div>
          <div className="grid items-center gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:gap-4">
            {first ? <div className="flex min-h-11 items-center justify-between gap-2">
              <span className="text-sm">还有 {review.issues.length} 条待填<span className="hidden min-[380px]:inline">，填完后勾选确认</span></span>
              <Button type="button" variant="outline" className="min-h-11 px-2 text-primary" onClick={locate}>
                <Crosshair aria-hidden="true" />定位第 {first.index + 1} 条
              </Button>
            </div> : <label htmlFor="shipment-cancel-confirmed"
              className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm leading-5 ${confirmed ? "border-primary/30 bg-primary/5" : "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-100"}`}>
              <Checkbox id="shipment-cancel-confirmed" checked={confirmed} disabled={saving} className="size-5 border-current"
                onCheckedChange={checked => { dispatch({ type: "confirm", checked: checked === true }); setError(""); }} />
              <span>
                {confirmation === "changed" && <strong className="block" role="status">去向已修改，请重新勾选确认</strong>}
                {review.transfers === preview.items.length ? "我已核对这些鱼应恢复移缸在途，后续仍需签收入缸。" :
                  "我已逐条核对实物去向和盘库补录，确认不会重复计数。"}
              </span>
            </label>}
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={() => { if (!busyRef.current) onClose(); }}>返回</Button>
              <Button type="button" className="min-h-11 flex-1 md:flex-none" disabled={saving || !canUpdate || !!first || !confirmed} onClick={() => void submit()}>
                {saving ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}
                {saving ? "正在处理…" : "确认取消出库"}
              </Button>
            </div>
          </div>
        </footer>
      </>}
    </DialogContent>
  </Dialog>;
}
