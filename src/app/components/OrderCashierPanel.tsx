import { isStoredValuePayment, receiptPaymentProofState } from "../../../server/order-completion-finance.mjs";
import { OrderStoredValue, useOrderStoredValue } from "./OrderStoredValue";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, RefreshCw, Wallet } from "lucide-react";
import { useStore, type Order, type Shipment, type Store } from "../store";
import { cashierEntryClaims, orderCashierEntries, orderCashierTotals, type CashierEntry } from "../utils/orderCashier";
import type { PaymentProofClaim, PaymentProofDetail } from "../utils/orderPaymentProof";
import { usePermission } from "../utils/permissions";
import { orderBusinessContext } from "../utils/orderBusinessOwnership";
import { captureNewCustomerSession } from "../utils/newCustomerEvidence";
import type { NewCustomerSession } from "../utils/newCustomerEvidence";
import { OrderPaymentProofPanel, type PaymentProofOpenRequest } from "./OrderPaymentProofPanel";
import { getRegisteredOrderCashSummary, getShippingSettlementSummary } from "../utils/shippingSettlement";
import { OrderShippingSettlementPanel, type ShippingRefundRecord, type ShippingSettlementDetail } from "./OrderShippingSettlementPanel";
import { NewCustomerEvidenceGallery } from "./NewCustomerEvidence";
import { useMediaPreview } from "./MediaPreviewDialog";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

const currency = (amount: number) => `¥${Number(amount || 0).toFixed(2)}`;
const timeLabel = (time: string) => String(time || "未登记时间").replace("T", " ").slice(0, 16);
type Applied = { order?: Order; orders?: Order[]; operationLog?: Store["operationLogs"][number] };

