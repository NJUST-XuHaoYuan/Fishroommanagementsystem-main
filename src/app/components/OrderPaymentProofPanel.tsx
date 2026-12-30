import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, FileCheck2, Loader2, Plus, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Order, type Store } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { usePermission } from "../utils/permissions";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerEvidenceAttachment, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { paymentProofDraftAllocation, getShippingSettlementSummary } from "../utils/shippingSettlement";
import type { PaymentProofClaim, PaymentProofDetail } from "../utils/orderPaymentProof";
import { paymentProofReviewChoice } from "../utils/paymentProofReviewChoice";
import { validatePaymentProofDraft, type PaymentProofDraftField, type PaymentProofDraftIssue } from "../utils/paymentProofDraftValidation";
import { NewCustomerEvidenceGallery, NewCustomerEvidenceUploader } from "./NewCustomerEvidence";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Badge } from "./ui/badge";

const currency = (amount: number) => `¥${Number(amount || 0).toFixed(2)}`;
const initialTime = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 16);
export type PaymentProofOpenRequest = { key: number; purpose: "order" | "shipping_fee"; paymentId?: string; claimId?: string };
type Draft = { purpose: "order" | "shipping_fee"; matchingPaymentId?: string; claimId: string; expectedVersion?: number; amount: string; time: string; paymentMethodId: string; externalTransactionNo: string; notes: string; attachments: NewCustomerEvidenceAttachment[] };
const blankDraft = (): Draft => ({ purpose: "order", claimId: "", amount: "", time: initialTime(), paymentMethodId: "", externalTransactionNo: "", notes: "", attachments: [] });
export const rejectedPaymentProofDraft = (claim: PaymentProofClaim): Draft => ({
  purpose: claim.purpose || "order", matchingPaymentId: claim.matchingPaymentId, claimId: claim.id, expectedVersion: claim.version,
  amount: String(claim.amount), time: claim.time.slice(0, 16),
  paymentMethodId: claim.matchingPaymentId ? `existing-payment:${claim.matchingPaymentId}` : claim.paymentMethodId,
  externalTransactionNo: claim.externalTransactionNo || "", notes: claim.notes || "", attachments: [],
});

const proofTime = (value?: string) => value ? String(value).replace("T", " ").slice(0, 16) : "未记录";

export function PaymentProofClaimHeader({ claim, finance, receipts }: {
  claim: PaymentProofClaim; finance: boolean; receipts?: PaymentProofDetail["linkableProofPayments"];
}) {
  const linked = finance && claim.status === "approved" && Boolean(claim.paymentId);
  const supplement = linked && claim.matchingPaymentId === claim.paymentId;
  // Only the exact authorized receipt can supply its date. The payment time
  // entered on a later proof can differ from both receipt and submission time.
  const receipt = linked ? receipts?.find(row => row.id === claim.paymentId && row.type !== "refund") : undefined;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-base font-semibold tabular-nums">
        {claim.purpose === "shipping_fee" ? "运费收款 · " : finance ? "凭证金额 " : ""}{currency(claim.amount)}
        <span className="ml-1 text-xs font-normal text-muted-foreground">{claim.paymentMethodName || claim.channel}</span>
      </div>
      <Badge variant="outline">{{ pending: "凭证待核验", approved: "核验通过", rejected: "已驳回" }[claim.status]}</Badge>
    </div>
    <div className="space-y-1 break-words text-xs leading-5 text-muted-foreground">
      {linked && <p className="font-medium text-emerald-700">{supplement ? "已关联收款流水，未重复入账" : "已关联收款流水"}</p>}
      {linked ? <p className="flex flex-wrap gap-x-4 tabular-nums">
        <span>{supplement ? "原收款时间" : "收款时间"} {receipt?.time ? proofTime(receipt.time) : "见对应流水"}</span>
        <span>{supplement ? "补传时间" : "提交时间"} {proofTime(claim.submittedAt)}</span>
      </p> : <p>付款时间 {proofTime(claim.time)}</p>}
      <p>收款账户 {claim.account} · 提交人 {claim.submittedBy}{claim.externalTransactionNo ? ` · 流水号 ${claim.externalTransactionNo}` : ""}</p>
    </div>
  </>;
}

