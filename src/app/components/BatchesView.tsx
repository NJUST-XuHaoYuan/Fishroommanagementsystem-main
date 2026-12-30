import { businessDate } from "../../../server/business-calendar.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, PurchaseBatch, uid } from "../store";
import { DataTable } from "./common";
import { Button } from "./ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "./ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { toast } from "sonner";
import { readAndCompressImage } from "../utils/imageUtils";
import { usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { authJsonHeaders } from "../utils/authSession";
import { BatchFishPackingDialog } from "./BatchFishPackingDialog";
import { BatchPublicArrivalDialog } from "./BatchPublicArrivalDialog";
import { batchPublicArrivalSavePayload, type ArrivalTarget } from "../utils/batchPublicArrival";
import { BatchPublicArrivalDateField } from "./BatchPublicArrivalDateField";
import { batchPublicArrivalDate } from "../../../server/batch-public-arrival.mjs";
import { BatchCreateDialog } from "./BatchCreateDialog";
import { BatchReceivingDialog } from "./BatchReceivingDialog";
import { BatchDetailsView } from "./BatchDetailsView";
import { BatchInfoSection } from "./BatchInfoSection";
import { PurchaseBatchEditor, type PurchaseBatchEditorSave } from "./PurchaseBatchEditor";
import { batchPurchaseTotal, purchaseBasicError } from "../utils/purchaseBatchDisplay";
import { applyBatchApiResult } from "../utils/purchaseBatchApi";
import { hasBatchReceived } from "../utils/purchaseBatchEditAccess";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { BatchValuationListSummary, BatchValuationScopeWarning, BatchValuationValue } from "./BatchStockValuationSection";
import type { BatchStockValuation } from "../utils/batchStockValuation";
import { sortBatchesNewestFirst } from "../utils/batchSorting";
import { MoreHorizontal, Pencil } from "lucide-react";
import "./purchase-batches.css";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";

type BatchDetailRequest = { batchId: string; siteId: string };
type BatchesViewProps = {
  detailRequest?: BatchDetailRequest | null;
  onDetailRequestChange?: (request: BatchDetailRequest | null) => void;
};

type BatchRevenueMetric = {
  batchId: string;
  earliestStockInDate?: string;
  salesNet: number;
  pendingReceived: number;
  verifiedReceived: number;
  platformReceived: number;
  gross: number;
  discount: number;
  refundAdjustment: number;
  itemCount: number;
  orderCount: number;
  platformOrderCount: number;
  valuation?: BatchStockValuation;
};

type BatchRevenueResponse = {
  ok: boolean;
  metrics?: BatchRevenueMetric[];
  diagnostics?: {
    unassignedItemCount?: number;
    unassignedSalesNet?: number;
  };
  error?: string;
};

const EMPTY_SALES_STATS: BatchRevenueMetric = {
  batchId: "",
  salesNet: 0,
  pendingReceived: 0,
  verifiedReceived: 0,
  platformReceived: 0,
  gross: 0,
  discount: 0,
  refundAdjustment: 0,
  itemCount: 0,
  orderCount: 0,
  platformOrderCount: 0,
};

function money(value: number) {
  const amount = Number.isFinite(value) ? value : 0;
  return `${amount < 0 ? "-" : ""}¥${Math.abs(amount).toFixed(2)}`;
}

export function BatchesView({ detailRequest, onDetailRequestChange }: BatchesViewProps = {}) {
  const { state, activeSiteId, setState, saveStateTransform } = useStore();
  const [localDetailRequest, setLocalDetailRequest] = useState<BatchDetailRequest | null>(null);
  const requestedDetail = detailRequest === undefined ? localDetailRequest : detailRequest;
  const openFishDetails = (request: BatchDetailRequest | null) => {
    setLocalDetailRequest(request);
    onDetailRequestChange?.(request);
  };
  const [editing, setEditing] = useState<PurchaseBatch | null>(null);
  const [open, setOpen] = useState(false);
  const [purchaseEditing, setPurchaseEditing] = useState<PurchaseBatch | null>(null);
  const [publicDateEditing, setPublicDateEditing] = useState<PurchaseBatch | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const saveBusy = useRef(false);
  const newBatchId = useRef("");
  const legacyAttempt = useRef<{ key: string; id: string } | null>(null);
  const legacyBaseline = useRef("");
  const legacySession = useRef(0);
  const baselineLossCount = useRef(0);
  const [del, setDel] = useState<PurchaseBatch | null>(null);
  const [revenueMetrics, setRevenueMetrics] = useState<BatchRevenueMetric[] | null>(null);
  const [loadedRevenueScopeKey, setLoadedRevenueScopeKey] = useState("");
  const [revenueLoading, setRevenueLoading] = useState(true);
  const [revenueError, setRevenueError] = useState("");
  const [revenueRetry, setRevenueRetry] = useState(0);
  const [revenueDiagnostics, setRevenueDiagnostics] = useState<BatchRevenueResponse["diagnostics"]>();
  const permission = usePermission("batches");
  const receivingPermission = usePermission("stockIn");
  const [receivingBatchId, setReceivingBatchId] = useState("");
  const [packingBatchId, setPackingBatchId] = useState("");
  const canReceive = receivingPermission.canCreate;
  const lossPermission = usePermission("lossRecords");
  const [receivingDisposition, setReceivingDisposition] = useState<"live" | "arrival_dead">("live");
  const openReceiving = (id: string, disposition: "live" | "arrival_dead" = "live") => { setReceivingDisposition(disposition); setReceivingBatchId(id); };
  const received = (batch: PurchaseBatch) => hasBatchReceived(batch, state);
  const canEditBatch = (batch: PurchaseBatch) => permission.isAdmin || !received(batch);
  const legacyReadOnly = Boolean(editing && !canEditBatch(editing));

  const contextKey = `${activeSiteId}|${state.user?.username || ""}|${state.user?.role || ""}|${captureNewCustomerSession()?.key || ""}|${permission.canUpdate}|${permission.canCreate}`;
  const contextRef = useRef(contextKey);
  contextRef.current = contextKey;
  useEffect(() => { setOpen(false); setEditing(null); setPurchaseEditing(null); setPublicDateEditing(null); setDel(null); setSaveError(""); setReceivingBatchId(""); setPackingBatchId(""); }, [contextKey]);
  const beginEdit = (batch: PurchaseBatch, procurement = false) => {
    legacySession.current += 1;
    newBatchId.current = batch.id || uid();
    baselineLossCount.current = batch.lossCount;
    if (procurement || batch.procurement || !batch.id) { setPurchaseEditing(batch); return; }
    const copy = { ...batch, lossProof: [...(batch.lossProof || [])] };
    legacyBaseline.current = JSON.stringify(copy);
    setEditing(copy); setSaveError(""); setOpen(true);
  };
  const closeLegacy = () => {
    if (saveBusy.current) return;
    if (editing && JSON.stringify(editing) !== legacyBaseline.current && !window.confirm("当前修改尚未保存，确定关闭吗？")) return;
    legacySession.current += 1;
    setOpen(false);
  };

  const today = businessDate();
  const sortedBatches = useMemo(() => sortBatchesNewestFirst(state.batches), [state.batches]);

  const generateBatchNo = () => {
    const year = today.slice(0, 4);
    const existingNos = state.batches
      .map(b => b.batchNo)
      .filter(no => no.startsWith(`PO-${year}-`))
      .map(no => parseInt(no.split('-')[2]) || 0);
    const maxNo = existingNos.length > 0 ? Math.max(...existingNos) : 0;
    return `PO-${year}-${String(maxNo + 1).padStart(3, '0')}`;
  };

  const empty = (): PurchaseBatch => ({
    id: "",
    createdAt: new Date().toISOString(),
    batchNo: generateBatchNo(),
    supplier: "",
    arrivalDate: today,
    bioFee: 0,
    shippingFee: 0,
    stockedCount: 0,
    lossCount: 0,
    lossProof: [],
    commissionMultiplier: 100,
    notes: "",
  });

  const lossProofs = (batch: PurchaseBatch | null) =>
    Array.isArray(batch?.lossProof) ? batch.lossProof : [];
  const batchMetricKey = useMemo(
    () => state.batches.map((batch) => batch.id).sort().join("\0"),
    [state.batches]
  );
  const revenueScopeKey = `${activeSiteId}\0${batchMetricKey}`;

  useEffect(() => {
    setRevenueMetrics(null);
    setLoadedRevenueScopeKey("");
    setRevenueDiagnostics(undefined);
    setRevenueError("");
  }, [activeSiteId, batchMetricKey]);

  useEffect(() => {
    const controller = new AbortController();
    setRevenueLoading(true);
    setRevenueError("");
    fetch(`/api/batches/revenue-metrics?siteId=${encodeURIComponent(activeSiteId)}`, {
      headers: authJsonHeaders(),
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json().catch(() => ({})) as BatchRevenueResponse;
        if (!response.ok || !result.ok) {
          throw new Error(result.error || `HTTP ${response.status}`);
        }
        return result;
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        setRevenueMetrics(Array.isArray(result.metrics) ? result.metrics : []);
        setLoadedRevenueScopeKey(revenueScopeKey);
        setRevenueDiagnostics(result.diagnostics);
      })
      .catch((error) => {
        if (error?.name === "AbortError") return;
        console.error("Failed to load batch revenue metrics:", error);
        setRevenueError(error instanceof Error ? error.message : "采购批次统计加载失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setRevenueLoading(false);
      });
    return () => controller.abort();
  }, [activeSiteId, batchMetricKey, revenueRetry, revenueScopeKey]);

  useEffect(() => {
    const refresh = () => setRevenueRetry((value) => value + 1);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 60_000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const batchSalesStats = useMemo(
    () => new Map((revenueMetrics ?? []).map((metric) => [metric.batchId, metric])),
    [revenueMetrics]
  );
  const revenueAvailable = revenueMetrics !== null && loadedRevenueScopeKey === revenueScopeKey;
  const salesStats = (batchId: string) =>
    revenueAvailable ? batchSalesStats.get(batchId) ?? EMPTY_SALES_STATS : EMPTY_SALES_STATS;
  const earliestStockInDate = (batchId: string) => salesStats(batchId).earliestStockInDate;
  const maxArrivalDate = editing?.id ? earliestStockInDate(editing.id) : undefined;
  const arrivalDateMax = maxArrivalDate && maxArrivalDate < today ? maxArrivalDate : today;
  const arrivalDateConstraintUnavailable = Boolean(editing?.id) &&
    (!revenueAvailable || revenueLoading || Boolean(revenueError));
  const metricText = (batchId: string, key: "salesNet" | "pendingReceived" | "verifiedReceived") => {
    if (!revenueAvailable) return "—";
    return money(salesStats(batchId)[key]);
  };

  const submitBatch = async (change: { batch: PurchaseBatch; procurement?: PurchaseBatchEditorSave["procurement"]; mode: "legacy" | "draft" | "confirm"; clientMutationId: string }) => {
    if (!permission.requirePermission(change.batch.id ? "update" : "create")) throw new Error("当前账号没有保存此批次的权限。");
    const currentBatch = state.batches.find(item => item.id === change.batch.id) || change.batch;
    if (!canEditBatch(currentBatch)) throw new Error("本批次已有鱼只接收记录，仅管理员可以修改。");
    const session = captureNewCustomerSession();
    const requestContext = contextRef.current;
    if (!isNewCustomerSessionCurrent(session, state.user)) throw new Error("登录状态已变化，请重新登录。");
    const { batch } = change;
    const response = await fetch("/api/batches/save", { method: "POST", headers: authJsonHeaders(), body: JSON.stringify({
      siteId: activeSiteId, batchId: batch.id || newBatchId.current, expectedRevision: batch.costingRevision ?? 0,
      clientMutationId: change.clientMutationId, mode: change.mode, expectedReceivingRevision: Number(batch.receiving?.revision || 0),
      ...(batch.lossCount !== baselineLossCount.current ? { expectedLossCount: baselineLossCount.current } : {}),
      batch: { batchNo: batch.batchNo, supplier: batch.supplier, arrivalDate: batch.arrivalDate, publicArrivalDate: batch.publicArrivalDate ?? "", notes: batch.notes,
        ...(batch.lossCount !== baselineLossCount.current ? { lossCount: batch.lossCount } : {}), lossProof: batch.lossProof, ...(change.mode === "legacy" ? { bioFee: batch.bioFee, shippingFee: batch.shippingFee } : {}) },
      ...(change.procurement ? { procurement: change.procurement } : {}),
    }) });
    const result = await response.json().catch(() => ({}));
    if (!isNewCustomerSessionCurrent(session, state.user) || contextRef.current !== requestContext) throw new Error("登录或场地已变化，请重新打开批次核对保存结果。");
    if (!response.ok || !result.ok) throw Object.assign(new Error(result.error || "保存失败，填写内容已保留，请重试。"), { status: response.status, code: result.code });
    applyBatchApiResult(setState, result, { session: session!, shouldApply: () => contextRef.current === requestContext });
    setRevenueRetry(value => value + 1);
  };

  const canSetArrival = permission.isAdmin && permission.canUpdate;
  const arrivalDisplay = (batch: PurchaseBatch) => {
    const count = Object.values(batch.publicArrivalOverrides ?? {}).reduce((n, rows) => n + Object.keys(rows).length, 0);
    const label = <>{count ? "小程序默认" : "小程序"} {batchPublicArrivalDate(batch) || "—"}</>;
    return <div className="text-xs">
      {canSetArrival ? <button type="button" aria-label={`设置小程序展示日期 ${batch.batchNo}`}
        className="inline-flex items-center gap-1 rounded text-primary hover:underline focus-visible:outline-2"
        onDoubleClick={e => e.stopPropagation()} onClick={() => setPublicDateEditing(batch)}>
        {label}<Pencil className="size-3" aria-hidden="true" />
      </button> : <span className="text-muted-foreground">{label}</span>}
      {count > 0 && <div className="text-muted-foreground">另有 {count} 项单独设置</div>}
    </div>;
  };

  const savePublicArrival = async (date: string, clientMutationId: string, target?: ArrivalTarget) => {
    const batch = publicDateEditing;
    if (!batch || !canSetArrival || !permission.requirePermission("update")) throw new Error("当前账号没有保存此批次的权限。");
    if (!canEditBatch(state.batches.find(item => item.id === batch.id) || batch)) throw new Error("本批次已有鱼只接收记录，仅管理员可以修改。");
    const session = captureNewCustomerSession(), requestContext = contextRef.current;
    if (!isNewCustomerSessionCurrent(session, state.user)) throw new Error("登录状态已变化，请重新登录。");
    const response = await fetch("/api/batches/save", { method: "POST", headers: authJsonHeaders(),
      body: JSON.stringify(batchPublicArrivalSavePayload(batch, activeSiteId, date, clientMutationId, target)) });
    const result = await response.json().catch(() => ({}));
    if (!isNewCustomerSessionCurrent(session, state.user) || contextRef.current !== requestContext) throw new Error("登录或场地已变化，请重新打开批次核对保存结果。");
    if (!response.ok || !result.ok) throw Object.assign(new Error(result.error || "展示日期保存失败，请重试。"), { status: response.status, code: result.code });
    applyBatchApiResult(setState, result, { session: session!, shouldApply: () => contextRef.current === requestContext });
    setPublicDateEditing(null); toast.success("小程序展示到货日期已保存");
  };

  const save = async () => {
    if (!editing || legacyReadOnly || saveBusy.current) return;
    const problem = purchaseBasicError(editing, today, maxArrivalDate);
    if (problem) { setSaveError(problem); return; }
    const key = JSON.stringify(editing);
    if (legacyAttempt.current?.key !== key) legacyAttempt.current = { key, id: `batch-${uid()}-${uid()}` };
    saveBusy.current = true; setSaving(true); setSaveError("");
    try {
      await submitBatch({ batch: editing, mode: "legacy", clientMutationId: legacyAttempt.current.id });
      setOpen(false); toast.success("批次资料已保存");
    } catch (cause) { setSaveError(cause instanceof Error ? cause.message : "保存失败，请重试。"); }
    finally { saveBusy.current = false; setSaving(false); }
  };

  const detailVisible = requestedDetail?.siteId === activeSiteId;
  const selectedBatch = detailVisible ? state.batches.find(batch => batch.id === requestedDetail?.batchId) : undefined;

  return (
    <div className="purchase-batches fr-stack">
      {detailVisible && requestedDetail ? <BatchDetailsView key={`${requestedDetail.siteId}:${requestedDetail.batchId}`}
        batchId={requestedDetail.batchId} siteId={requestedDetail.siteId} onBack={() => openFishDetails(null)}
        batchIdentity={selectedBatch}
        batchInfo={selectedBatch && <><BatchInfoSection batch={selectedBatch}
          revenue={revenueAvailable ? salesStats(selectedBatch.id) : null}
          loading={revenueLoading} error={revenueError} onRetry={() => setRevenueRetry(value => value + 1)}
          onEdit={permission.canUpdate ? () => beginEdit(selectedBatch) : undefined}
          onPublicArrival={canSetArrival ? () => setPublicDateEditing(selectedBatch) : undefined}
          onProcurement={permission.canUpdate ? () => beginEdit(selectedBatch, true) : undefined} />
          {(canReceive || selectedBatch.intakeMode === "direct") && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
              {canReceive && <Button onClick={() => openReceiving(selectedBatch.id)}>活鱼入库</Button>}
              {lossPermission.canCreate && <Button variant="outline" onClick={() => openReceiving(selectedBatch.id, "arrival_dead")}>到货报损</Button>}
              {selectedBatch.intakeMode === "direct" && <Button variant="outline" onClick={() => setPackingBatchId(selectedBatch.id)}>鱼只分箱</Button>}
              <span className="text-sm text-muted-foreground sm:ml-2">先登记到货，再按鱼只分箱，最后核算成本。</span>
            </div>
          )}</>}
      /> : <>
      <div className="fr-page-head">
        <h2>采购批次管理</h2>
        <p className="text-sm text-muted-foreground">
          销售净额不含运费和包装费。账单匹配后，平台收入计入已核销回款（不扣平台费用）。
        </p>
      </div>
      {revenueError && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 sm:flex-row sm:items-center sm:justify-between">
          <span>
            {revenueAvailable ? "批次统计刷新失败，当前显示上次成功数据" : "批次统计加载失败，当前金额暂不展示"}：{revenueError}
          </span>
          <Button size="sm" variant="outline" onClick={() => setRevenueRetry((value) => value + 1)}>
            重新加载
          </Button>
        </div>
      )}
      {!revenueError && Number(revenueDiagnostics?.unassignedItemCount ?? 0) > 0 && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          {revenueDiagnostics?.unassignedItemCount} 条历史订单商品未关联采购批次，对应销售净额 <strong className="tabular-nums">{money(Number(revenueDiagnostics?.unassignedSalesNet ?? 0))}</strong> 未计入下表。
        </div>
      )}
      <DataTable
        data={sortedBatches}
        searchKeys={["batchNo", "supplier", "arrivalDate"]}
        searchPlaceholder="搜索批次号、供应商或实际到货日期"
        onAdd={permission.canCreate ? () => beginEdit(empty(), true) : undefined}
        addLabel="新增批次"
        tableMinWidth="1120px"
        columns={[
          { key: "batchNo", title: "批次号", width: "8rem", render: (r) => <span className="whitespace-nowrap font-semibold tabular-nums">{r.batchNo}</span> },
          {
            key: "supplier",
            title: <span className="whitespace-nowrap">供应商 / 备注</span>,
            width: "11rem",
            render: (r) => (
              <div className="min-w-24 max-w-40">
                <div className="break-words [overflow-wrap:anywhere]">{r.supplier || "未填写供应商"}</div>
                {r.notes && <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{r.notes}</div>}
              </div>
            ),
          },
          { key: "arrivalDate", title: "到货日期", width: "10rem", render: (r) => <div className="space-y-1 whitespace-nowrap tabular-nums"><div>实际 {r.arrivalDate}</div>{arrivalDisplay(r)}</div> },
          {
            key: "totalCost",
            align: "right",
            title: "采购成本",
            width: "7rem",
            render: (r) => (
              <span
                className="whitespace-nowrap tabular-nums"
                title={r.procurement?.status === "confirmed" ? "已确认的采购金额及五项费用合计" : r.procurement ? "草稿确认前保留原成本" : `生物 ${money(r.bioFee)} · 运输 ${money(r.shippingFee)}`}
              >
                {batchPurchaseTotal(r) === null ? "待确认" : money(batchPurchaseTotal(r)!)}
              </span>
            ),
          },
          {
            key: "salesNet",
            align: "right",
            title: <span className="whitespace-nowrap" title="商品售价减订单折扣和报损退款调整，不含运费与包装费">销售净额</span>,
            width: "7rem",
            render: (r) => <span className="whitespace-nowrap font-medium tabular-nums">{metricText(r.id, "salesNet")}</span>,
          },
          {
            key: "pendingReceived",
            align: "right",
            title: <span className="whitespace-nowrap" title="订单中已登记但尚未核销的商品净回款；负数表示待核销退款">待核销回款</span>,
            width: "7rem",
            render: (r) => (
              <span className={`whitespace-nowrap font-medium tabular-nums ${salesStats(r.id).pendingReceived < 0 ? "text-red-700" : "text-amber-700"}`}>
                {metricText(r.id, "pendingReceived")}
              </span>
            ),
          },
          {
            key: "verifiedReceived",
            align: "right",
            title: <span className="whitespace-nowrap" title="已核销收款减已核销退款；抖店匹配账单后采用平台收入">已核销回款</span>,
            width: "7rem",
            render: (r) => <span className="whitespace-nowrap font-medium text-emerald-700 tabular-nums">{metricText(r.id, "verifiedReceived")}</span>,
          },
          {
            key: "estimatedSaleValue",
            title: <span className="whitespace-nowrap" title="未销售与已损耗鱼只的预计售价，不是实际销售额；按品种明细请打开批次详情">预计售价</span>,
            width: "10rem",
            render: (r) => <BatchValuationListSummary valuation={salesStats(r.id).valuation} />,
          },
          {
            key: "inventoryCounts",
            title: <span className="whitespace-nowrap">入库 / 报损</span>,
            width: "7rem",
            render: (r) => <span className="whitespace-nowrap">{r.stockedCount} / {r.lossCount} 条</span>,
          },
        ]}
        mobileRender={(row) => {
          const stats = salesStats(row.id);
          const pendingIsRefund = stats.pendingReceived < 0;
          return (
            <div className="grid gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold text-foreground">{row.batchNo}</div>
                  <div className="mt-0.5 truncate text-sm text-muted-foreground">{row.supplier || "未填写供应商"}</div>
                </div>
                <div className="shrink-0 space-y-1 text-right text-xs text-muted-foreground"><div>实际 {row.arrivalDate || "—"}</div>{arrivalDisplay(row)}</div>
              </div>
              <div className="rounded-lg border bg-muted/20 p-3">
                <div className="text-xs text-muted-foreground">销售净额</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">{metricText(row.id, "salesNet")}</div>
                <div className="batch-mobile-two-columns mt-3 grid grid-cols-2 gap-3 border-t pt-3">
                  <div>
                    <div className="text-xs text-muted-foreground">{pendingIsRefund ? "待核销退款" : "待核销回款"}</div>
                    <div className={`mt-1 font-medium tabular-nums ${pendingIsRefund ? "text-red-700" : "text-amber-700"}`}>
                      {metricText(row.id, "pendingReceived")}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">已核销回款</div>
                    <div className="mt-1 font-medium text-emerald-700 tabular-nums">{metricText(row.id, "verifiedReceived")}</div>
                  </div>
                </div>
              </div>
              <dl className="batch-mobile-two-columns grid grid-cols-2 gap-3 border-b pb-3">
                <div><dt className="text-xs text-muted-foreground">未销售预计售价</dt><dd className="mt-1"><BatchValuationValue value={stats.valuation?.unsold} compact /></dd></div>
                <div><dt className="text-xs text-muted-foreground">已损耗预计售价</dt><dd className="mt-1"><BatchValuationValue value={stats.valuation?.lost} compact /></dd></div>
              </dl>
              <BatchValuationScopeWarning valuation={stats.valuation} />
              <div className="batch-mobile-three-columns grid grid-cols-3 gap-2 text-xs">
                <div><span className="text-muted-foreground">采购成本</span><div className="mt-0.5 font-medium tabular-nums">{batchPurchaseTotal(row) === null ? "待核算" : money(batchPurchaseTotal(row)!)}</div></div>
                <div><span className="text-muted-foreground">入库</span><div className="mt-0.5 font-medium">{row.stockedCount} 条</div></div>
                <div><span className="text-muted-foreground">报损</span><div className="mt-0.5 font-medium">{row.lossCount} 条</div></div>
              </div>
              {row.notes && <div className="line-clamp-2 text-xs text-muted-foreground">{row.notes}</div>}
            </div>
          );
        }}
        actions={(row) => (
          <div className="inline-flex min-w-30 flex-nowrap justify-end gap-1.5 whitespace-nowrap max-md:flex-wrap" onDoubleClick={(event) => event.stopPropagation()}>
            {canReceive && <Button size="sm" variant="outline" className="shrink-0 border-primary/30 bg-accent text-primary" onClick={() => openReceiving(row.id)}>活鱼入库</Button>}
            {row.intakeMode === "direct" && <Button size="sm" variant="outline" className="shrink-0" onClick={() => setPackingBatchId(row.id)}>鱼只分箱</Button>}
            <Button size="sm" variant="outline" className="shrink-0" onClick={() => openFishDetails({ batchId: row.id, siteId: activeSiteId })}>查看详情</Button>
            {(permission.canUpdate || (canReceive && lossPermission.canCreate) || (permission.canDelete && canEditBatch(row))) && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="size-9 shrink-0 p-0" title="更多批次操作" aria-label={`更多批次操作 ${row.batchNo}`}><MoreHorizontal aria-hidden="true" className="size-4" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canReceive && lossPermission.canCreate && <DropdownMenuItem className="min-h-10" onSelect={() => openReceiving(row.id, "arrival_dead")}>登记到货报损</DropdownMenuItem>}
                {permission.canUpdate && <DropdownMenuItem className="min-h-10" onSelect={() => beginEdit(row)}>{canEditBatch(row) ? row.intakeMode === "direct" ? "采购资料与核算成本" : "编辑批次" : "查看批次资料"}</DropdownMenuItem>}
                {canSetArrival && <DropdownMenuItem className="min-h-10" onSelect={() => setPublicDateEditing(row)}>设置小程序展示日期</DropdownMenuItem>}
                {permission.canDelete && canEditBatch(row) && <DropdownMenuItem className="min-h-10" variant="destructive" onSelect={() => setDel(row)}>删除批次</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>
        )}
        onRowDoubleClick={(row) => openFishDetails({ batchId: row.id, siteId: activeSiteId })}
      />

      </>}

      {packingBatchId && <BatchFishPackingDialog key={`${contextKey}:${packingBatchId}`} batchId={packingBatchId} onClose={() => setPackingBatchId("")} onSaved={() => setRevenueRetry(value => value + 1)} />}

      {canSetArrival && publicDateEditing && <BatchPublicArrivalDialog siteId={activeSiteId} key={`${contextKey}:${publicDateEditing.id}`} batch={publicDateEditing} onClose={() => setPublicDateEditing(null)} onSave={savePublicArrival} />}
      {receivingBatchId && <BatchReceivingDialog key={`${contextKey}:${receivingBatchId}`} initialBatchId={receivingBatchId} initialDisposition={receivingDisposition} onClose={() => setReceivingBatchId("")} onSaved={() => setRevenueRetry(value => value + 1)} onEditBatch={permission.canUpdate ? id => { const batch = state.batches.find(item => item.id === id); if (batch) beginEdit(batch, true); } : undefined} />}

      {purchaseEditing && !purchaseEditing.id && <BatchCreateDialog isAdmin={permission.isAdmin} batch={purchaseEditing} onClose={() => setPurchaseEditing(null)} onSave={async change => { await submitBatch(change); setPurchaseEditing(null); toast.success("批次已创建，可直接入库活鱼或登记到货报损"); }} />}
      {purchaseEditing?.id && <PurchaseBatchEditor key={`${contextKey}:${purchaseEditing.id || "new"}`} batch={purchaseEditing} products={state.products} isAdmin={permission.isAdmin} hasReceived={received(state.batches.find(item => item.id === purchaseEditing.id) || purchaseEditing)}
        arrivalDateMax={purchaseEditing.id && earliestStockInDate(purchaseEditing.id) && earliestStockInDate(purchaseEditing.id)! < today ? earliestStockInDate(purchaseEditing.id)! : today}
        arrivalDateUnavailable={Boolean(purchaseEditing.id) && (!revenueAvailable || revenueLoading || Boolean(revenueError))}
        onClose={() => setPurchaseEditing(null)} onOpenPacking={purchaseEditing.intakeMode === "direct" ? () => { setPackingBatchId(purchaseEditing.id); setPurchaseEditing(null); } : undefined} onSave={async change => { await submitBatch(change); setPurchaseEditing(null); toast.success(change.mode === "draft" ? "采购草稿已保存，正式成本未变" : "采购成本已确认并保存"); }} />}

      <Dialog open={open} onOpenChange={value => !value && closeLegacy()}>
        <DialogContent
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader><DialogTitle>{legacyReadOnly ? "查看批次资料" : editing?.id ? "编辑批次" : "新增批次"}</DialogTitle></DialogHeader>
          {legacyReadOnly && <p role="status" className="rounded-lg border bg-muted/30 p-3 text-sm">本批次已有鱼只接收记录，仅管理员可以修改。</p>}
          {editing && (
            <fieldset disabled={saving || legacyReadOnly} className="grid gap-4 py-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2 sm:col-span-2">
                  <Label>批次号</Label>
                  <Input value={editing.batchNo} disabled className="bg-muted" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="legacy-batch-arrival">实际到货日期<span className="text-red-600"> *</span></Label>
                  <Input
                    id="legacy-batch-arrival" type="date"
                    value={editing.arrivalDate}
                    max={arrivalDateMax}
                    disabled={arrivalDateConstraintUnavailable}
                    title={arrivalDateConstraintUnavailable ? "最早入库日期尚未加载，暂不能修改到货日期" : undefined}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value && value > today) {
                        toast.error("到货日期不能晚于今天");
                        return;
                      }
                      if (maxArrivalDate && value > maxArrivalDate) {
                        toast.error("到货日期不能晚于该批次最早入库日期");
                        return;
                      }
                      setEditing({ ...editing, arrivalDate: value });
                    }}
                  />
                  {arrivalDateConstraintUnavailable && (
                    <p className="text-xs text-muted-foreground">最早入库日期尚未加载，暂不能修改到货日期。</p>
                  )}
                </div>
                <BatchPublicArrivalDateField readOnly={!canSetArrival} id="legacy-batch-public-arrival" arrivalDate={editing.arrivalDate} value={editing.publicArrivalDate} onChange={publicArrivalDate => setEditing({ ...editing, publicArrivalDate })} />
              </div>
              <div className="grid gap-2">
                <Label>供应商<span className="text-red-600"> *</span></Label>
                <Input value={editing.supplier} onChange={(e) => setEditing({ ...editing, supplier: e.target.value })} placeholder="必填" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <Label>生物费用(¥)</Label>
                  <Input amount type="number" value={editing.bioFee} onChange={(e) => setEditing({ ...editing, bioFee: Number(e.target.value) })} />
                </div>
                <div className="grid gap-2">
                  <Label>运输费用(¥)</Label>
                  <Input amount type="number" value={editing.shippingFee} onChange={(e) => setEditing({ ...editing, shippingFee: Number(e.target.value) })} />
                </div>
              </div>
              <div className="grid gap-2">
                <Label>合计费用: ¥{(editing.bioFee + editing.shippingFee).toFixed(2)}</Label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <Label>入库数量</Label>
                  <Input value={editing.stockedCount} disabled className="bg-muted" />
                </div>
                <div className="grid gap-2">
                  <Label>报损数量</Label>
                  <Input type="number" min="0" value={editing.lossCount} onChange={(e) => setEditing({ ...editing, lossCount: Math.max(0, Number(e.target.value)) })} />
                </div>
              </div>
              <div className={legacyReadOnly ? "hidden" : "grid gap-2"}>
                <Label>报损凭证</Label>
                <div className="flex flex-wrap gap-2">
                  {lossProofs(editing).map((url, i) => (
                    <div key={i} className="relative w-20 h-20 border rounded">
                      <MediaPreviewTrigger
                        src={url} mediaType="image" title={`${editing.batchNo} 报损凭证 ${i + 1}`}
                        filename={`${editing.batchNo}-报损凭证-${i + 1}.jpg`} ariaLabel={`预览批次报损凭证 ${i + 1}`}
                        className="block size-full overflow-hidden rounded"
                      >
                        <ImageWithFallback src={url} alt={`报损凭证${i+1}`} className="w-full h-full object-cover rounded" />
                      </MediaPreviewTrigger>
                      <button
                        type="button"
                        onClick={() => setEditing({ ...editing, lossProof: editing.lossProof.filter((_, idx) => idx !== i) })}
                        className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs"
                      >×</button>
                    </div>
                  ))}
                  <label className="w-20 h-20 border-2 border-dashed rounded flex items-center justify-center cursor-pointer hover:bg-muted">
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        const session = legacySession.current;
                        const files = Array.from(e.target.files || []);
                        files.forEach(async (file) => {
                          try {
                            const needsCompress = file.size > 10 * 1024 * 1024;
                            if (needsCompress) toast.info("图片较大，正在压缩…");
                            const url = await readAndCompressImage(file);
                            if (needsCompress) toast.success("压缩完成");
                            setEditing(prev => prev && prev.id === editing.id && contextRef.current === contextKey && legacySession.current === session
                              ? { ...prev, lossProof: [...lossProofs(prev), url] } : prev);
                          } catch {
                            toast.error("图片处理失败，请重试");
                          }
                        });
                      }}
                    />
                    <span className="text-2xl text-muted-foreground">+</span>
                  </label>
                </div>
              </div>
              <div className="grid gap-2">
                <Label>备注</Label>
                <Textarea rows={2} value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
              </div>
            </fieldset>
          )}
          {legacyReadOnly && lossProofs(editing).length > 0 && <div className="space-y-2"><Label>报损凭证</Label><div className="flex flex-wrap gap-2">{lossProofs(editing).map((url, index) => <MediaPreviewTrigger key={`${url}:${index}`} src={url} mediaType="image" title={`报损凭证 ${index + 1}`} className="size-20 overflow-hidden rounded border"><ImageWithFallback src={url} alt={`报损凭证 ${index + 1}`} className="size-full object-cover" /></MediaPreviewTrigger>)}</div></div>}
          {saveError && <p role="alert" className="text-sm text-red-700">{saveError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={closeLegacy}>{legacyReadOnly ? "关闭" : "取消"}</Button>
            {!legacyReadOnly && <Button disabled={saving} onClick={save}>{saving ? "保存中…" : "保存资料"}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除批次</AlertDialogTitle>
            <AlertDialogDescription>确认删除批次「{del?.batchNo}」？</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={async () => {
              if (!del) return;
              if (!permission.requirePermission("delete")) return;
              if (!canEditBatch(state.batches.find(batch => batch.id === del.id) || del)) {
                setDel(null);
                toast.error("本批次已有鱼只接收记录，仅管理员可以删除。");
                return;
              }
              if (!confirmWrite("删除", `将删除采购批次「${del.batchNo}」。`)) return;
              const deleteId = del.id;
              const ok = await saveStateTransform((latest) => ({ ...latest, batches: latest.batches.filter((b) => b.id !== deleteId) }));
              if (!ok) return toast.error("删除失败，请重试");
              setDel(null);
              toast.success("已删除");
            }}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