export function OrderCashierPanel({ order, shipments, amountDue, afterSalesAdjustment = 0, active = true, canUpdate, refundAvailable, refundSaving = false, onRefund, onApplied, onRecordActualFee, children }: {
  active?: boolean;
  order: Order;
  shipments: Shipment[];
  amountDue: number;
  afterSalesAdjustment?: number;
  canUpdate: boolean;
  refundAvailable: boolean;
  refundSaving?: boolean;
  onRefund: () => void;
  onApplied?: (result: Applied, session: NewCustomerSession) => void | Promise<void>;
  onRecordActualFee?: () => void;
  children?: ReactNode;
}) {
  const { state } = useStore();
  const finance = usePermission("finance");
  const orders = usePermission("orders");
  // Proof details are narrower than the order and its settlement summary.
  // The API independently rechecks the current owner and permissions.
  const canReadProof = canUpdate || finance.canUpdate;
  const canReadSettlement = finance.canUpdate || orders.canCreate || orders.canUpdate || orders.canDelete;
  const contextKey = orderBusinessContext(state.user, order, canUpdate, captureNewCustomerSession()?.key);
  const [proofState, setProofState] = useState<{ context: string; detail: PaymentProofDetail | null } | null>(null);
  const proofDetail = canReadProof && proofState?.context === contextKey && proofState.detail?.orderId === order.id ? proofState.detail : null;
  const [shippingState, setShippingState] = useState<{ context: string; detail: ShippingSettlementDetail | null } | null>(null);
  const shippingDetail = canReadSettlement && shippingState?.context === contextKey && shippingState.detail?.orderId === order.id ? shippingState.detail : null;
  const [refreshRequest, setRefreshRequest] = useState(0);
  const [openRequest, setOpenRequest] = useState<PaymentProofOpenRequest>();
  const [selectedId, setSelectedId] = useState("");
  const [refundChoiceOpen, setRefundChoiceOpen] = useState(false);
  const [shippingRefundRequest, setShippingRefundRequest] = useState<number>();
  const freight = getShippingSettlementSummary(order, shipments, amountDue);
  const [direction, setDirection] = useState<"all" | "in" | "out">("all");
  const onDetailChange = useCallback((detail: PaymentProofDetail | null) => setProofState({ context: contextKey, detail }), [contextKey]);
  const onShippingDetailChange = useCallback((detail: ShippingSettlementDetail | null) => setShippingState({ context: contextKey, detail }), [contextKey]);
  useEffect(() => { setSelectedId(""); setDirection("all"); setProofState(null); setShippingState(null); setOpenRequest(undefined); setRefundChoiceOpen(false); setShippingRefundRequest(undefined); }, [contextKey]);
  const entries = useMemo(() => orderCashierEntries(order, proofDetail?.claims), [order.payments, order.paymentClaims, proofDetail]);
  const totals = useMemo(() => orderCashierTotals(entries), [entries]);
  const outstandingFen = Math.max(0, Math.round(amountDue * 100) - Math.round(totals.netRecorded * 100));
  const stored = useOrderStoredValue(order, active && canUpdate, outstandingFen, refreshRequest);
  const refresh = () => setRefreshRequest(current => current + 1);
  const visibleEntries = entries.filter(entry => direction === "all" || entry.direction === direction);
  const canRecord = canUpdate && proofDetail?.canSubmit === true;
  const proofOrder = { ...order, paymentClaims: proofDetail?.claims ?? order.paymentClaims };
  const missingProofPayments = order.payments.filter(payment => receiptPaymentProofState(proofOrder, payment) === "missing");
  const requestPayment = () => setOpenRequest({ key: Date.now(), purpose: "order" });

  return <section aria-label="订单收银台" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 text-base font-semibold"><Wallet className="size-4 text-primary" aria-hidden="true" />收付登记</h3>
        <p className="text-sm leading-5 text-muted-foreground">按实际收付逐笔登记，财务核验并结清后才能完成订单。</p>
      </div>
      <OrderAfterSalesRefundAction order={{ ...order, paymentClaims: proofDetail?.claims ?? order.paymentClaims }} shipments={shipments}
        amountDue={amountDue} canUpdate={canUpdate} refundAvailable={refundAvailable} saving={refundSaving} onRefund={onRefund} />
    </div>

    {stored?.stale && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 p-4 text-sm text-amber-800 dark:text-amber-300">
      <p>{stored.syncing ? "正在同步订单，下方金额可能已过期。" : "下方金额与最新收款不一致，储值抵扣已暂停。请刷新并核对收支记录。"}</p>
      <Button type="button" variant="outline" disabled={stored.syncing} onClick={refresh}>刷新订单</Button>
    </div>}
    <OrderCashierBalanceSummary afterSalesAdjustment={afterSalesAdjustment} order={order} shipments={shipments} amountDue={amountDue} netRecorded={totals.netRecorded}
      onRecordPayment={canUpdate ? requestPayment : undefined} canRecordPayment={canRecord}
      onRecordRefund={refundAvailable ? () => freight.toRefund > 0 ? setRefundChoiceOpen(true) : onRefund() : undefined} refundSaving={refundSaving} />

    {stored?.quote?.account && stored.session && <OrderStoredValue key={stored.context}
      quote={stored.quote} session={stored.session} onRefresh={refresh} />}
    {stored?.error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
      <span>{stored.error}</span><Button type="button" variant="outline" onClick={refresh}>刷新储值</Button>
    </div>}

    <MissingReceiptProofNotice payments={missingProofPayments} canUpload={canRecord}
      onUpload={paymentId => setOpenRequest({ key: Date.now(), purpose: "order", paymentId })} />

    <dl className="order-cash-totals grid grid-cols-1 gap-3 border-b pb-4 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:[&>div]:px-5 sm:[&>div:first-child]:pl-1">
      <div><dt className="text-xs text-muted-foreground">已登记收款</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{currency(totals.received)}</dd><p className="mt-1 text-xs text-muted-foreground">财务已确认 {currency(totals.confirmedReceived)}</p></div>
      <div><dt className="text-xs text-muted-foreground">已登记退款</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{currency(totals.refunded)}</dd><p className="mt-1 text-xs text-muted-foreground">出账已核验 {currency(totals.confirmedRefunded)}</p></div>
      <div><dt className="text-xs text-muted-foreground">登记净额</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{currency(totals.netRecorded)}</dd><p className="mt-1 text-xs text-muted-foreground">登记收款减去登记退款</p></div>
    </dl>

    <div className="min-w-0">
      <div className="order-cash-filters mb-2 flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-1"><h4 className="text-base font-semibold">收支记录 <span className="text-sm font-normal text-muted-foreground">{entries.length} 笔</span></h4>{(canReadProof || (canReadSettlement && freight.enabled)) &&
        <Button type="button" variant="ghost" size="sm" className="min-h-[44px] min-w-[44px]" aria-label={canReadProof ? "刷新收支记录与凭证" : "刷新运费结算"} onClick={refresh}>
          <RefreshCw className="size-4" /><span className="sr-only">刷新</span>
        </Button>}</div><div className="inline-flex items-center gap-1 rounded-lg bg-muted p-1" role="group" aria-label="收支记录方向">{([["all", "全部"], ["in", "入账"], ["out", "出账"]] as const).map(([value, label]) => <Button key={value} type="button" size="sm" variant={direction === value ? "default" : "ghost"} className="min-h-9 px-4" aria-pressed={direction === value} onClick={() => { setDirection(value); setSelectedId(""); }}>{label}</Button>)}</div></div>
      {visibleEntries.length === 0 ? <p className="border-y py-6 text-center text-sm text-muted-foreground">{entries.length ? "暂无此类收支记录" : "尚无收支记录。"}</p> : <div className="divide-y border-y">
        {visibleEntries.map(entry => {
          const evidenceCount = cashierEntryEvidenceCount(entry, proofDetail?.claims, shippingDetail?.refunds, proofDetail !== null);
          return <div key={entry.id}>
          <button type="button" aria-expanded={selectedId === entry.id} aria-label={`查看${entry.label} ${currency(entry.amount)} ${timeLabel(entry.time)}`} onClick={() => setSelectedId(current => current === entry.id ? "" : entry.id)} className="flex min-h-16 w-full min-w-0 items-start gap-3 rounded-md px-2 py-3 text-left transition-colors hover:bg-muted/50 aria-expanded:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full ${entry.direction === "in" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>{entry.direction === "in" ? <ArrowDownLeft className="size-4" /> : <ArrowUpRight className="size-4" />}</span>
            <span className="min-w-0 flex-1"><span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="text-sm font-medium">{entry.label}</span><strong className="whitespace-nowrap text-sm tabular-nums">{entry.direction === "in" ? "+" : "−"}{currency(entry.amount)}</strong></span><span className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1"><span className="break-words text-xs text-muted-foreground">{timeLabel(entry.time)} · {entry.method}{evidenceCount > 0 && <span className="ml-2 inline-flex items-center gap-1 font-medium text-primary">查看凭证 {evidenceCount} 张</span>}</span><Badge variant="outline" className={entry.status === "rejected" || entry.status === "unmatched" ? "border-rose-200 text-rose-800" : entry.status === "pending" ? "border-amber-200 text-amber-800" : "border-emerald-200 text-emerald-800"}>{entry.statusLabel}</Badge></span></span>
            {selectedId === entry.id ? <ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />}
          </button>
          {selectedId === entry.id && <CashierEntryDetail orderId={order.id} entry={entry} authorizedClaims={proofDetail?.claims} authorizedRefunds={shippingDetail?.refunds} canViewStoredProof={proofDetail !== null}
            onResubmit={canRecord ? claim => setOpenRequest({ key: Date.now(), purpose: claim.purpose || "order", claimId: claim.id }) : undefined} />}
        </div>; })}
      </div>}
    </div>

    {canReadProof && <OrderPaymentProofPanel key={`cashier-proof:${contextKey}`} orderId={order.id} allowSubmit={canUpdate} onApplied={onApplied} openRequest={openRequest} presentation="cashier" onDetailChange={onDetailChange} refreshRequest={refreshRequest} />}

    {canReadSettlement && <OrderShippingSettlementPanel key={`cashier-freight:${contextKey}`} order={order} shipments={shipments} canUpdate={canUpdate} onApplied={onApplied} onRecordActualFee={onRecordActualFee} refundOpenRequest={shippingRefundRequest} amountDue={amountDue} onDetailChange={onShippingDetailChange} refreshRequest={refreshRequest} />}

    <Dialog open={refundChoiceOpen} onOpenChange={setRefundChoiceOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>选择退款类型</DialogTitle><DialogDescription>本单有运费差额可退，请按本次实际退款原因登记，无需等待财务核验收款。</DialogDescription></DialogHeader>
        <Button type="button" variant="outline" className="h-auto min-h-[44px] justify-start whitespace-normal py-3 text-left" onClick={() => { setRefundChoiceOpen(false); setShippingRefundRequest(Date.now()); }}>
          <span><span className="block font-medium">退运费差额 · {currency(freight.toRefund)}</span><span className="mt-1 block text-xs font-normal text-muted-foreground">实际运费低于预收，退还多收的运费。</span></span>
        </Button>
        <Button type="button" variant="outline" className="h-auto min-h-[44px] justify-start whitespace-normal py-3 text-left" onClick={() => { setRefundChoiceOpen(false); onRefund(); }}>
          <span><span className="block font-medium">其他订单退款</span><span className="mt-1 block text-xs font-normal text-muted-foreground">商品退款、售后退款等，按实际金额登记。</span></span>
        </Button>
      </DialogContent>
    </Dialog>

    {children && <details className="border-t pt-3"><summary className="cursor-pointer py-1 text-sm font-medium">订单应收明细</summary><div className="mt-3">{children}</div></details>}
  </section>;
}

/** Settled orders may still need after-sales refunds; this is not an outstanding payable. */
export function OrderAfterSalesRefundAction({ order, shipments, amountDue, canUpdate, refundAvailable, saving = false, onRefund }: {
  order: Order; shipments: Shipment[]; amountDue: number; canUpdate: boolean; refundAvailable: boolean; saving?: boolean; onRefund: () => void;
}) {
  const cash = getRegisteredOrderCashSummary(order);
  const hasDelivered = order.status === "completed" || shipments.some(shipment => shipment.orderId === order.id && shipment.status === "delivered");
  const hasPayableAction = Math.round(amountDue * 100) < Math.round(cash.netRecorded * 100);
  if (!canUpdate || !refundAvailable || order.status === "cancelled" || !hasDelivered || cash.availableRefund <= 0 || cash.invalidRecordCount > 0 || hasPayableAction) return null;
  return <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={saving} onClick={onRefund}>
    <ArrowUpRight className="size-4" aria-hidden="true" />售后退款
  </Button>;
}

function entryRefundEvidence(entry: CashierEntry, authorizedRefunds?: readonly ShippingRefundRecord[]) {
  return entry.payment?.type === "refund" ? authorizedRefunds?.find(refund => refund.id === entry.payment?.id)?.evidenceAttachments ?? [] : [];
}

export function cashierEntryEvidenceCount(entry: CashierEntry, authorizedClaims?: readonly PaymentProofClaim[], authorizedRefunds?: readonly ShippingRefundRecord[], canViewStoredProof = false) {
  return new Set([
    ...cashierEntryClaims(entry, authorizedClaims).flatMap(claim => claim.evidenceAttachments ?? []).map(attachment => `attachment:${attachment.id}`),
    ...entryRefundEvidence(entry, authorizedRefunds).map(attachment => `attachment:${attachment.id}`),
    ...(canViewStoredProof ? entry.payment?.proof ?? [] : []).map(src => `url:${src}`),
  ]).size;
}

export function CashierEntryDetail({ orderId, entry, authorizedClaims, authorizedRefunds, canViewStoredProof, onResubmit }: {
  orderId: string; entry: CashierEntry; authorizedClaims?: readonly PaymentProofClaim[]; authorizedRefunds?: readonly ShippingRefundRecord[];
  canViewStoredProof: boolean; onResubmit?: (claim: PaymentProofClaim) => void;
}) {
  const { openPreview, previewDialog } = useMediaPreview();
  const record = entry.payment || entry.claim;
  const stored = isStoredValuePayment(entry.payment);
  const shippingAmount = entry.payment?.shippingAmount ?? entry.claim?.shippingAmount;
  const recordedBy = entry.payment?.recordedBy || entry.claim?.submittedBy;
  const verifiedBy = entry.payment?.verifiedBy || entry.claim?.reviewedBy;
  const verifiedAt = entry.payment?.verifiedAt || entry.claim?.reviewedAt;
  const claims = cashierEntryClaims(entry, authorizedClaims);
  const refundAttachments = entryRefundEvidence(entry, authorizedRefunds);
  const storedProofs = canViewStoredProof ? entry.payment?.proof ?? [] : [];
  const hasEvidence = claims.some(claim => claim.evidenceAttachments?.length) || refundAttachments.length > 0 || storedProofs.length > 0;
  return <div className="mb-3 flex min-w-0 flex-wrap items-start gap-5 border-t px-1 pt-3 text-xs leading-5 sm:ml-11">
    <div className="min-w-0 flex-[1_1_24rem] space-y-3">
    <dl className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
      <div><dt className="text-muted-foreground">{entry.direction === "in" ? "收款账户" : "退款账户"}</dt><dd className="break-words">{entry.account || "未登记"}</dd></div>
      <div><dt className="text-muted-foreground">{stored ? "储值申请编号" : "流水号"}</dt><dd className="break-all">{stored ? entry.payment?.storedValueRequestId : record?.externalTransactionNo || "未登记"}</dd></div>
      {recordedBy && <div><dt className="text-muted-foreground">登记人</dt><dd>{recordedBy}</dd></div>}
      {verifiedBy && <div><dt className="text-muted-foreground">核验人</dt><dd>{verifiedBy}</dd></div>}
      {verifiedAt && <div><dt className="text-muted-foreground">核验时间</dt><dd>{timeLabel(verifiedAt)}</dd></div>}
      {typeof shippingAmount === "number" && <div><dt className="text-muted-foreground">金额归属</dt><dd>商品及包装 {currency(Math.max(0, entry.amount - shippingAmount))} · 运费 {currency(shippingAmount)}</dd></div>}
      {entry.payment?.refundStage && <div><dt className="text-muted-foreground">退款阶段</dt><dd>{entry.payment.refundStage === "before_shipment" ? "发货前退款" : "发货后退款"}</dd></div>}
    </dl>
    {record?.notes && <p className="break-words whitespace-pre-wrap">{record.notes}</p>}
    {claims.map((claim, index) => <section key={claim.id} aria-label={`本笔付款凭证${claims.length > 1 ? ` ${index + 1}` : ""}`} className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="font-medium">付款凭证{claims.length > 1 ? ` ${index + 1}` : ""}</h5><span className={claim.status === "rejected" ? "text-destructive" : "text-muted-foreground"}>{claim.status === "approved" ? "财务已核验" : claim.status === "rejected" ? "财务已驳回" : "待财务核验"}</span></div>
      <p className="break-words text-muted-foreground">{claim.submittedBy || "提交人未记录"} · {timeLabel(claim.submittedAt || claim.time)} 提交{claim.reviewedBy ? ` · ${claim.reviewedBy} ${timeLabel(claim.reviewedAt || "")} 核验` : ""}</p>
      {claim.rejectionReason && <p className="break-words whitespace-pre-wrap text-destructive">驳回原因：{claim.rejectionReason}</p>}
      {claim.status === "rejected" && claim.id === entry.claim?.id && onResubmit && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onResubmit(claim)}>补充正确凭证并重提</Button>}
    </section>)}
    {stored ? <p className="text-muted-foreground">管理员已审批，抵扣金额已计入订单收款，无需补交付款图片。</p>
      : !hasEvidence && <p className="text-muted-foreground">{canViewStoredProof ? entry.payment?.refundCategory === "shipping_fee" && !authorizedRefunds ? "退款凭证正在按当前账号权限加载，可点击收支记录旁的刷新重试。" : "本笔记录暂无可查看的图片凭证。" : "图片凭证需按当前账号权限加载；仅订单负责人、管理员及有财务核验权限的人员可查看。"}</p>}
    </div>
    {hasEvidence && <aside aria-label="本笔收支凭证" className="min-w-0 basis-[280px] space-y-3">
      <p className="font-medium">图片凭证 <span className="ml-1 font-normal text-muted-foreground">点击图片放大</span></p>
      {claims.map((claim, index) => claim.evidenceAttachments?.length > 0 && <div key={claim.id} className="space-y-2">
        {claims.length > 1 && <p className="text-muted-foreground">付款凭证 {index + 1} · {claim.status === "approved" ? "财务已核验" : claim.status === "rejected" ? "财务已驳回" : "待财务核验"}</p>}
        <NewCustomerEvidenceGallery compact payment orderId={orderId} attachments={claim.evidenceAttachments} />
      </div>)}
      {refundAttachments.length > 0 && <section aria-label="本笔退款凭证"><NewCustomerEvidenceGallery compact payment orderId={orderId} attachments={refundAttachments} /></section>}
      {storedProofs.length > 0 && <div className="flex min-w-0 flex-wrap gap-2">{storedProofs.map((src, index) => <button key={`${src}:${index}`} type="button" className="flex size-[96px] items-center justify-center overflow-hidden rounded border bg-background focus-visible:outline-2 focus-visible:outline-offset-2" aria-label={`预览${entry.direction === "out" ? "退款" : "收款"}凭证 ${index + 1}`} title="点击放大凭证" onClick={() => openPreview({ items: storedProofs.map((src, itemIndex) => ({ src, type: "image" as const, title: `${entry.direction === "out" ? "退款" : "收款"}凭证 ${itemIndex + 1}` })), initialIndex: index, title: entry.direction === "out" ? "退款凭证" : "收款凭证" })}><ImageWithFallback src={src} alt={`${entry.direction === "out" ? "退款" : "收款"}凭证 ${index + 1}`} className="h-full w-full object-contain" /></button>)}</div>}
    </aside>}
    {previewDialog}
  </div>;
}