export function OrderPaymentProofPanel({ orderId, onApplied, reviewOnly = false, allowSubmit = true, openRequest, presentation = "default", refreshRequest, onDetailChange, supplements }: {
  orderId: string; onApplied?: (result: { order?: Order; orders?: Order[]; operationLog?: Store["operationLogs"][number] }, session: NewCustomerSession) => void | Promise<void>; reviewOnly?: boolean; allowSubmit?: boolean; openRequest?: PaymentProofOpenRequest;
  supplements?: ReadonlyMap<string, PaymentProofClaim>;
  presentation?: "default" | "cashier" | "finance"; refreshRequest?: number; onDetailChange?: (detail: PaymentProofDetail | null) => void;
}) {
  const { state } = useStore();
  const financePermission = usePermission("finance");
  const order = state.orders.find(item => item.id === orderId);
  const cashierOrder = order?.orderFormSchemaVersion === 4;
  const shippingSummary = order ? getShippingSettlementSummary(order, state.shipments) : null;
  const newShippingFlow = Boolean(shippingSummary?.enabled);
  const financialDataKey = JSON.stringify([order?.id, order?.status, order?.contactPersonnelId, order?.contactPerson, order?.shippingFeeMode, order?.shippingFee, order?.shippingSettlementTiming, order?.items, order?.discount, order?.packagingFee, order?.payments, order?.paymentClaims,
    state.shipments.filter(shipment => shipment.orderId === orderId).map(shipment => [shipment.id, shipment.status, shipment.actualShippingFee, shipment.actualShippingFeeRecordedAt])]);
  const formRef = useRef<HTMLDivElement>(null);
  const submittedRef = useRef<HTMLDivElement>(null);
  const fieldRefs = useRef<Partial<Record<PaymentProofDraftField, HTMLElement | null>>>({});
  const fieldId = useId();
  const handledOpenRequest = useRef<number | null>(null);
  const handledRefreshRequest = useRef(refreshRequest);
  const identity = JSON.stringify([state.user?.username, state.user?.role, state.user?.visibleSiteIds, state.user?.account, captureNewCustomerSession()?.key, order?.contactPersonnelId, order?.contactPerson, allowSubmit, reviewOnly, presentation]);
  const detailContext = useRef("");
  const [loadedDetail, setDetail] = useState<PaymentProofDetail | null>(null);
  const detail = detailContext.current === `${orderId}:${identity}` ? loadedDetail : null;
  const canSubmit = Boolean(detail?.canSubmit && allowSubmit && !reviewOnly);
  const canReview = Boolean(presentation === "finance" && reviewOnly && detail?.canReview && financePermission.canUpdate);
  const [loading, setLoading] = useState(true);
  const [privateOnly, setPrivateOnly] = useState(false);
  const [error, setError] = useState("");
  const [fieldIssues, setFieldIssues] = useState<PaymentProofDraftIssue[]>([]);
  const [submittedAmount, setSubmittedAmount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(blankDraft);
  const [reviewChoice, setReviewChoice] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const lock = useRef(false);
  const seq = useRef(0);
  const mounted = useRef(true);
  const viewer = useRef(state.user); viewer.current = state.user;
  const pendingLoad = useRef<AbortController | null>(null);
  const detailSession = useRef<NewCustomerSession | null>(null);
  const context = `${orderId}:${identity}`;
  const currentContext = useRef(context); currentContext.current = context;
  const onBusyChange = useCallback((value: boolean) => setUploading(value), []);

  const load = useCallback(async () => {
    const request = ++seq.current;
    pendingLoad.current?.abort();
    const controller = new AbortController(); pendingLoad.current = controller;
    const session = captureNewCustomerSession();
    setLoading(true); setPrivateOnly(false); setDetail(null); detailSession.current = null; detailContext.current = ""; setReviewChoice({}); setReasons({});
    const current = () => mounted.current && request === seq.current && currentContext.current === context && isNewCustomerSessionCurrent(session, viewer.current);
    try {
      const response = await fetch(`/api/orders/payment-proof/detail?orderId=${encodeURIComponent(orderId)}`, { headers: authJsonHeaders(), signal: controller.signal, cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!current()) return;
      if (response.status === 403) { setPrivateOnly(true); setError(""); setFormOpen(false); setDraft(blankDraft()); setFieldIssues([]); setSubmittedAmount(null); return; }
      if (!response.ok || !result.ok) throw new Error(result.error || "付款凭证加载失败。");
      if (result.orderId !== orderId || !Array.isArray(result.claims) || !Array.isArray(result.paymentMethods) || !Array.isArray(result.eligiblePayments) || !result.summary || !result.reviewToken) throw new Error("付款凭证信息不完整，请重新加载。");
      detailSession.current = session; detailContext.current = context; setDetail(result); setDraft(currentDraft => ({ ...currentDraft, paymentMethodId: currentDraft.paymentMethodId || (cashierOrder ? "" : result.paymentMethods[0]?.id || "") }));
    } catch (cause) { if (current() && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "加载失败，请重试。"); }
    finally { if (current()) setLoading(false); }
  }, [orderId, identity, financialDataKey]);

  useEffect(() => {
    mounted.current = true; void load();
    return () => { mounted.current = false; seq.current += 1; pendingLoad.current?.abort(); };
  }, [load]);
  useEffect(() => { setError(""); setFieldIssues([]); setSubmittedAmount(null); setFormOpen(false); setDraft(blankDraft()); handledOpenRequest.current = null; }, [orderId, identity]);

  useEffect(() => { onDetailChange?.(detail); }, [detail, onDetailChange]);
  useEffect(() => {
    if (handledRefreshRequest.current === refreshRequest) return;
    handledRefreshRequest.current = refreshRequest;
    if (formOpen || busy || uploading) { setError("请先提交或取消正在填写的收款，再刷新记录。"); return; }
    setError(""); void load();
  }, [refreshRequest, formOpen, busy, uploading, load]);

  const write = async (path: string, body: unknown) => {
    if (lock.current || uploading || (path === "submit" && !canSubmit) || (path === "review" && !canReview)) return;
    const session = captureNewCustomerSession();
    const current = () => mounted.current && currentContext.current === context && isNewCustomerSessionCurrent(session, viewer.current);
    if (!isNewCustomerSessionCurrent(session, viewer.current)) { setError("登录状态已变化，请重新打开订单。"); return; }
    if (session?.key !== detailSession.current?.key) { await load(); setError("登录状态已变化，请核对重新加载的信息后再提交。"); return; }
    lock.current = true; setBusy(true); setError("");
    let committed = false;
    try {
      const response = await fetch(`/api/orders/payment-proof/${path}`, { method: "POST",
        headers: { ...authJsonHeaders(), "X-Fishroom-Order-Reply": "changes-v1" }, body: JSON.stringify(body), cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!current()) return;
      if (!response.ok || !result.ok) { if (response.status === 409) await load(); throw new Error(result.error || "操作失败，请重试。"); }
      // The server has saved this receipt. Close the draft before store refreshes
      // can rerender it; a later refresh failure must not invite resubmission.
      committed = true;
      setFormOpen(false); setDraft(blankDraft()); setFieldIssues([]);
      if (path === "submit") setSubmittedAmount(Number((body as { amount: number }).amount));
      toast.success(path === "submit" ? "付款凭证已提交，等待财务核验" : "核验结果已保存");
      window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
      await onApplied?.(result, session!);
      if (!current()) return;
      await load();
    } catch (cause) { if (current()) setError(committed ? "已保存，但页面刷新失败，请刷新记录核对，无需重复提交。" : cause instanceof Error ? cause.message : "操作失败，请重试。"); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  };

  useEffect(() => {
    if (!openRequest || handledOpenRequest.current === openRequest.key || !detail || loading || busy || uploading || reviewOnly) return;
    handledOpenRequest.current = openRequest.key;
    if (!canSubmit) { setError("由当前订单负责人或管理员登记收款。"); return; }
    if (formOpen) {
      formRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
      fieldRefs.current.amount?.focus({ preventScroll: true });
      if (draft.purpose !== openRequest.purpose || (draft.claimId || "") !== (openRequest.claimId || "") || (!openRequest.claimId && (draft.matchingPaymentId || "") !== (openRequest.paymentId || ""))) setError("请先提交或取消当前付款凭证，再登记另一笔收款。");
      return;
    }
    if (openRequest.claimId) {
      const claim = detail.claims.find(item => item.id === openRequest.claimId && item.status === "rejected");
      if (!claim) { setError("这笔凭证状态已变化，请刷新收支记录后核对。"); return; }
      setDraft(rejectedPaymentProofDraft(claim)); setFormOpen(true); setError(""); setFieldIssues([]); setSubmittedAmount(null);
      return;
    }
    const receipt = openRequest.paymentId ? detail.receiptCandidates?.find(payment => payment.id === openRequest.paymentId) : null;
    if (openRequest.paymentId && !receipt) { setError("原收款已变化或已关联凭证，请刷新后核对。"); return; }
    const summary = order ? getShippingSettlementSummary(order, state.shipments) : detail.shippingSettlement;
    setDraft(receipt ? {
      ...blankDraft(), matchingPaymentId: receipt.id, purpose: receipt.type === "shipping_fee" ? "shipping_fee" : "order",
      amount: String(receipt.amount), time: String(receipt.time || ""),
      paymentMethodId: `existing-payment:${receipt.id}`, externalTransactionNo: receipt.externalTransactionNo || "",
    } : { ...blankDraft(), purpose: openRequest.purpose, amount: openRequest.purpose === "shipping_fee" && summary && summary.toCollect > 0 ? String(summary.toCollect) : "", paymentMethodId: cashierOrder ? "" : detail.paymentMethods[0]?.id || "" });
    setFormOpen(true); setError(""); setFieldIssues([]); setSubmittedAmount(null);
  }, [openRequest?.key, detail, loading, busy, uploading, reviewOnly, canSubmit]);

  useEffect(() => {
    if (formOpen) {
      formRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
      fieldRefs.current.amount?.focus({ preventScroll: true });
    }
  }, [formOpen]);
  useEffect(() => {
    if (submittedAmount !== null) submittedRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
  }, [submittedAmount]);

  let draftAllocation: { purpose: string; shippingAmount: number; goodsAmount: number } | null = null;
  let allocationError = "";
  const selectedReceipt = draft.matchingPaymentId ? detail?.receiptCandidates?.find(payment => payment.id === draft.matchingPaymentId) : null;
  const paymentMethods = selectedReceipt ? [{ id: `existing-payment:${selectedReceipt.id}`, name: selectedReceipt.paymentMethodName || selectedReceipt.channel || "原收款", channel: selectedReceipt.channel, account: selectedReceipt.account }, ...(detail?.paymentMethods || [])] : detail?.paymentMethods || [];
  const draftMethod = paymentMethods.find(method => method.id === draft.paymentMethodId);
  const receiptCandidates = (detail?.receiptCandidates || []).filter(payment => Math.abs(Number(payment.amount) - Number(draft.amount)) < 0.005 && payment.channel === draftMethod?.channel && payment.account === draftMethod?.account);
  const matchingReceipt = selectedReceipt || (receiptCandidates.length === 1 ? receiptCandidates[0] : null);
  if (draft.matchingPaymentId && !selectedReceipt && !loading) allocationError = "原收款已变化或已关联凭证，请刷新后核对。";
  if (newShippingFlow && order && Number(draft.amount) > 0) {
    try { draftAllocation = selectedReceipt ? { purpose: draft.purpose, shippingAmount: Number(selectedReceipt.shippingAmount || 0), goodsAmount: Number(selectedReceipt.amount) - Number(selectedReceipt.shippingAmount || 0) } : paymentProofDraftAllocation(order, state.shipments, Number(draft.amount), draft.purpose, draft.claimId, matchingReceipt); }
    catch (cause) { allocationError = cause instanceof Error ? cause.message : "请核对付款金额与待收金额。"; }
  }

  const submit = () => {
    if (busy || uploading || lock.current || !canSubmit) return;
    const issues = validatePaymentProofDraft(draft, paymentMethods.map(method => method.id), allocationError);
    setError(""); setFieldIssues(issues);
    if (issues.length) { focusField(issues[0].field); return; }
    const amount = Number(draft.amount);
    void write("submit", { orderId, ...(draft.matchingPaymentId ? { matchingPaymentId: draft.matchingPaymentId } : {}), ...(draft.claimId ? { claimId: draft.claimId, expectedVersion: draft.expectedVersion } : {}), amount, ...(newShippingFlow ? { purpose: draft.purpose, shippingAmount: draftAllocation?.shippingAmount ?? 0 } : {}), time: draft.time, paymentMethodId: draft.paymentMethodId, externalTransactionNo: draft.externalTransactionNo, notes: draft.notes, evidenceIds: draft.attachments.map(attachment => attachment.id) });
  };
  const focusField = (field: PaymentProofDraftField) => {
    const element = fieldRefs.current[field];
    element?.scrollIntoView({ behavior: "auto", block: "center" });
    element?.focus({ preventScroll: true });
  };
  const changeDraft = (patch: Partial<Draft>, field?: PaymentProofDraftField) => {
    setDraft(current => ({ ...current, ...patch })); setError("");
    if (field) setFieldIssues(current => current.filter(issue => issue.field !== field));
  };
  const fieldError = (field: PaymentProofDraftField) => fieldIssues.find(issue => issue.field === field)?.message;
  const fieldErrorId = (field: PaymentProofDraftField) => `${fieldId}-${field}-error`;
  const review = (claim: PaymentProofClaim, decision: "approve" | "reject") => {
    if (!canReview || !detail) return setError("请进入财务模块核验付款凭证。");
    const choice = paymentProofReviewChoice(claim, detail.eligiblePayments, reviewChoice[claim.id]);
    const selected = choice.value; const reason = reasons[claim.id]?.trim();
    if (decision === "approve" && !selected) return setError(choice.mode === "unavailable" ? "原收款流水已变化，请刷新凭证后重新核对。" : "找到多笔同金额、同账户流水，请选择这张凭证对应的一笔。");
    if (decision === "reject" && !reason) return setError("请填写驳回原因，方便订单负责人补充正确凭证。");
    void write("review", { orderId, claimId: claim.id, expectedVersion: claim.version, reviewToken: detail?.reviewToken, decision, reason: reason || "", ...(decision === "approve" && selected !== "new" ? { existingPaymentId: selected } : {}) });
  };

  if (presentation === "cashier" && !loading && detail && !formOpen && !error && submittedAmount === null) return null;

  return <section aria-label="订单付款凭证" aria-busy={loading || busy || uploading} className={presentation === "cashier" ? "min-w-0 space-y-3 border-t pt-4" : "min-w-0 space-y-3"}>
    {presentation !== "cashier" && <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-sm font-semibold sm:text-base">{presentation === "finance" ? "付款凭证与财务核验" : "付款凭证"}</h3>{(!canReview || detail?.claims.some(claim => claim.status === "pending")) && <p className="mt-1 text-xs leading-5 text-muted-foreground">{canReview ? "请核对凭证金额和实际到账，再点“核验通过”。同一笔收款无需补录。" : "凭证和核验结果可在此查看，核验操作在财务模块完成。"}</p>}</div><Button type="button" variant="ghost" className="min-h-[44px]" disabled={busy || uploading || loading || formOpen} onClick={() => { setError(""); void load(); }} aria-label="刷新付款凭证"><RefreshCw className="size-4" /></Button></div>}
    {(!formOpen || !canSubmit || loading || privateOnly || reviewOnly) && error && <p role="alert" className="break-words rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{error}</p>}
    {submittedAmount !== null && <div ref={submittedRef}><PaymentProofSubmissionFeedback submittedAmount={submittedAmount} /></div>}
    {loading ? <p role="status" className="py-3 text-sm text-muted-foreground">正在加载付款凭证…</p> : privateOnly ? <p className="text-sm leading-6 text-muted-foreground">付款图片仅由当前订单负责人、管理员及有财务核验权限的人员查看。</p> : !detail ? <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>重新加载</Button> : <>
      {presentation !== "cashier" && <><div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 px-4 py-3 text-xs leading-5 text-muted-foreground sm:grid-cols-3">
        <span>核验净收（已扣退款）<strong className="block text-base tabular-nums text-foreground">{currency(detail.summary.verifiedAmount)}</strong></span>
        <span>凭证待核验<strong className="block text-base tabular-nums text-foreground">{currency(detail.summary.pendingProofAmount)}</strong></span>
        <span className="col-span-2 sm:col-span-1">未覆盖的应收款<strong className="block text-base tabular-nums text-foreground">{currency(detail.summary.creditAmount)}</strong></span>
      </div>
      {detail.claims.length === 0 && <p className="text-sm text-muted-foreground">尚未上传付款凭证。可先发货，未确认到账的部分自动记为赊销。完成订单前需补齐凭证并核验结清。</p>}
      {presentation === "finance" && !!supplements?.size && <p className="text-sm text-muted-foreground">补传凭证已合并到对应收款流水，仅入账一次。</p>}
      <div className="space-y-3">{detail.claims.map(claim => {
        if (presentation === "finance" && claim.paymentId && supplements?.get(claim.paymentId) === claim) return null;
        const choice = paymentProofReviewChoice(claim, detail.eligiblePayments, reviewChoice[claim.id]);
        const eligible = choice.eligible;
        return <article key={claim.id} className="min-w-0 space-y-3 rounded-lg border p-4">
          <PaymentProofClaimHeader claim={claim} finance={presentation === "finance"}
            receipts={canReview ? detail.linkableProofPayments : undefined} />
          {typeof claim.shippingAmount === "number" && <p className="text-xs text-muted-foreground">其中运费 {currency(claim.shippingAmount)} · 商品及包装 {currency(claim.amount - claim.shippingAmount)}</p>}
          {claim.notes && <p className="break-words text-sm">{claim.notes}</p>}
          <NewCustomerEvidenceGallery payment orderId={orderId} attachments={claim.evidenceAttachments || []} />
          {claim.status === "rejected" && <p className="break-words text-sm text-destructive">驳回原因：{claim.rejectionReason || "请联系财务核对"}</p>}
          {claim.reviewedBy && <p className="text-xs text-muted-foreground">核验人：{claim.reviewedBy} · {String(claim.reviewedAt || "").replace("T", " ")}</p>}
          {claim.status === "rejected" && canSubmit && <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy || uploading} onClick={() => { setDraft(rejectedPaymentProofDraft(claim)); setFormOpen(true); setError(""); setFieldIssues([]); setSubmittedAmount(null); }}>补充正确凭证并重提</Button>}
          {claim.status === "pending" && canReview && <div className="space-y-3 border-t pt-3">
            {choice.mode === "new" && <p className="rounded-md bg-muted/40 p-3 text-sm leading-6"><strong className="block font-medium">核验通过后自动生成收款流水</strong><span className="text-muted-foreground">本笔尚无对应流水，核验后确认到账 {currency(claim.amount)}。</span></p>}
            {choice.mode === "existing" && <div className="rounded-md bg-muted/40 p-3 text-sm leading-6"><p className="font-medium">已匹配现有收款，核验后不会重复入账</p><p className="break-words text-xs text-muted-foreground">{String(eligible[0].time).replace("T", " ")} · {currency(eligible[0].amount)} · {eligible[0].externalTransactionNo || eligible[0].id} · {eligible[0].verificationStatus === "pending" ? "待核验" : "已核验"}</p></div>}
            {choice.mode === "unavailable" && <p role="alert" className="text-sm text-destructive">原收款流水已变化，请刷新凭证后重新核对。</p>}
            {choice.mode === "choose" && <label className="grid gap-1.5 text-sm"><span>找到多笔同金额流水，请选择对应的一笔</span><select aria-label={`核验流水 ${claim.id}`} value={choice.value} disabled={busy || uploading || Boolean(draft.matchingPaymentId)} className="fishroom-control min-h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm" onChange={event => setReviewChoice(current => ({ ...current, [claim.id]: event.target.value }))}><option value="">请选择对应流水</option>{eligible.map(payment => <option key={payment.id} value={payment.id}>{payment.time} · {currency(payment.amount)} · {payment.externalTransactionNo || payment.id} · {payment.verificationStatus === "pending" ? "待核验" : "已核验"}</option>)}</select><span className="text-xs text-muted-foreground">关联原流水，避免同一笔到账重复计收。</span></label>}
            <label className="grid gap-1.5 text-sm"><span>核验说明 <span className="text-xs text-muted-foreground">驳回时必填</span></span><Textarea aria-label={`核验说明 ${claim.id}`} rows={2} disabled={busy} value={reasons[claim.id] || ""} onChange={event => setReasons(current => ({ ...current, [claim.id]: event.target.value }))} placeholder="驳回时请填写原因，便于负责人补充正确凭证" /></label>
            <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy || uploading} onClick={() => review(claim, "reject")}><X className="size-4" />驳回凭证</Button><Button type="button" className="min-h-11" disabled={busy || uploading || choice.mode === "unavailable" || (choice.mode === "choose" && !choice.value)} onClick={() => review(claim, "approve")}><FileCheck2 className="size-4" />核验通过</Button></div>
          </div>}
        </article>;
      })}</div></>}
      {presentation !== "cashier" && canSubmit && !formOpen && <Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setDraft(current => current.claimId ? { ...blankDraft(), paymentMethodId: cashierOrder ? "" : detail.paymentMethods[0]?.id || "" } : { ...current, paymentMethodId: current.paymentMethodId || (cashierOrder ? "" : detail.paymentMethods[0]?.id || "") }); setFormOpen(true); setError(""); setFieldIssues([]); setSubmittedAmount(null); }}><Plus className="size-4" />上传本次付款凭证</Button>}
      {formOpen && canSubmit && <div ref={formRef} className="order-receipt-editor space-y-4 rounded-lg border bg-card p-4">
        <h4 className="text-sm font-semibold">{draft.matchingPaymentId ? "补传已登记收款的付款凭证" : draft.claimId ? "补充凭证并重新提交" : draft.purpose === "shipping_fee" ? "登记运费收款" : "登记本次付款"}</h4>
        {draft.matchingPaymentId && <p className="text-sm leading-6 text-muted-foreground">补传图片后由财务核验。原收款金额和账户不变，不会重复入账。</p>}
        {newShippingFlow && draft.purpose === "shipping_fee" && <p className="text-sm text-muted-foreground">本笔为历史运费收款，保留原收款用途。</p>}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1.5 text-sm">本次付款金额（元，必填）<Input amount ref={element => { fieldRefs.current.amount = element; }} aria-label="本次付款金额" required aria-invalid={Boolean(fieldError("amount"))} aria-describedby={fieldError("amount") ? fieldErrorId("amount") : undefined} aria-errormessage={fieldError("amount") ? fieldErrorId("amount") : undefined} type="number" min="0.01" max="100000000" step="0.01" className="min-h-11" disabled={busy || uploading || Boolean(draft.matchingPaymentId)} value={draft.amount} onChange={event => changeDraft({ amount: event.target.value }, "amount")} />{fieldError("amount") && <span id={fieldErrorId("amount")} className="text-xs text-destructive">{fieldError("amount")}</span>}</label>
          <label className="grid min-w-0 gap-1.5 text-sm">{draft.matchingPaymentId ? "原收款时间" : "付款时间（必填）"}<Input ref={element => { fieldRefs.current.time = element; }} aria-label="付款时间" required aria-invalid={Boolean(fieldError("time"))} aria-describedby={fieldError("time") ? fieldErrorId("time") : undefined} aria-errormessage={fieldError("time") ? fieldErrorId("time") : undefined} type={draft.matchingPaymentId ? "text" : "datetime-local"} className="min-h-11 min-w-0" disabled={busy || uploading || Boolean(draft.matchingPaymentId)} value={draft.matchingPaymentId ? draft.time.replace("T", " ") || "原流水未记录" : draft.time} onChange={event => changeDraft({ time: event.target.value }, "time")} />{fieldError("time") && <span id={fieldErrorId("time")} className="text-xs text-destructive">{fieldError("time")}</span>}</label>
          <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">付款方式与收款账户（必填）<select ref={element => { fieldRefs.current.paymentMethodId = element; }} aria-label="付款方式与收款账户" required aria-invalid={Boolean(fieldError("paymentMethodId"))} aria-describedby={fieldError("paymentMethodId") ? fieldErrorId("paymentMethodId") : undefined} aria-errormessage={fieldError("paymentMethodId") ? fieldErrorId("paymentMethodId") : undefined} disabled={busy || uploading || Boolean(draft.matchingPaymentId)} className="fishroom-control min-h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm" value={draft.paymentMethodId} onChange={event => changeDraft({ paymentMethodId: event.target.value }, "paymentMethodId")}><option value="">请选择付款方式</option>{paymentMethods.map(method => <option key={method.id} value={method.id}>{method.name} · {method.account}</option>)}</select>{fieldError("paymentMethodId") && <span id={fieldErrorId("paymentMethodId")} className="text-xs text-destructive">{fieldError("paymentMethodId")}</span>}</label>
          <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">外部流水号（选填）<Input aria-label="付款流水号" disabled={busy || uploading || Boolean(draft.matchingPaymentId)} value={draft.externalTransactionNo} onChange={event => changeDraft({ externalTransactionNo: event.target.value })} /></label>
          <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">备注（选填）<Textarea aria-label="付款备注" rows={2} disabled={busy || uploading} value={draft.notes} onChange={event => changeDraft({ notes: event.target.value })} /></label>
        </div>
        {newShippingFlow && <p className="text-xs leading-5 text-muted-foreground">{draft.purpose === "shipping_fee" ? "本笔全部登记为运费，不计商品提成。" : "订单收款先覆盖商品及包装，剩余部分计入运费。"} {draftAllocation && `本次：商品及包装 ${currency(draftAllocation.goodsAmount)}，运费 ${currency(draftAllocation.shippingAmount)}。`}</p>}
        {matchingReceipt && newShippingFlow && <p className="text-xs leading-5 text-muted-foreground">已有一笔相同金额、账户的收款；这次补充凭证后，由财务关联原流水核验，不再重复入账。</p>}
        {allocationError && !fieldError("amount") && <p role="alert" className="text-sm text-destructive">{allocationError}</p>}
        {draft.claimId && <p className="text-xs text-muted-foreground">请重新上传正确的图片，原被驳回的凭证保留在审核记录中。</p>}
        <div ref={element => { fieldRefs.current.attachments = element; }} tabIndex={-1} role="group" aria-label="付款图片凭证（必填）" aria-invalid={Boolean(fieldError("attachments"))} aria-describedby={fieldError("attachments") ? fieldErrorId("attachments") : undefined} className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4">
          <NewCustomerEvidenceUploader key={`${orderId}:${draft.claimId || draft.matchingPaymentId || "new"}`} payment orderId={orderId} attachments={draft.attachments} disabled={busy} onBusyChange={onBusyChange} onChange={attachments => changeDraft({ attachments }, "attachments")} />
          {fieldError("attachments") && <p id={fieldErrorId("attachments")} className="mt-2 text-sm text-destructive">{fieldError("attachments")}</p>}
        </div>
        <PaymentProofSubmissionFeedback issues={fieldIssues} error={error} onFocusField={focusField} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" className="min-h-[44px]" disabled={busy || uploading} onClick={() => { setFormOpen(false); setError(""); setFieldIssues([]); }}>取消填写</Button><Button type="button" className="min-h-[44px]" disabled={busy || uploading} onClick={submit}>{busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Check className="size-4" />}{busy ? "正在提交…" : draft.claimId ? "重新提交凭证" : draft.matchingPaymentId ? "提交补传凭证" : "登记收款"}</Button></div>
      </div>}
      {!canSubmit && !reviewOnly && <p className="text-xs leading-5 text-muted-foreground">由当前订单负责人上传付款凭证。负责人转交未确认前，仍由原负责人提交。</p>}
    </>}
  </section>;
}

export function PaymentProofSubmissionFeedback({ issues = [], error = "", submittedAmount = null, onFocusField }: {
  issues?: PaymentProofDraftIssue[]; error?: string; submittedAmount?: number | null;
  onFocusField?: (field: PaymentProofDraftField) => void;
}) {
  if (submittedAmount !== null) return <p role="status" aria-live="polite" className="rounded-md border px-3 py-3 text-sm">已提交 {currency(submittedAmount)}，等待财务核验。</p>;
  if (!error && !issues.length) return null;
  return <div role="alert" className="space-y-1 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
    <p className="font-medium">本次付款尚未提交</p>
    {error && <p className="break-words">{error}</p>}
    {issues.length > 0 && <ul className="space-y-1">{issues.map(issue => <li key={issue.field}><button type="button" className="min-h-9 text-left underline underline-offset-2" onClick={() => onFocusField?.(issue.field)}>{issue.message}</button></li>)}</ul>}
  </div>;
}