export function OrderCashierBalanceSummary({ order, shipments, amountDue, afterSalesAdjustment = 0, netRecorded, onRecordPayment, canRecordPayment = false, onRecordRefund, refundSaving = false }: {
  order: Order; shipments: Shipment[]; amountDue: number; afterSalesAdjustment?: number; netRecorded: number;
  onRecordPayment?: () => void; canRecordPayment?: boolean; onRecordRefund?: () => void; refundSaving?: boolean;
}) {
  const freight = getShippingSettlementSummary(order, shipments, amountDue);
  const balance = (Math.round(amountDue * 100) - Math.round(netRecorded * 100)) / 100;
  const goodsAndPackaging = Math.round((amountDue + afterSalesAdjustment - (freight.enabled ? freight.shippingDue : 0)) * 100) / 100;
  const freightLabel = freight.finalized ? "实际运费" : freight.timing === "before_shipping" ? "预收运费" : "已确定运费";
  return <section aria-label="订单应收应付" className="min-w-0 rounded-xl border bg-muted/30 p-4 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div role="status" aria-live="polite" aria-atomic="true" className="min-w-0">
        {balance === 0 ? <p className="flex items-center gap-2 text-lg font-semibold"><CheckCircle2 className="size-5 shrink-0 text-primary" aria-hidden="true" />无应收应付</p> : <>
          <p className="text-sm font-medium">{balance > 0 ? "应收金额" : "应付金额（退款）"}</p>
          <p className={`mt-1 break-all text-3xl font-semibold tabular-nums ${balance > 0 ? "text-amber-800 dark:text-amber-300" : "text-rose-800 dark:text-rose-300"}`}>{currency(Math.abs(balance))}</p>
        </>}
        <p className="mt-1 text-xs leading-5 text-muted-foreground">余额包含待核验款项，财务核验进度见下方记录。</p>
      </div>
      {balance > 0 && onRecordPayment && <Button type="button" className="min-h-11 min-w-32" disabled={!canRecordPayment} onClick={onRecordPayment}><ArrowDownLeft className="size-4" aria-hidden="true" />登记收款</Button>}
      {balance < 0 && onRecordRefund && <Button type="button" className="min-h-11 min-w-32" disabled={refundSaving} onClick={onRecordRefund}><ArrowUpRight className="size-4" aria-hidden="true" />登记退款</Button>}
    </div>
    <div className="mt-3 min-w-0 border-t pt-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
        {afterSalesAdjustment > 0 && <p className="text-sm text-muted-foreground">原应收 {currency(amountDue + afterSalesAdjustment)} − 售后退款调减 {currency(afterSalesAdjustment)}</p>}
        <p className="text-sm">{afterSalesAdjustment > 0 ? "退款后应收" : "订单应收合计"} <strong className="ml-2 font-semibold">{currency(amountDue)}</strong></p>
        {freight.enabled && <p className="text-sm text-muted-foreground">{goodsAndPackaging < 0
          ? <>{freightLabel} {currency(freight.shippingDue)}，其中 {currency(-goodsAndPackaging)} 已由优惠或报损抵扣</>
          : <>商品及包装（优惠调整后）{currency(goodsAndPackaging)} + {freightLabel} {currency(freight.shippingDue)}</>}</p>}
      </div>
      {freight.enabled && <p className="mt-1 text-xs leading-5 text-muted-foreground">{freight.timing === "before_shipping"
        ? "预收运费与货款统一登记收款，全部发货并补录实际运费后多退少补。"
        : "运费随发货逐笔计入，全部发货并补录实际运费后多退少补。"}</p>}
    </div>
  </section>;
}

/** Existing receipts need evidence without creating another cash entry. */
export function MissingReceiptProofNotice({ payments, canUpload, onUpload }: {
  payments: Order["payments"]; canUpload: boolean; onUpload: (paymentId: string) => void;
}) {
  if (!payments.length) return null;
  return <section aria-label="待补传付款凭证" className="rounded-lg border border-amber-300 bg-amber-50/50 p-4">
    <h4 className="text-sm font-semibold">还有 {payments.length} 笔收款缺少付款图片</h4>
    <p className="mt-1 text-xs leading-5 text-muted-foreground">只补图片、不增加金额。不要重新登记同一笔收款，补齐并核验后才能完成订单。</p>
    <ul className="mt-2 divide-y">{payments.map(payment => <li key={payment.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
      <div className="min-w-0 text-sm"><strong className="tabular-nums">{currency(payment.amount)}</strong><span className="ml-2">{payment.paymentMethodName || payment.channel || "原收款"}</span><p className="mt-1 break-words text-xs text-muted-foreground">{timeLabel(payment.time)} · {payment.account || "原账户未记录"}{payment.externalTransactionNo ? ` · 流水 ${payment.externalTransactionNo}` : ""}</p></div>
      {canUpload ? <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => onUpload(payment.id)}>补传付款凭证</Button> : <span className="text-xs text-muted-foreground">由订单负责人或管理员补传</span>}
    </li>)}</ul>
  </section>;
}
