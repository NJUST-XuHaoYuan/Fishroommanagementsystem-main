import { isReceiptProofImageUrl, receiptPaymentProofState } from "../../../server/order-completion-finance.mjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  configuredPaymentMethod,
  configuredPaymentMethods,
  PAYMENT_CHANNEL_OPTIONS,
  PaymentChannel,
  PaymentMethodSetting,
  PaymentRecord,
  PaymentType,
  paymentChannelLabel,
  uid,
  useStore,
} from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, normalizeNewCustomerEvidence, type NewCustomerEvidenceAttachment } from "../utils/newCustomerEvidence";
import { financeNavigationViewerKey, resolveFinanceOrderNavigation, type FinanceOrderOpenRequest } from "../utils/financeOrderNavigation";
import { OrderPaymentProofPanel } from "./OrderPaymentProofPanel";
import { NewCustomerEvidenceGallery } from "./NewCustomerEvidence";
import { PaymentCorrectionDialog, PaymentCorrectionHistory } from "./PaymentCorrectionDialog";
import { paymentCorrectionAction, type CorrectablePayment, type PaymentCorrection } from "../utils/paymentCorrection";
import { PaymentProofQueue } from "./PaymentProofQueue";
import { linkedReceiptSupplements, type PaymentProofDetail } from "../utils/orderPaymentProof";
import { paymentProofReviewChoice } from "../utils/paymentProofReviewChoice";
import { getRegisteredOrderCashSummary } from "../utils/shippingSettlement";
import { uploadOriginalMedia } from "../utils/media";
import {
  isPlatformOrderSource,
  isPlatformPaymentChannel,
  orderSourceBadgeClass,
  orderSourceLabel,
  platformOrderNoLabel,
} from "../utils/orderSources";
import { usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Textarea } from "./ui/textarea";
import { currentCommissionMonth } from "./PersonalCommissionDashboard";
import {
  ArrowDownLeft,
  ArrowUpRight,
  FileCheck2,
  FileSpreadsheet,
  History,
  Landmark,
  Link2,
  Loader2,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";

const PAYMENT_TYPES: PaymentType[] = ["deposit", "balance", "shipping_fee", "refund", "other"];
const PAYMENT_LABELS: Record<PaymentType, string> = {
  deposit: "定金",
  balance: "收款",
  shipping_fee: "运费补款",
  refund: "退款",
  other: "其他",
};

type FinancePayment = CorrectablePayment & {
  account?: string;
};

function ReceiptSupplement({ orderId, claim }: { orderId: string; claim: PaymentProofDetail["claims"][number] }) {
  return <div className="mt-2 space-y-1.5 break-words border-t pt-2 text-xs leading-5 text-muted-foreground">
    <p className="font-medium text-foreground">补传凭证 · 核验通过</p>
    <NewCustomerEvidenceGallery compact payment orderId={orderId} attachments={claim.evidenceAttachments} />
    <p>补传人 {claim.submittedBy} · {String(claim.submittedAt || "").replace("T", " ").slice(0, 16)}</p>
    {claim.reviewedBy && <p>核验人 {claim.reviewedBy} · {String(claim.reviewedAt || "").replace("T", " ").slice(0, 16)}</p>}
    {claim.externalTransactionNo && <p>凭证流水号 {claim.externalTransactionNo}</p>}
    {claim.notes && <p>{claim.notes}</p>}
  </div>;
}

type FinanceOrderItem = {
  stockItemId: string;
  fishCode: string;
  productName: string;
  size: string;
  origin: string;
  price: number;
  minReturnPrice: number;
  minReturnPriceExempt: boolean;
  inventoryRemoved: boolean;
};

type FinanceOrderRow = {
  id: string;
  siteId: string;
  orderNo: string;
  douyinOrderNo: string;
  platformOrderNo: string;
  date: string;
  orderStatus: string;
  source: string;
  paymentMethodId: string;
  paymentMethodName: string;
  paymentChannel: PaymentChannel | "";
  paymentAccount: string;
  paymentReference: string;
  customerName: string;
  contactPerson: string;
  logisticsStatus: string;
  financeStatus: string;
  receivable: number;
  itemSubtotal: number;
  discount: number;
  recordedDiscount?: number;
  goodsNetTotal: number;
  orderShippingFee: number;
  billableShippingFee: number;
  shippingFeeAdjustment: number;
  shippingFeeMode: "collect" | "prepaid" | "free";
  shippingDiscount: number;
  customerShippingFee: number;
  totalDiscount: number;
  packagingFee: number;
  damageRefundAdjustment: number;
  recordedDamageRefundAdjustment?: number;
  afterSalesRefundAdjustment?: number;
  calculatedReceivable: number;
  cancellationAdjustment: number;
  received: number;
  refunded: number;
  pendingReceived: number;
  pendingRefunded: number;
  pendingPaymentCount: number;
  balance: number;
  platformIncome: number;
  platformFees: number;
  netSettlement: number;
  settlementCount: number;
  commissionBase: number;
  minimumReturnTotal: number;
  commissionAmount: number;
  personalCommissionAmount: number;
  teamCommissionAmount: number;
  newCustomerCommissionAmount: number;
  commissionPolicyLabel: string;
  commissionEligible: boolean;
  commissionCarriedForward?: boolean;
  commissionReviewRequired?: boolean;
  commissionReviewMessage?: string;
  items: FinanceOrderItem[];
  payments: FinancePayment[];
  paymentCorrections?: PaymentCorrection[];
};

type FinanceTransaction = FinancePayment & {
  orderId: string;
  orderNo: string;
  customerName: string;
  contactPerson: string;
  source: string;
};

type ReconciliationRow = {
  externalOrderNo: string;
  internalOrderId: string;
  internalOrderNo: string;
  contactPerson: string;
  settlementTime: string;
  productName: string;
  settlementCount: number;
  orderTotal: number;
  incomeTotal: number;
  refundTotal: number;
  platformFees: number;
  settlementAmount: number;
  systemReceivable: number | null;
  difference: number | null;
  status: "未匹配" | "已匹配" | "有差异";
  formulaMatches: boolean;
};

type ImportBatch = {
  id: string;
  siteId: string;
  fileName: string;
  fileHash: string;
  importedAt: string;
  importedBy: string;
  rowCount: number;
  matchedCount: number;
  unmatchedCount: number;
  duplicateCount: number;
  totals: Record<string, number>;
};

type FinanceTransfer = {
  id: string;
  siteId: string;
  channel: PaymentChannel;
  sourceAccount: string;
  targetAccount: string;
  expectedAmount: number;
  actualAmount: number;
  difference: number;
  transferredAt: string;
  transactionNo: string;
  status: "pending" | "verified";
  importBatchIds: string[];
  proof: string[];
  notes: string;
  createdAt: string;
  createdBy: string;
  verifiedAt: string;
  verifiedBy: string;
};

type PaymentStatementCandidate = {
  orderId: string;
  orderNo: string;
  customerName: string;
  contactPerson: string;
  receivable: number;
  outstanding: number;
  score: number;
  reason: string;
};

type FinanceStatement = {
  id: string;
  siteId: string;
  batchId: string;
  paymentMethodId: string;
  paymentMethodName: string;
  channel: PaymentChannel | "";
  account: string;
  externalTransactionNo: string;
  occurredAt: string;
  amount: number;
  direction: "income" | "expense";
  payerName: string;
  notes: string;
  candidates: PaymentStatementCandidate[];
  matchStatus: "unmatched" | "matched" | "verified";
  matchReason: string;
  matchedOrderId: string;
  matchedOrderNo: string;
  matchedCustomerName: string;
  matchedContactPerson: string;
  matchMethod: "auto" | "owner" | "finance" | "";
  matchedAt: string;
  matchedBy: string;
  verifiedAt: string;
  verifiedBy: string;
};

type StatementImportBatch = {
  id: string;
  siteId: string;
  paymentMethodId: string;
  paymentMethodName: string;
  channel: PaymentChannel | "";
  account: string;
  fileName: string;
  importedAt: string;
  importedBy: string;
  rowCount: number;
  matchedCount: number;
  unmatchedCount: number;
  duplicateCount: number;
  totals: { income?: number; expense?: number };
};

type FinanceOverview = {
  summary: {
    receivable: number;
    actualInflow: number;
    refunded: number;
    platformFees: number;
    netSettlement: number;
    unreconciledOrders: number;
    commissionTotal: number;
    unmatchedSettlementCount: number;
    unmatchedStatementCount: number;
  };
  orders: FinanceOrderRow[];
  transactions: FinanceTransaction[];
  reconciliations: ReconciliationRow[];
  importBatches: ImportBatch[];
  transfers: FinanceTransfer[];
  statements: FinanceStatement[];
  statementImportBatches: StatementImportBatch[];
};

type StatementPreview = {
  rowCount: number;
  matchedCount: number;
  unmatchedCount: number;
  duplicateCount: number;
  totals: { income: number; expense: number };
  errors: { rowNumber: number; message: string }[];
  rows: Array<{
    rowNumber: number;
    externalTransactionNo: string;
    occurredAt: string;
    amount: number;
    direction: "income" | "expense";
    payerName: string;
    notes: string;
    duplicate: boolean;
    matchedOrderId: string;
    matchedOrderNo: string;
    matchReason: string;
    candidateCount: number;
  }>;
};

type PreviewRow = {
  rowNumber: number;
  externalOrderNo: string;
  settlementTime: string;
  productName: string;
  orderTotal: number;
  incomeTotal: number;
  refundTotal: number;
  platformFees: number;
  settlementAmount: number;
  matchedOrderId: string;
  matchedOrderNo: string;
  duplicate: boolean;
  formulaMatches: boolean;
};

type ImportPreview = {
  fileName: string;
  fileHash: string;
  rowCount: number;
  matchedCount: number;
  unmatchedCount: number;
  duplicateCount: number;
  formulaMismatchCount: number;
  duplicateFile: boolean;
  errors: { rowNumber: number; message: string }[];
  totals: {
    orderTotal: number;
    incomeTotal: number;
    refundTotal: number;
    platformFees: number;
    settlementAmount: number;
  };
  rows: PreviewRow[];
};

type PaymentDraft = {
  id: string;
  type: PaymentType;
  amount: number;
  time: string;
  paymentMethodId: string;
  paymentMethodName: string;
  channel: PaymentChannel | "";
  account: string;
  externalTransactionNo: string;
  proof: string[];
  notes: string;
};

type PaymentMethodOption = PaymentMethodSetting & { historical?: boolean };

function historicalFinancePaymentMethodId(scope: string): string {
  return `historical-finance-${scope}`;
}

function paymentMethodDisplayLabel(method: Pick<PaymentMethodSetting, "name" | "channel">): string {
  const channelLabel = paymentChannelLabel(method.channel);
  return method.name === channelLabel ? method.name : `${method.name} · ${channelLabel}`;
}

type TransferDraft = {
  id: string;
  channel: PaymentChannel | "";
  sourceAccount: string;
  targetAccount: string;
  expectedAmount: number;
  actualAmount: number;
  transferredAt: string;
  transactionNo: string;
  importBatchIds: string[];
  proof: string[];
  notes: string;
};

function money(value: number) {
  return `¥${Number(value || 0).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function adjustmentMoney(value: number) {
  if (value > 0.005) return `+${money(value)}`;
  if (value < -0.005) return `−${money(Math.abs(value))}`;
  return money(0);
}

function localDatetimeValue() {
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
  return now.toISOString().slice(0, 16);
}

function displayDatetime(value: string) {
  if (!value) return "—";
  return value.replace("T", " ").slice(0, 16);
}

function financeStatusClass(status: string) {
  if (status === "已核销") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "有差异" || status === "待退款") return "border-rose-200 bg-rose-50 text-rose-700";
  if (status === "待核对") return "border-violet-200 bg-violet-50 text-violet-700";
  if (status === "部分收款") return "border-sky-200 bg-sky-50 text-sky-700";
  if (status === "已取消") return "border-slate-200 bg-slate-50 text-slate-500";
  return "border-amber-200 bg-amber-50 text-amber-700";
}

function reconciliationStatusClass(status: ReconciliationRow["status"]) {
  if (status === "已匹配") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "有差异") return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-rose-200 bg-rose-50 text-rose-700";
}

function statementStatusLabel(status: FinanceStatement["matchStatus"]) {
  if (status === "verified") return "已核销";
  if (status === "matched") return "待核销";
  return "待认领";
}

function statementStatusClass(status: FinanceStatement["matchStatus"]) {
  if (status === "verified") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "matched") return "border-sky-200 bg-sky-50 text-sky-700";
  return "border-amber-200 bg-amber-50 text-amber-700";
}

async function requestJson(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...authJsonHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) {
    throw new Error(result.error || `HTTP ${response.status}`);
  }
  return result;
}

async function readCsvFileText(file: File) {
  const buffer = await file.arrayBuffer();
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  const replacementCount = (utf8.match(/\uFFFD/g) ?? []).length;
  if (replacementCount === 0) return utf8;
  try {
    const gb18030 = new TextDecoder("gb18030").decode(buffer);
    return (gb18030.match(/\uFFFD/g) ?? []).length < replacementCount ? gb18030 : utf8;
  } catch {
    return utf8;
  }
}

function LoadingRows() {
  return (
    <div className="divide-y rounded-lg border bg-card" aria-label="财务数据加载中">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="grid grid-cols-[1.2fr_1fr_1fr] gap-4 px-4 py-3">
          <div className="h-4 animate-pulse rounded bg-muted" />
          <div className="h-4 animate-pulse rounded bg-muted" />
          <div className="h-4 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

function ProofUploader({
  images,
  onChange,
  disabled = false,
  onUploadingChange,
}: {
  images: string[];
  onChange: (images: string[]) => void;
  disabled?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const handleFiles = async (files: FileList) => {
    if (uploading || disabled) return;
    setUploading(true); onUploadingChange?.(true);
    const uploaded: string[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      try {
        uploaded.push(await uploadOriginalMedia(file));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "凭证上传失败");
      }
    }
    onChange([...images, ...uploaded]);
    setUploading(false); onUploadingChange?.(false);
    if (uploaded.length > 0) toast.success(`已上传 ${uploaded.length} 张凭证`);
  };

  return (
    <div className="flex flex-wrap items-start gap-2">
      {images.map((image, index) => (
        <div key={`${image}-${index}`} className="group relative">
          <MediaPreviewTrigger src={image} mediaType="image" title={`资金凭证 ${index + 1}`}
            filename={`资金凭证-${index + 1}.jpg`} ariaLabel={`预览资金凭证 ${index + 1}`}
            className="block size-14 overflow-hidden rounded-md border">
            <ImageWithFallback src={image} alt={`资金凭证 ${index + 1}`} className="size-full object-cover" />
          </MediaPreviewTrigger>
          <button
            type="button"
            onClick={() => onChange(images.filter((_, itemIndex) => itemIndex !== index))}
            className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-red-600 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
            aria-label="删除凭证"
            disabled={disabled || uploading}
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-14 border-dashed"
        disabled={disabled || uploading}
        onClick={() => inputRef.current?.click()}
        title="上传资金凭证"
      >
        {uploading ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        disabled={disabled || uploading}
        className="hidden"
        onChange={(event) => { if (event.target.files) void handleFiles(event.target.files); event.target.value = ""; }}
      />
    </div>
  );
}

function OrderFinanceDialog({
  order,
  open,
  onOpenChange,
  onRefresh,
  onOpenOrder,
}: {
  order: FinanceOrderRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  onOpenOrder?: (orderId: string, siteId?: string) => void;
}) {
  const { state } = useStore();
  const permission = usePermission("finance");
  const [paymentFormOpen, setPaymentFormOpen] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentProofUploading, setPaymentProofUploading] = useState(false);
  const [verifyingPaymentId, setVerifyingPaymentId] = useState("");
  const [proofDetail, setProofDetail] = useState<PaymentProofDetail | null>(null);
  const [proofRefreshKey, setProofRefreshKey] = useState(0);
  const [correctingPayment, setCorrectingPayment] = useState<FinancePayment | null>(null);
  const [refundEvidenceAttempt, setRefundEvidenceAttempt] = useState(0);
  const [refundEvidenceState, setRefundEvidenceState] = useState<{
    context: string;
    attachments: Record<string, NewCustomerEvidenceAttachment[]>;
    error: string;
  } | null>(null);
  const refundEvidenceContext = JSON.stringify([order?.id, financeNavigationViewerKey(state.user), captureNewCustomerSession()?.key, open]);
  const refundEvidenceContextRef = useRef(refundEvidenceContext);
  refundEvidenceContextRef.current = refundEvidenceContext;
  const refundEvidenceViewerRef = useRef(state.user);
  refundEvidenceViewerRef.current = state.user;
  const refundEvidence = refundEvidenceState?.context === refundEvidenceContext ? refundEvidenceState : null;
  const refundPaymentsKey = JSON.stringify(order?.payments.filter(payment => payment.type === "refund").map(payment => [payment.id, payment.verificationStatus]));
  const hasRefundPayments = Boolean(order?.payments.some(payment => payment.type === "refund"));
  const proofPanelRef = useRef<HTMLDivElement>(null);
  const supplements = linkedReceiptSupplements(order?.payments || [], order && proofDetail?.orderId === order.id ? proofDetail.claims : []);
  const pendingProofCount = proofDetail?.claims.filter(claim => claim.status === "pending").length || 0;
  const hasPendingProofForPayment = (payment: FinancePayment) => Boolean(proofDetail?.claims.some(claim => claim.status === "pending" && paymentProofReviewChoice(claim, [payment]).eligible.length > 0));
  const receiptProofState = (payment: FinancePayment) => receiptPaymentProofState({ paymentClaims: proofDetail?.claims || [] }, payment);
  const missingProofCount = proofDetail && order ? order.payments.filter(payment => receiptProofState(payment) === "missing").length : 0;
  const focusPaymentProofs = () => {
    proofPanelRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
    proofPanelRef.current?.focus({ preventScroll: true });
  };
  const registeredCash = order && proofDetail?.orderId === order.id
    ? getRegisteredOrderCashSummary({ payments: order.payments, paymentClaims: proofDetail.claims }) : null;
  const manualReceiptLimit = registeredCash && proofDetail
    ? Math.max(0, Math.round((proofDetail.summary.amountDue - registeredCash.netRecorded) * 100) / 100) : null;
  const [draft, setDraft] = useState<PaymentDraft>({
    id: "",
    type: "balance",
    amount: 0,
    time: localDatetimeValue(),
    paymentMethodId: "",
    paymentMethodName: "",
    channel: "",
    account: "",
    externalTransactionNo: "",
    proof: [],
    notes: "",
  });
  const receiptAmountExceedsLimit = draft.type !== "refund" && manualReceiptLimit !== null && draft.amount - manualReceiptLimit > 0.005;
  const receiptLimitMessage = manualReceiptLimit === null ? "" : `本单最多还能登记 ${money(manualReceiptLimit)}。待核验凭证已计入登记金额，请勿重复补录；已有收款缺图时，请补传原收款的凭证。`;

  useEffect(() => {
    setPaymentFormOpen(false);
    setCorrectingPayment(null);
    setProofDetail(null);
  }, [open, order?.id, state.user?.username]);

  useEffect(() => {
    setRefundEvidenceState(null);
    if (!open || !order || !hasRefundPayments || !permission.canUpdate) return;
    const orderId = order.id;
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    const current = () => !controller.signal.aborted && refundEvidenceContextRef.current === refundEvidenceContext &&
      isNewCustomerSessionCurrent(session, refundEvidenceViewerRef.current);
    void requestJson(`/api/orders/shipping-settlement?orderId=${encodeURIComponent(orderId)}`, { signal: controller.signal, cache: "no-store" })
      .then(result => {
        if (!current()) return;
        if (result.orderId !== orderId || !Array.isArray(result.refunds)) throw new Error("退款凭证信息不完整，请重试。");
        const attachments: Record<string, NewCustomerEvidenceAttachment[]> = {};
        for (const refund of result.refunds) {
          if (refund?.type === "refund" && typeof refund.id === "string") attachments[refund.id] = normalizeNewCustomerEvidence(refund.evidenceAttachments);
        }
        setRefundEvidenceState({ context: refundEvidenceContext, attachments, error: "" });
      }).catch(cause => {
        if (current()) setRefundEvidenceState({ context: refundEvidenceContext, attachments: {}, error: cause instanceof Error ? cause.message : "退款凭证加载失败，请重试。" });
      });
    return () => controller.abort();
  }, [open, order?.id, hasRefundPayments, permission.canUpdate, refundEvidenceContext, refundPaymentsKey, refundEvidenceAttempt]);

  const availablePaymentMethods = configuredPaymentMethods(state.systemSettings);
  const orderPaymentAccount = String(order?.paymentAccount ?? "").trim();
  const orderPaymentMethod: PaymentMethodOption | null = order?.paymentChannel && orderPaymentAccount
    ? {
        id: order.paymentMethodId || historicalFinancePaymentMethodId(`order-${order.id}`),
        name: order.paymentMethodName || paymentChannelLabel(order.paymentChannel),
        channel: order.paymentChannel,
        account: orderPaymentAccount,
        enabled: Boolean(order.paymentMethodId && availablePaymentMethods.some((method) => method.id === order.paymentMethodId)),
        historical: !order.paymentMethodId || !availablePaymentMethods.some((method) => method.id === order.paymentMethodId),
      }
    : null;
  const paymentMethodOptions = useMemo<PaymentMethodOption[]>(() => {
    if (!draft.paymentMethodId || !draft.channel || !draft.account) return availablePaymentMethods;
    const existingIndex = availablePaymentMethods.findIndex((method) => method.id === draft.paymentMethodId);
    const snapshot: PaymentMethodOption = {
      id: draft.paymentMethodId,
      name: draft.paymentMethodName || paymentChannelLabel(draft.channel),
      channel: draft.channel,
      account: draft.account,
      enabled: existingIndex >= 0,
      historical: draft.paymentMethodId.startsWith("historical-finance-") || existingIndex < 0,
    };
    if (existingIndex < 0) return [snapshot, ...availablePaymentMethods];
    return availablePaymentMethods.map((method, index) => index === existingIndex ? snapshot : method);
  }, [availablePaymentMethods, draft.account, draft.channel, draft.paymentMethodId, draft.paymentMethodName]);

  const defaultPaymentMethod = () =>
    orderPaymentMethod ?? configuredPaymentMethod(state.systemSettings, order?.paymentMethodId || order?.paymentChannel) ?? availablePaymentMethods[0] ?? null;

  const resetPaymentForm = () => {
    const paymentMethod = defaultPaymentMethod();
    setDraft({
      id: "",
      type: "balance",
      amount: 0,
      time: localDatetimeValue(),
      paymentMethodId: paymentMethod?.id ?? "",
      paymentMethodName: paymentMethod?.name ?? "",
      channel: paymentMethod?.channel ?? "",
      account: paymentMethod?.account ?? "",
      externalTransactionNo: "",
      proof: [],
      notes: "",
    });
    setPaymentFormOpen(false);
  };

  const startAddPayment = () => {
    if (!permission.requirePermission("create")) return;
    const paymentMethod = defaultPaymentMethod();
    setDraft({
      id: "",
      type: "balance",
      amount: 0,
      time: localDatetimeValue(),
      paymentMethodId: paymentMethod?.id ?? "",
      paymentMethodName: paymentMethod?.name ?? "",
      channel: paymentMethod?.channel ?? "",
      account: paymentMethod?.account ?? "",
      externalTransactionNo: "",
      proof: [],
      notes: "",
    });
    setPaymentFormOpen(true);
  };

  const savePayment = async () => {
    if (!order || savingPayment || paymentProofUploading) return;
    const action = "add";
    if (!permission.requirePermission("create")) return;
    if (!Number.isFinite(draft.amount) || draft.amount <= 0) {
      toast.error("请输入有效的资金金额");
      return;
    }
    if (receiptAmountExceedsLimit) return toast.error(receiptLimitMessage);
    if (!draft.paymentMethodId || !draft.channel) return toast.error("请选择付款方式");
    if (!draft.account.trim()) return toast.error("请填写资金账户");
    if (draft.type !== "refund" && !draft.proof.some(isReceiptProofImageUrl)) return toast.error("登记收款必须上传至少一张付款图片凭证");
    if (!confirmWrite("新增", `保存订单 ${order.orderNo} 的${PAYMENT_LABELS[draft.type]}记录。`)) return;
    setSavingPayment(true);
    try {
      await requestJson("/api/orders/payment", {
        method: "POST",
        body: JSON.stringify({
          orderId: order.id,
          action,
          payment: {
            ...draft,
            paymentMethodId: draft.paymentMethodId.startsWith("historical-finance-") ? "" : draft.paymentMethodId,
            id: uid(),
            amount: Number(draft.amount),
          },
        }),
      });
      resetPaymentForm();
      await onRefresh();
      toast.success("资金流水已保存，等待财务核销");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "资金流水保存失败");
    } finally {
      setSavingPayment(false);
    }
  };

  const verifyPayment = async (payment: FinancePayment) => {
    if (!order || verifyingPaymentId || !permission.requirePermission("update")) return;
    if (receiptProofState(payment) === "missing") return toast.error("该收款缺少付款图片，请先由订单负责人补传，再核验");
    const path = payment.type === "refund"
      ? payment.refundMethod === "platform" ? "平台退款冲减" : "退款账户出账"
      : "收款到账";
    if (!confirmWrite("核销", `确认订单 ${order.orderNo} 的${path} ${money(payment.amount)} 已真实发生。`)) return;
    setVerifyingPaymentId(payment.id);
    try {
      await requestJson("/api/orders/payment", {
        method: "POST",
        body: JSON.stringify({ orderId: order.id, action: "verify", paymentId: payment.id }),
      });
      await onRefresh();
      toast.success("资金记录已核销");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "资金记录核销失败");
    } finally {
      setVerifyingPaymentId("");
    }
  };

  const unlinkStatementPayment = async (payment: FinancePayment) => {
    if (!payment.statementId || payment.verificationStatus !== "pending" || !permission.requirePermission("update")) return;
    if (!confirmWrite("解除关联", `解除流水 ${payment.externalTransactionNo || payment.statementId} 与订单 ${order?.orderNo ?? ""} 的关联。`)) return;
    try {
      await requestJson("/api/finance/statements/link", {
        method: "POST",
        body: JSON.stringify({ action: "unlink", statementId: payment.statementId }),
      });
      await onRefresh();
      toast.success("已解除流水关联，可重新匹配订单");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "解除流水关联失败");
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!savingPayment && !paymentProofUploading) onOpenChange(next); }}>
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={event => { if (proofPanelRef.current) { event.preventDefault(); proofPanelRef.current.focus({ preventScroll: true }); } }}
        className="h-[92dvh] max-h-[92dvh] gap-0 overflow-hidden p-0 sm:w-[96vw] sm:max-w-[1440px]"
      >
        <DialogHeader className="border-b px-4 py-3 pr-12 sm:px-6 sm:pr-14">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base sm:text-lg">
            <span>{order?.orderNo ?? "订单财务"}</span>
            {order && <Badge variant="outline" className={orderSourceBadgeClass(order.source)}>{orderSourceLabel(order.source)}</Badge>}
            {order && <Badge variant="outline" className={financeStatusClass(order.financeStatus)}>{order.financeStatus}</Badge>}
          </DialogTitle>
          {order && (
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground sm:text-sm">
              <span>客户：<strong className="font-medium text-foreground">{order.customerName}</strong></span>
              <span>下单日期：<strong className="font-medium text-foreground">{order.date || "—"}</strong></span>
              <span>订单负责人：<strong className="font-medium text-foreground">{order.contactPerson || "—"}</strong></span>
              <span>物流：<strong className="font-medium text-foreground">{order.logisticsStatus}</strong></span>
              <span>付款申报：<strong className="font-medium text-foreground">{order.paymentMethodName || (order.paymentChannel ? paymentChannelLabel(order.paymentChannel) : "未登记")} · {order.paymentAccount || "未登记账户"}</strong></span>
              {order.platformOrderNo && <span>{platformOrderNoLabel(order.source)}：<strong className="font-medium text-foreground">{order.platformOrderNo}</strong></span>}
            </div>
          )}
        </DialogHeader>
        {order && (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
            <div className="grid shrink-0 grid-cols-2 border-b bg-muted/40 lg:grid-cols-4">
              {[
                [order.afterSalesRefundAdjustment ? "退款后应收" : "订单应收", money(order.receivable)],
                ["已收", money(order.received)],
                ["已退", money(order.refunded)],
                ["余额", money(order.balance)],
              ].map(([label, value]) => (
                <div key={label} className="border-b px-4 py-3 even:border-l lg:border-b-0 lg:border-l lg:first:border-l-0">
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="mt-0.5 break-all text-base font-semibold tabular-nums sm:text-lg">{value}</div>
                </div>
              ))}
            </div>

            <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(390px,0.65fr)]">
              <div className="min-w-0 lg:overflow-y-auto">
                <div ref={proofPanelRef} tabIndex={-1} aria-label="待核验付款凭证" className="border-b px-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-[-2px] sm:px-6"><OrderPaymentProofPanel key={`finance-proof:${order.id}:${state.user?.username}:${proofRefreshKey}`} orderId={order.id} presentation="finance" reviewOnly supplements={supplements} onDetailChange={setProofDetail} onApplied={() => onRefresh()} /></div>
                <section className="border-b px-4 py-4 sm:px-6">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold sm:text-base">订单商品</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">售价与最低回厂价均按下单时记录显示。</p>
                    </div>
                    <Badge variant="outline">{order.items.length} 条</Badge>
                  </div>

                  <div className="hidden overflow-hidden rounded-md border md:block">
                    <table className="w-full table-fixed text-sm">
                      <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="w-[42%] px-3 py-2 font-medium">商品</th>
                          <th className="w-[22%] px-3 py-2 font-medium">鱼只编码</th>
                          <th className="w-[18%] px-3 py-2 text-right font-medium">售价</th>
                          <th className="w-[18%] px-3 py-2 text-right font-medium">最低回厂价</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {order.items.map((item, index) => (
                          <tr key={`${item.stockItemId}-${index}`}>
                            <td className="px-3 py-2.5">
                              <div className="truncate font-medium" title={item.productName}>{item.productName}</div>
                              {(item.size || item.origin) && (
                                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                  {[item.size, item.origin].filter(Boolean).join(" · ")}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs">{item.fishCode || "—"}</span>
                                {item.inventoryRemoved && <Badge variant="outline" className="text-[10px] text-muted-foreground">已出库</Badge>}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-medium tabular-nums">{money(item.price)}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                              {item.minReturnPriceExempt ? (
                                <div>
                                  <div className="font-medium text-rose-700">疾病价豁免</div>
                                  <div className="text-xs">原 {money(item.minReturnPrice)}</div>
                                </div>
                              ) : money(item.minReturnPrice)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="divide-y rounded-md border md:hidden">
                    {order.items.map((item, index) => (
                      <div key={`${item.stockItemId}-${index}`} className="px-3 py-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{item.productName}</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {[item.fishCode || "无鱼码", item.size, item.origin].filter(Boolean).join(" · ")}
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <div className="text-sm font-semibold tabular-nums">{money(item.price)}</div>
                            <div className={`mt-1 text-xs ${item.minReturnPriceExempt ? "text-rose-700" : "text-muted-foreground"}`}>
                              {item.minReturnPriceExempt
                                ? `疾病价豁免（原 ${money(item.minReturnPrice)}）`
                                : `回厂价 ${money(item.minReturnPrice)}`}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="px-4 py-4 sm:px-6">
                  <div className="mb-3 flex items-center gap-2">
                    <ReceiptText className="size-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold sm:text-base">订单费用构成</h3>
                  </div>
                  <div className="overflow-hidden rounded-md border">
                    <div className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm">
                      <span>商品售价小计</span>
                      <span className="font-medium tabular-nums">{money(order.itemSubtotal)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                      <span>{order.recordedDiscount != null ? `实际抵扣（原优惠 ${money(order.recordedDiscount)}）` : "订单优惠"}
                        {order.discount > order.itemSubtotal && <span className="block text-xs text-muted-foreground">其中 {money(order.discount - order.itemSubtotal)} 抵扣运费或包装费</span>}
                      </span>
                      <span className="shrink-0 tabular-nums text-rose-700">{order.discount > 0 && "−"}{money(order.discount)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 border-y bg-muted/30 px-3 py-2.5 text-sm">
                      <span className="font-medium">商品折后金额</span>
                      <span className="font-semibold tabular-nums">{money(order.goodsNetTotal)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm">
                      <span>运费方式</span>
                      <span>{order.shippingFeeMode === "collect" ? "到付" : order.shippingFeeMode === "free" ? "包邮" : "寄付"}</span>
                    </div>
                    {order.shippingFeeMode !== "collect" && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                        <span>{order.billableShippingFee !== order.orderShippingFee ? "实际运费" : "预计运费"}</span>
                        <span className="tabular-nums">+{money(order.billableShippingFee)}</span>
                      </div>
                    )}
                    {order.shippingFeeMode === "prepaid" && Math.abs(order.shippingFeeAdjustment) > 0.005 && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                        <span>
                          实际运费调整
                          <span className="ml-2 text-xs text-muted-foreground">计费运费 {money(order.billableShippingFee)}</span>
                        </span>
                        <span className="tabular-nums">{adjustmentMoney(order.shippingFeeAdjustment)}</span>
                      </div>
                    )}
                    {order.shippingDiscount > 0.005 && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm text-rose-700">
                        <span>包邮折扣</span>
                        <span className="tabular-nums">−{money(order.shippingDiscount)}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                      <span>包装费</span>
                      <span className="tabular-nums">+{money(order.packagingFee)}</span>
                    </div>
                    {(order.damageRefundAdjustment > 0.005 || order.recordedDamageRefundAdjustment != null) && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                        <span>报损应收调减{order.recordedDamageRefundAdjustment != null && `（原登记 ${money(order.recordedDamageRefundAdjustment)}）`}</span>
                        <span className="shrink-0 tabular-nums text-rose-700">{order.damageRefundAdjustment > 0 && "−"}{money(order.damageRefundAdjustment)}</span>
                      </div>
                    )}
                    {!!order.afterSalesRefundAdjustment && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                        <span>售后退款调减</span>
                        <span className="tabular-nums text-rose-700">−{money(order.afterSalesRefundAdjustment)}</span>
                      </div>
                    )}
                    {order.cancellationAdjustment < -0.005 && (
                      <div className="flex items-center justify-between gap-4 border-t px-3 py-2.5 text-sm">
                        <span>取消订单冲销</span>
                        <span className="tabular-nums text-rose-700">{adjustmentMoney(order.cancellationAdjustment)}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4 border-t bg-foreground px-3 py-3 text-background">
                      <span className="font-semibold">{order.afterSalesRefundAdjustment ? "退款后应收" : "订单应收"}</span>
                      <span className="text-lg font-semibold tabular-nums">{money(order.receivable)}</span>
                    </div>
                  </div>
                </section>
              </div>

              <div className="min-w-0 border-t bg-muted/10 lg:overflow-y-auto lg:border-l lg:border-t-0">
                {order.settlementCount > 0 && (
                  <section className="border-b px-4 py-4 sm:px-5">
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold">平台结算费用</h3>
                      <Badge variant="outline">{order.settlementCount} 条结算记录</Badge>
                    </div>
                    <div className="grid grid-cols-2 overflow-hidden rounded-md border bg-background text-sm">
                      {[
                        ["平台收入", order.platformIncome],
                        ["结算前退款", order.refunded],
                        ["平台费用", order.platformFees],
                        ["净结算", order.netSettlement],
                      ].map(([label, value], index) => (
                        <div key={String(label)} className={`px-3 py-2.5 ${index % 2 === 1 ? "border-l" : ""} ${index > 1 ? "border-t" : ""}`}>
                          <div className="text-xs text-muted-foreground">{label}</div>
                          <div className="mt-0.5 font-semibold tabular-nums">{money(Number(value))}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {permission.isAdmin && <OrderCommissionDetails order={order} />}

                <section className="px-4 py-4 sm:px-5">
                  <div className="mb-3">
                    <h3 className="text-sm font-semibold">已登记资金流水</h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">核验通过后自动入账。可在此查看和更正流水。</p>
                  </div>
                  {pendingProofCount > 0 && <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                    <p className="font-medium">{pendingProofCount} 笔付款凭证待核验</p>
                    <p className="text-xs">已有凭证，请直接核验，勿重复补录。</p>
                    <Button className="mt-2 min-h-11" onClick={focusPaymentProofs}><FileCheck2 className="size-4" />去核验付款凭证</Button>
                  </div>}
                  {missingProofCount > 0 && <div role="status" className="mb-3 rounded-md border border-amber-300 bg-amber-50/50 p-3 text-sm">
                    <p className="font-medium">{missingProofCount} 笔已登记收款缺少付款图片</p>
                    <p className="mt-1 text-xs leading-5">请订单负责人或管理员在收银台为原流水补传图片，勿重复登记。补齐并核验后才能完成订单。</p>
                    {proofDetail?.canSubmit && onOpenOrder && <Button type="button" size="sm" variant="outline" className="mt-2 min-h-11" disabled={savingPayment || paymentProofUploading} onClick={() => { onOpenChange(false); onOpenOrder(order.id, order.siteId); }}>打开订单补传</Button>}
                  </div>}
                  {!paymentFormOpen && permission.canCreate && <Button variant="outline" className="mb-3 min-h-11 text-sm" onClick={startAddPayment}><Plus className="size-4" />手工补录其他收支</Button>}

                  {paymentFormOpen && (
                    <div className="mb-4 grid gap-3 rounded-md border bg-background p-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                      <div className="space-y-1 text-xs leading-5 sm:col-span-2 lg:col-span-1 xl:col-span-2">
                        <p className="font-medium">这里会新增一笔收支金额</p>
                        <p className="text-muted-foreground">仅补录尚未登记的真实收支。已有付款凭证直接核验；已有收款缺图，请在原收款上补传。</p>
                        {draft.type !== "refund" && manualReceiptLimit !== null && <p className="font-medium tabular-nums">已登记净收款 {money(registeredCash!.netRecorded)}（含待核验） · 还可登记 {money(manualReceiptLimit)}</p>}
                      </div>
                      <div className="grid gap-1.5">
                        <Label>类型</Label>
                        <Select
                          value={draft.type}
                          onValueChange={(value) => setDraft((current) => ({ ...current, type: value as PaymentType }))}
                        >
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {PAYMENT_TYPES.map((type) => (
                              <SelectItem key={type} value={type}>{PAYMENT_LABELS[type]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid gap-1.5">
                        <Label>金额（元）</Label>
                        <Input
                          type="number" amount
                          min={0}
                          step={0.01}
                          aria-label="手工补录金额"
                          aria-invalid={receiptAmountExceedsLimit}
                          aria-describedby={receiptAmountExceedsLimit ? "finance-receipt-limit" : undefined}
                          value={draft.amount || ""}
                          onChange={(event) => setDraft((current) => ({ ...current, amount: Number(event.target.value) }))}
                        />
                        {receiptAmountExceedsLimit && <p id="finance-receipt-limit" role="alert" className="text-xs leading-5 text-destructive">{receiptLimitMessage}</p>}
                      </div>
                      <div className="grid gap-1.5">
                        <Label>时间</Label>
                        <Input
                          type="datetime-local"
                          value={draft.time}
                          onChange={(event) => setDraft((current) => ({ ...current, time: event.target.value }))}
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label>付款方式</Label>
                        <Select
                          value={draft.paymentMethodId}
                          onValueChange={(value) => {
                            const paymentMethod = paymentMethodOptions.find((method) => method.id === value);
                            if (!paymentMethod) return;
                            setDraft((current) => ({
                              ...current,
                              paymentMethodId: paymentMethod.id,
                              paymentMethodName: paymentMethod.name,
                              channel: paymentMethod.channel,
                              account: paymentMethod.account,
                            }));
                          }}
                        >
                          <SelectTrigger><SelectValue placeholder="请选择付款方式" /></SelectTrigger>
                          <SelectContent>
                            {paymentMethodOptions.map((method) => (
                              <SelectItem key={method.id} value={method.id}>
                                {paymentMethodDisplayLabel(method)}{method.historical ? "（历史）" : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid gap-1.5">
                        <Label>资金账户</Label>
                        <div className={`h-10 flex items-center rounded-md border bg-muted/50 px-3 text-sm ${draft.account ? "text-foreground" : "border-red-500 text-red-500"}`}>
                          {draft.account || "未配置，请先到付款方式管理设置"}
                        </div>
                      </div>
                      <div className="grid gap-1.5 sm:col-span-2 lg:col-span-1 xl:col-span-2">
                        <Label>外部流水号</Label>
                        <Input
                          value={draft.externalTransactionNo}
                          onChange={(event) => setDraft((current) => ({ ...current, externalTransactionNo: event.target.value }))}
                          placeholder="账单无法导入时由财务补填"
                        />
                      </div>
                      <div className="grid gap-1.5 sm:col-span-2 lg:col-span-1 xl:col-span-2">
                        <Label>备注</Label>
                        <Textarea
                          value={draft.notes}
                          onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
                          rows={2}
                          placeholder="填写资金用途、付款人或差异原因"
                        />
                      </div>
                      <div className="grid gap-1.5 sm:col-span-2 lg:col-span-1 xl:col-span-2">
                        <Label>图片凭证{draft.type !== "refund" && <span className="ml-1 text-destructive">必填</span>}</Label>
                        <ProofUploader
                          images={draft.proof}
                          disabled={savingPayment}
                          onUploadingChange={setPaymentProofUploading}
                          onChange={(proof) => setDraft((current) => ({ ...current, proof }))}
                        />
                        {draft.type !== "refund" && <p className="text-xs leading-5 text-muted-foreground">请上传本笔真实收款的图片凭证，财务后续核验。</p>}
                      </div>
                      <div className="flex justify-end gap-2 sm:col-span-2 lg:col-span-1 xl:col-span-2">
                        <Button variant="outline" size="sm" disabled={savingPayment || paymentProofUploading} onClick={resetPaymentForm}>取消</Button>
                        <Button size="sm" onClick={savePayment} disabled={savingPayment || paymentProofUploading || receiptAmountExceedsLimit}>
                          {savingPayment && <Loader2 className="size-4 animate-spin" />}
                          保存补录并待核验
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="divide-y rounded-md border bg-background">
                    {order.payments.length === 0 ? (
                      <div className="px-4 py-8 text-center text-sm text-muted-foreground">暂无已登记流水</div>
                    ) : (
                      [...order.payments]
                        .sort((left, right) => String(right.time).localeCompare(String(left.time)))
                        .map((payment) => (
                          <div key={payment.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between lg:flex-col lg:items-stretch xl:flex-row xl:items-center">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                {payment.type === "refund"
                                  ? <ArrowUpRight className="size-4 text-rose-600" />
                                  : <ArrowDownLeft className="size-4 text-emerald-600" />}
                                <span className="font-medium">{payment.recordSource === "stored_value" ? "储值抵扣" : PAYMENT_LABELS[payment.type]}</span>
                                <span className={payment.type === "refund" ? "font-semibold text-rose-700" : "font-semibold text-emerald-700"}>
                                  {payment.type === "refund" ? "−" : "+"}{money(payment.amount)}
                                </span>
                                <Badge
                                  variant="outline"
                                  className={payment.verificationStatus === "pending"
                                    ? "border-amber-200 bg-amber-50 text-amber-700"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-700"}
                                >
                                  {payment.verificationStatus === "pending" ? "待核销" : "已核销"}
                                </Badge>
                                {payment.recordSource === "statement" && <Badge variant="outline">账单导入</Badge>}
                                {proofDetail && receiptProofState(payment) === "missing" && <Badge variant="outline" className="border-amber-300 text-amber-800">待补付款图片</Badge>}
                                <span className="text-xs text-muted-foreground">{displayDatetime(payment.time)}</span>
                              </div>
                              {(payment.channel || payment.account || payment.externalTransactionNo || payment.notes) && (
                                <div className="mt-1 truncate text-xs text-muted-foreground">
                                  {[
                                    payment.paymentMethodName || (payment.channel ? paymentChannelLabel(payment.channel) : ""),
                                    payment.account ? `账户：${payment.account}` : "",
                                    payment.externalTransactionNo ? `流水：${payment.externalTransactionNo}` : "",
                                    payment.type === "refund" ? payment.refundMethod === "platform" ? "平台冲减" : "账户出账" : "",
                                    payment.notes,
                                  ].filter(Boolean).join(" · ")}
                                </div>
                              )}
                              {payment.proof.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {payment.proof.map((image, index) => (
                                    <MediaPreviewTrigger
                                      key={`${payment.id}-proof-${index}`}
                                      src={image} mediaType="image" title={`资金凭证 ${index + 1}`}
                                      filename={`资金凭证-${payment.id}-${index + 1}.jpg`} ariaLabel={`预览资金凭证 ${index + 1}`}
                                      className="block size-11 overflow-hidden rounded border">
                                      <ImageWithFallback src={image} alt={`资金凭证 ${index + 1}`} className="size-full object-cover" />
                                    </MediaPreviewTrigger>
                                  ))}
                                </div>
                              )}
                              {payment.type === "refund" && (refundEvidence?.attachments[payment.id]?.length ?? 0) > 0 && <div className="mt-2">
                                <p className="mb-2 text-xs font-medium">退款图片凭证</p>
                                <NewCustomerEvidenceGallery orderId={order.id} attachments={refundEvidence!.attachments[payment.id]} payment />
                              </div>}
                              {payment.type === "refund" && payment.proof.length === 0 && !refundEvidence && <p role="status" className="mt-2 text-xs text-muted-foreground">正在加载退款凭证…</p>}
                              {payment.type === "refund" && refundEvidence?.error && <div className="mt-2">
                                <p role="alert" className="text-xs text-destructive">{refundEvidence.error}</p>
                                <Button type="button" size="sm" variant="outline" className="mt-1 min-h-11" onClick={() => setRefundEvidenceAttempt(attempt => attempt + 1)}>重试退款凭证</Button>
                              </div>}
                              {permission.canUpdate && payment.correctionBlockReason && !payment.canVoid && !payment.canCorrect && <p className="mt-2 text-xs leading-5 text-muted-foreground">{payment.correctionBlockReason}</p>}
                              {supplements.has(payment.id)
                                ? <ReceiptSupplement orderId={order.id} claim={supplements.get(payment.id)!} />
                                : payment.paymentProofClaimId && <p className="mt-2 text-xs leading-5 text-muted-foreground">图片与核验记录见付款凭证区。</p>}
                            </div>
                            <div className="flex shrink-0 items-center gap-1 self-end">
                              {payment.verificationStatus === "pending" && permission.canUpdate && hasPendingProofForPayment(payment) && <Button size="sm" variant="outline" className="min-h-11" onClick={focusPaymentProofs}>核验对应凭证</Button>}
                              {payment.verificationStatus === "pending" && permission.canUpdate && !payment.paymentProofClaimId && !hasPendingProofForPayment(payment) && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8"
                                  onClick={() => void verifyPayment(payment)}
                                  disabled={verifyingPaymentId === payment.id || !proofDetail || receiptProofState(payment) === "missing"}
                                >
                                  {verifyingPaymentId === payment.id && <Loader2 className="size-3.5 animate-spin" />}
                                  核验通过
                                </Button>
                              )}
                              {permission.canUpdate && paymentCorrectionAction(payment) === "void" && <Button size="sm" variant="ghost" className="min-h-11 text-destructive" onClick={() => setCorrectingPayment(payment)}>撤销登记</Button>}
                              {permission.canUpdate && paymentCorrectionAction(payment) === "correct" && <Button size="sm" variant="ghost" className="min-h-11" onClick={() => setCorrectingPayment(payment)}><Pencil className="size-3.5" />更正</Button>}
                              {permission.canUpdate && payment.statementId && payment.verificationStatus === "pending" && (
                                <Button size="sm" variant="ghost" className="h-8 text-rose-700" onClick={() => void unlinkStatementPayment(payment)}>解除关联</Button>
                              )}
                            </div>
                          </div>
                        ))
                    )}
                  </div>
                  <PaymentCorrectionHistory corrections={order.paymentCorrections} />
                </section>
              </div>
            </div>
          </div>
        )}
        <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
          <Button variant="outline" disabled={savingPayment || paymentProofUploading} onClick={() => onOpenChange(false)}>关闭</Button>
        </DialogFooter>
      </DialogContent>
      {order && <PaymentCorrectionDialog orderId={order.id} orderNo={order.orderNo} completed={order.orderStatus === "completed"} payment={open ? correctingPayment : null} onClose={() => setCorrectingPayment(null)} onApplied={async () => { await onRefresh(); setProofRefreshKey(key => key + 1); }} />}
    </Dialog>
  );
}

function ReconciliationLinkDialog({
  row,
  orders,
  siteId,
  open,
  onOpenChange,
  onLinked,
}: {
  row: ReconciliationRow | null;
  orders: FinanceOrderRow[];
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked: () => Promise<void>;
}) {
  const permission = usePermission("finance");
  const [search, setSearch] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelectedOrderId("");
  }, [open, row?.externalOrderNo]);

  const candidates = useMemo(() => {
    if (!row) return [];
    const normalized = search.trim().toLowerCase();
    const settlementDate = String(row.settlementTime ?? "").slice(0, 10);
    const settlementTimestamp = Date.parse(`${settlementDate || "1970-01-01"}T00:00:00`);
    return orders
      .filter((order) => order.source === "平台下单" || !isPlatformOrderSource(order.source))
      .filter((order) => !order.douyinOrderNo || order.douyinOrderNo === row.externalOrderNo)
      .filter((order) => !normalized || [
        order.orderNo,
        order.customerName,
        order.contactPerson,
        order.date,
        order.paymentAccount,
      ].some((value) => String(value ?? "").toLowerCase().includes(normalized)))
      .map((order) => {
        const orderTimestamp = Date.parse(`${order.date || "1970-01-01"}T00:00:00`);
        const dayDifference = Number.isFinite(orderTimestamp) && Number.isFinite(settlementTimestamp)
          ? Math.abs(orderTimestamp - settlementTimestamp) / 86_400_000
          : 999;
        const amountDifference = Math.abs(order.receivable - row.incomeTotal);
        const sourcePenalty = order.source === "平台下单" ? 0 : 500;
        return { order, score: amountDifference + dayDifference * 4 + sourcePenalty };
      })
      .sort((left, right) => left.score - right.score || String(right.order.date).localeCompare(String(left.order.date)))
      .slice(0, 60)
      .map((candidate) => candidate.order);
  }, [orders, row, search]);

  const linkOrder = async () => {
    if (!row || !selectedOrderId || saving || !permission.requirePermission("update")) return;
    const selectedOrder = orders.find((order) => order.id === selectedOrderId);
    if (!selectedOrder) return toast.error("请选择系统订单");
    if (!confirmWrite("关联", `将抖音订单 ${row.externalOrderNo} 永久关联到系统订单 ${selectedOrder.orderNo}。`)) return;
    setSaving(true);
    try {
      await requestJson("/api/finance/douyin/link", {
        method: "POST",
        body: JSON.stringify({ siteId, externalOrderNo: row.externalOrderNo, orderId: selectedOrderId }),
      });
      await onLinked();
      onOpenChange(false);
      toast.success("抖音结算已关联系统订单");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "订单关联失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[92dvh] max-w-3xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>关联抖音结算</DialogTitle>
          {row && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="font-mono">{row.externalOrderNo}</span>
              <span>平台收入 {money(row.incomeTotal)}</span>
              <span>结算 {displayDatetime(row.settlementTime)}</span>
            </div>
          )}
        </DialogHeader>
        <label className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索系统订单号、客户或订单负责人" className="pl-9" />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
          {candidates.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-muted-foreground">没有可关联的系统订单</div>
          ) : (
            <div className="divide-y">
              {candidates.map((order) => {
                const selected = selectedOrderId === order.id;
                return (
                  <button
                    key={order.id}
                    type="button"
                    className={`grid w-full gap-2 px-3 py-3 text-left sm:grid-cols-[minmax(0,1fr)_120px_120px] ${selected ? "bg-sky-50 ring-1 ring-inset ring-sky-300" : "hover:bg-muted/30"}`}
                    onClick={() => setSelectedOrderId(order.id)}
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{order.orderNo} · {order.customerName}</span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">{orderSourceLabel(order.source)} · {order.contactPerson || "未指定负责人"}</span>
                    </span>
                    <span className="text-sm"><span className="text-xs text-muted-foreground">下单</span><br />{order.date || "—"}</span>
                    <span className="text-sm font-medium tabular-nums"><span className="text-xs font-normal text-muted-foreground">订单应收</span><br />{money(order.receivable)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={() => void linkOrder()} disabled={!selectedOrderId || saving}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            确认关联
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatementImportDialog({
  open,
  siteId,
  paymentMethods,
  onOpenChange,
  onImported,
}: {
  open: boolean;
  siteId: string;
  paymentMethods: PaymentMethodSetting[];
  onOpenChange: (open: boolean) => void;
  onImported: () => Promise<void>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState<StatementPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPaymentMethodId(paymentMethods[0]?.id ?? "");
    setFile(null);
    setCsvText("");
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
  }, [open, paymentMethods]);

  const selectedMethod = paymentMethods.find((method) => method.id === paymentMethodId) ?? null;
  const chooseFile = async (nextFile: File) => {
    if (!nextFile.name.toLowerCase().endsWith(".csv")) return toast.error("请选择 CSV 格式的收款账单");
    if (nextFile.size > 12 * 1024 * 1024) return toast.error("CSV 文件不能超过 12MB");
    setFile(nextFile);
    setCsvText(await readCsvFileText(nextFile));
    setPreview(null);
  };
  const previewFile = async () => {
    if (!paymentMethodId || !file || !csvText || previewing) return;
    setPreviewing(true);
    try {
      const result = await requestJson("/api/finance/statements/preview", {
        method: "POST",
        body: JSON.stringify({ siteId, paymentMethodId, csvText }),
      });
      setPreview(result as StatementPreview);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "收款账单解析失败");
    } finally {
      setPreviewing(false);
    }
  };
  const importFile = async () => {
    if (!paymentMethodId || !file || !csvText || !preview || importing) return;
    if (!confirmWrite("导入", `导入「${file.name}」的 ${preview.rowCount} 条账单流水。`)) return;
    setImporting(true);
    try {
      const result = await requestJson("/api/finance/statements/import", {
        method: "POST",
        body: JSON.stringify({ siteId, paymentMethodId, fileName: file.name, csvText }),
      });
      await onImported();
      onOpenChange(false);
      toast.success(result.duplicateFile
        ? "该账单文件已经导入，本次未重复写入"
        : `导入完成：自动匹配 ${result.matchedCount} 条，待认领 ${result.unmatchedCount} 条`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "收款账单导入失败");
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[92dvh] max-w-5xl flex-col overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-4 pr-12 sm:px-6">
          <DialogTitle>导入收款账单</DialogTitle>
          <p className="text-sm text-muted-foreground">支付流水号由账单带入；系统自动匹配明确订单，冲突记录交给订单负责人或财务确认。</p>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-1.5">
              <Label>账单对应收款账户</Label>
              <Select value={paymentMethodId} onValueChange={(value) => { setPaymentMethodId(value); setPreview(null); }}>
                <SelectTrigger><SelectValue placeholder="请选择收款账户" /></SelectTrigger>
                <SelectContent>
                  {paymentMethods.map((method) => (
                    <SelectItem key={method.id} value={method.id}>{paymentMethodDisplayLabel(method)} · {method.account}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>CSV 文件</Label>
              <Button type="button" variant="outline" className="justify-start font-normal" onClick={() => fileRef.current?.click()}>
                <Upload className="size-4" />
                <span className="truncate">{file?.name ?? "选择微信、支付宝或银行卡账单"}</span>
              </Button>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => event.target.files?.[0] && void chooseFile(event.target.files[0])} />
            </div>
            <Button onClick={() => void previewFile()} disabled={!selectedMethod || !file || previewing}>
              {previewing ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
              解析预览
            </Button>
          </div>

          {preview && (
            <div className="mt-5 overflow-hidden rounded-md border">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b bg-muted/30 px-3 py-3 text-sm">
                <span>记录 <strong>{preview.rowCount}</strong></span>
                <span className="text-emerald-700">自动匹配 <strong>{preview.matchedCount}</strong></span>
                <span className="text-amber-700">待认领 <strong>{preview.unmatchedCount}</strong></span>
                <span className="text-muted-foreground">重复 <strong>{preview.duplicateCount}</strong></span>
                <span>收入 <strong>{money(preview.totals.income)}</strong></span>
                <span>支出 <strong>{money(preview.totals.expense)}</strong></span>
              </div>
              <div className="max-h-[46dvh] overflow-auto">
                <table className="w-full min-w-[880px] text-sm">
                  <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">交易时间</th>
                      <th className="px-3 py-2 text-left font-medium">付款方</th>
                      <th className="px-3 py-2 text-left font-medium">支付流水号</th>
                      <th className="px-3 py-2 text-right font-medium">金额</th>
                      <th className="px-3 py-2 text-left font-medium">匹配结果</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.rows.map((row) => (
                      <tr key={`${row.rowNumber}-${row.externalTransactionNo}`} className={row.duplicate ? "text-muted-foreground" : ""}>
                        <td className="px-3 py-2">{displayDatetime(row.occurredAt)}</td>
                        <td className="px-3 py-2">{row.payerName || "—"}</td>
                        <td className="px-3 py-2 font-mono text-xs">{row.externalTransactionNo || "—"}</td>
                        <td className={`px-3 py-2 text-right font-medium ${row.direction === "expense" ? "text-rose-700" : "text-emerald-700"}`}>
                          {row.direction === "expense" ? "−" : "+"}{money(row.amount)}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium">{row.duplicate ? "重复流水" : row.matchedOrderNo || (row.candidateCount > 0 ? `待认领 · ${row.candidateCount} 个候选` : "待财务处理")}</div>
                          <div className="mt-0.5 text-xs text-muted-foreground">{row.matchReason}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="border-t px-4 py-3 sm:px-6">
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={() => void importFile()} disabled={!preview || importing}>
            {importing && <Loader2 className="size-4 animate-spin" />}
            确认导入
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatementLinkDialog({
  statement,
  orders,
  open,
  onOpenChange,
  onLinked,
}: {
  statement: FinanceStatement | null;
  orders: FinanceOrderRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked: () => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [saving, setSaving] = useState(false);
  const [linkableProofPayments, setLinkableProofPayments] = useState<PaymentRecord[]>([]);
  const [existingPaymentId, setExistingPaymentId] = useState("");
  const [proofLoading, setProofLoading] = useState(false);
  const [proofError, setProofError] = useState("");
  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelectedOrderId(statement?.candidates[0]?.orderId ?? "");
  }, [open, statement?.id]);
  useEffect(() => {
    setExistingPaymentId(""); setLinkableProofPayments([]); setProofError("");
    if (!open || !selectedOrderId || !statement || statement.direction === "expense") { setProofLoading(false); return; }
    const controller = new AbortController(); const session = captureNewCustomerSession(); setProofLoading(true);
    void (async () => { try {
      const response = await fetch(`/api/orders/payment-proof/detail?orderId=${encodeURIComponent(selectedOrderId)}`, { headers: authJsonHeaders(), signal: controller.signal, cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session)) return;
      if (!response.ok || !result.ok) throw new Error(result.error || "已核验凭证收款加载失败。");
      const approvedIds = new Set((result.claims || []).filter((claim: PaymentProofDetail["claims"][number]) => claim.status === "approved").map((claim: PaymentProofDetail["claims"][number]) => claim.paymentId));
      const payments = Array.isArray(result.linkableProofPayments) ? result.linkableProofPayments : orders.find(order => order.id === selectedOrderId)?.payments.filter(payment => approvedIds.has(payment.id)) || [];
      setLinkableProofPayments(payments.filter((payment: PaymentRecord) => !payment.statementId && payment.type !== "refund" && payment.channel === statement.channel && payment.account === statement.account && Math.abs(payment.amount - statement.amount) < 0.005));
    } catch (cause) { if (!controller.signal.aborted && isNewCustomerSessionCurrent(session)) setProofError(cause instanceof Error ? cause.message : "加载失败，请重新选择订单重试。"); }
    finally { if (!controller.signal.aborted && isNewCustomerSessionCurrent(session)) setProofLoading(false); } })();
    return () => controller.abort();
  }, [open, selectedOrderId, statement?.id, orders]);
  const candidates = useMemo(() => {
    if (!statement) return [];
    const candidateScores = new Map(statement.candidates.map((candidate) => [candidate.orderId, candidate.score]));
    const refundCandidateIds = new Set(statement.candidates.map((candidate) => candidate.orderId));
    const normalized = search.trim().toLowerCase();
    return orders
      .filter((order) => !isPlatformOrderSource(order.source))
      .filter((order) => order.paymentChannel === statement.channel && order.paymentAccount === statement.account)
      .filter((order) => statement.direction !== "expense" || refundCandidateIds.has(order.id))
      .filter((order) => !normalized || [order.orderNo, order.customerName, order.contactPerson]
        .some((value) => String(value ?? "").toLowerCase().includes(normalized)))
      .sort((left, right) => (candidateScores.get(right.id) ?? 0) - (candidateScores.get(left.id) ?? 0) || Math.abs(left.balance - statement.amount) - Math.abs(right.balance - statement.amount))
      .slice(0, 80);
  }, [orders, search, statement]);
  const link = async () => {
    if (!statement || !selectedOrderId || saving) return;
    const order = orders.find((item) => item.id === selectedOrderId);
    if (!order || !confirmWrite("关联", `将流水 ${statement.externalTransactionNo || statement.id} 关联到订单 ${order.orderNo}。${existingPaymentId ? "复用已核验的凭证收款，不会重复增加到账金额。" : "新增待核销流水，关联后仍需财务核销。"}`)) return;
    setSaving(true);
    try {
      await requestJson("/api/finance/statements/link", {
        method: "POST",
        body: JSON.stringify({ action: "link", statementId: statement.id, orderId: selectedOrderId, ...(existingPaymentId ? { existingPaymentId } : {}) }),
      });
      await onLinked();
      onOpenChange(false);
      toast.success(existingPaymentId ? "银行流水已关联原凭证收款，到账金额未重复增加" : "收款流水已关联，等待财务核销");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "收款流水关联失败");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[92dvh] max-w-3xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>关联收款流水</DialogTitle>
          {statement && <p className="text-sm text-muted-foreground">{statement.payerName || "付款方未知"} · {money(statement.amount)} · {displayDatetime(statement.occurredAt)}</p>}
        </DialogHeader>
        <label className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索订单号、客户或订单负责人" className="pl-9" />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
          {candidates.length === 0 ? <div className="px-4 py-12 text-center text-sm text-muted-foreground">没有同渠道、同收款账户的可关联订单</div> : (
            <div className="divide-y">
              {candidates.map((order) => {
                const candidate = statement?.candidates.find((item) => item.orderId === order.id);
                return (
                  <button key={order.id} type="button" onClick={() => setSelectedOrderId(order.id)} className={`flex w-full items-center justify-between gap-3 px-3 py-3 text-left ${selectedOrderId === order.id ? "bg-sky-50 ring-1 ring-inset ring-sky-300" : "hover:bg-muted/30"}`}>
                    <span className="min-w-0"><span className="block font-medium">{order.orderNo} · {order.customerName}</span><span className="mt-1 block text-xs text-muted-foreground">{order.contactPerson || "未指定负责人"}{candidate ? ` · ${candidate.reason}` : ""}</span></span>
                    <span className="shrink-0 text-right"><span className="block font-medium">余额 {money(order.balance)}</span><span className="text-xs text-muted-foreground">应收 {money(order.receivable)}</span></span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {selectedOrderId && statement?.direction !== "expense" && <div className="space-y-2 rounded-md border p-3 text-sm">
          {proofLoading ? <p role="status" className="text-muted-foreground">正在核对该订单已确认的凭证收款…</p> : proofError ? <p role="alert" className="text-destructive">{proofError}</p> : linkableProofPayments.length > 0 ? <>
            <label className="grid gap-1.5">复用已核验的付款凭证收款<select aria-label="复用已核验的付款凭证收款" value={existingPaymentId} disabled={saving} className="fishroom-control min-h-11 w-full rounded-md border bg-background px-3" onChange={event => setExistingPaymentId(event.target.value)}><option value="">请选择对应的原收款，防止重复计收</option>{linkableProofPayments.map(payment => <option key={payment.id} value={payment.id}>{payment.time} · {money(payment.amount)} · {payment.externalTransactionNo || payment.id}</option>)}</select></label>
            <p className="text-xs leading-5 text-muted-foreground">这笔款可能已凭图片核验到账。选择对应记录后只补关联银行流水，不新增金额；仅同额不能证明是同一笔款，请人工核实。</p>
          </> : <p className="text-xs text-muted-foreground">未找到同额、同渠道和账户的已核验凭证收款，将按原流程新增待核销记录。</p>}
        </div>}
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button><Button onClick={() => void link()} disabled={!selectedOrderId || saving || proofLoading || Boolean(proofError) || (linkableProofPayments.length > 0 && !existingPaymentId)}>{saving && <Loader2 className="size-4 animate-spin" />}确认关联</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TransferDialog({
  transfer,
  importBatches,
  transfers,
  siteId,
  open,
  onOpenChange,
  onSaved,
}: {
  transfer: FinanceTransfer | null;
  importBatches: ImportBatch[];
  transfers: FinanceTransfer[];
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const permission = usePermission("finance");
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<TransferDraft>({
    id: "",
    channel: "douyin",
    sourceAccount: "抖店账户",
    targetAccount: "",
    expectedAmount: 0,
    actualAmount: 0,
    transferredAt: localDatetimeValue(),
    transactionNo: "",
    importBatchIds: [],
    proof: [],
    notes: "",
  });

  useEffect(() => {
    if (!open) return;
    setDraft(transfer ? {
      id: transfer.id,
      channel: transfer.channel,
      sourceAccount: transfer.sourceAccount,
      targetAccount: transfer.targetAccount,
      expectedAmount: transfer.expectedAmount,
      actualAmount: transfer.actualAmount,
      transferredAt: transfer.transferredAt,
      transactionNo: transfer.transactionNo,
      importBatchIds: [...transfer.importBatchIds],
      proof: [...transfer.proof],
      notes: transfer.notes,
    } : {
      id: "",
      channel: "douyin",
      sourceAccount: "抖店账户",
      targetAccount: "",
      expectedAmount: 0,
      actualAmount: 0,
      transferredAt: localDatetimeValue(),
      transactionNo: "",
      importBatchIds: [],
      proof: [],
      notes: "",
    });
  }, [open, transfer?.id]);

  const usedBatchIds = useMemo(() => new Set(
    transfers.filter((item) => item.id !== transfer?.id).flatMap((item) => item.importBatchIds)
  ), [transfers, transfer?.id]);
  const selectableBatches = useMemo(() => importBatches.filter((batch) =>
    !usedBatchIds.has(batch.id) || draft.importBatchIds.includes(batch.id)
  ), [importBatches, usedBatchIds, draft.importBatchIds]);

  const toggleBatch = (batchId: string, checked: boolean) => {
    setDraft((current) => {
      const importBatchIds = checked
        ? [...new Set([...current.importBatchIds, batchId])]
        : current.importBatchIds.filter((id) => id !== batchId);
      const expectedAmount = importBatchIds.reduce((sum, id) => {
        const batch = importBatches.find((item) => item.id === id);
        return sum + Number(batch?.totals?.settlementAmount ?? 0);
      }, 0);
      return {
        ...current,
        importBatchIds,
        expectedAmount,
        actualAmount: current.actualAmount === 0 || Math.abs(current.actualAmount - current.expectedAmount) <= 0.01
          ? expectedAmount
          : current.actualAmount,
      };
    });
  };

  const saveTransfer = async () => {
    if (saving || !permission.requirePermission(transfer ? "update" : "create")) return;
    if (!draft.channel) return toast.error("请选择资金渠道");
    if (!draft.sourceAccount.trim() || !draft.targetAccount.trim()) return toast.error("请填写转出账户和对公到账账户");
    if (!Number.isFinite(draft.actualAmount) || draft.actualAmount <= 0) return toast.error("请输入有效实际到账金额");
    if (!draft.transferredAt) return toast.error("请选择到账时间");
    if (!confirmWrite(transfer ? "修改" : "登记", `${transfer ? "修改" : "登记"}${paymentChannelLabel(draft.channel)}到账批次 ${money(draft.actualAmount)}。`)) return;
    setSaving(true);
    try {
      await requestJson("/api/finance/transfers", {
        method: "POST",
        body: JSON.stringify({
          action: transfer ? "update" : "add",
          id: transfer?.id,
          siteId,
          transfer: {
            ...draft,
            sourceAccount: draft.sourceAccount.trim(),
            targetAccount: draft.targetAccount.trim(),
            transactionNo: draft.transactionNo.trim(),
            notes: draft.notes.trim(),
          },
        }),
      });
      await onSaved();
      onOpenChange(false);
      toast.success("到账批次已保存，待财务确认核销");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "到账批次保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-h-[92dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{transfer ? "修改到账批次" : "登记到账批次"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>资金渠道<span className="ml-0.5 text-red-500">*</span></Label>
            <Select value={draft.channel} onValueChange={(value) => setDraft((current) => ({
              ...current,
              channel: value as PaymentChannel,
              sourceAccount: value === "douyin" && !current.sourceAccount.trim() ? "抖店账户" : current.sourceAccount,
              importBatchIds: value === "douyin" ? current.importBatchIds : [],
            }))}>
              <SelectTrigger><SelectValue placeholder="请选择渠道" /></SelectTrigger>
              <SelectContent>
                {PAYMENT_CHANNEL_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>到账时间<span className="ml-0.5 text-red-500">*</span></Label>
            <Input type="datetime-local" value={draft.transferredAt} onChange={(event) => setDraft((current) => ({ ...current, transferredAt: event.target.value }))} />
          </div>
          <div className="grid gap-1.5">
            <Label>转出账户<span className="ml-0.5 text-red-500">*</span></Label>
            <Input value={draft.sourceAccount} onChange={(event) => setDraft((current) => ({ ...current, sourceAccount: event.target.value }))} placeholder="抖店、微信或支付宝账户" />
          </div>
          <div className="grid gap-1.5">
            <Label>对公到账账户<span className="ml-0.5 text-red-500">*</span></Label>
            <Input value={draft.targetAccount} onChange={(event) => setDraft((current) => ({ ...current, targetAccount: event.target.value }))} placeholder="开户行及尾号" />
          </div>
          {draft.channel === "douyin" && (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label>关联抖店结算批次</Label>
              <div className="max-h-44 divide-y overflow-y-auto rounded-md border">
                {selectableBatches.length === 0 ? (
                  <div className="px-3 py-8 text-center text-sm text-muted-foreground">暂无未登记到账的结算批次</div>
                ) : selectableBatches.slice(0, 40).map((batch) => (
                  <label key={batch.id} className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-sm hover:bg-muted/30">
                    <span className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        checked={draft.importBatchIds.includes(batch.id)}
                        onCheckedChange={(checked) => toggleBatch(batch.id, checked === true)}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{batch.fileName}</span>
                        <span className="block text-xs text-muted-foreground">{displayDatetime(batch.importedAt)} · {batch.rowCount} 条</span>
                      </span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">{money(Number(batch.totals?.settlementAmount ?? 0))}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label>渠道应到账</Label>
            <Input
              type="number" amount
              min={0}
              step={0.01}
              value={draft.expectedAmount || ""}
              readOnly={draft.channel === "douyin" && draft.importBatchIds.length > 0}
              onChange={(event) => setDraft((current) => ({ ...current, expectedAmount: Number(event.target.value) }))}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>对公实际到账<span className="ml-0.5 text-red-500">*</span></Label>
            <Input type="number" amount min={0} step={0.01} value={draft.actualAmount || ""} onChange={(event) => setDraft((current) => ({ ...current, actualAmount: Number(event.target.value) }))} />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>银行流水号</Label>
            <Input value={draft.transactionNo} onChange={(event) => setDraft((current) => ({ ...current, transactionNo: event.target.value }))} placeholder="选填" />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>备注</Label>
            <Textarea rows={2} value={draft.notes} onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))} />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>到账凭证</Label>
            <ProofUploader images={draft.proof} onChange={(proof) => setDraft((current) => ({ ...current, proof }))} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={() => void saveTransfer()} disabled={saving}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EmptyState({ children }: { children: string }) {
  return (
    <div className="flex min-h-48 flex-col items-center justify-center rounded-lg border border-dashed px-4 text-center text-sm text-muted-foreground">
      <FileSpreadsheet className="mb-3 size-7" />
      {children}
    </div>
  );
}

export function OrderCommissionDetails({ order }: {
  order: Pick<FinanceOrderRow, "commissionEligible" | "commissionCarriedForward" | "commissionPolicyLabel" | "commissionBase" | "personalCommissionAmount" | "newCustomerCommissionAmount" | "commissionReviewRequired" | "commissionReviewMessage">;
}) {
  return (
    <section className="border-b px-4 py-4 sm:px-5">
      <h3 className="text-sm font-semibold">订单个人提成 · 累计</h3>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{order.commissionPolicyLabel || "提成口径暂不可用"}</p>
      {order.commissionReviewRequired && <p role="status" className="mt-2 text-sm text-amber-700">{order.commissionReviewMessage || "平台退款的商品与运费归属待核对，提成暂未扣减该笔退款。"}</p>}
      {order.commissionEligible ? (
        <>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted-foreground">已核销商品净实收</dt><dd className="tabular-nums">{money(order.commissionBase)}</dd></div>
            <div className="flex flex-wrap justify-between gap-2"><dt>累计个人提成</dt><dd className="font-semibold tabular-nums">{money(order.personalCommissionAmount)}</dd></div>
            {order.newCustomerCommissionAmount !== 0 && <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted-foreground">其中新客提成</dt><dd className="tabular-nums">{money(order.newCustomerCommissionAmount)}</dd></div>}
          </dl>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">这是该订单全周期累计值，不是当月提成。按核销月份计入实收或扣回退款，月度金额请查看提成汇总。</p>
        </>
      ) : order.commissionCarriedForward ? (
        <p className="mt-3 text-sm">历史个人提成 <span className="font-semibold tabular-nums">{money(order.personalCommissionAmount)}</span></p>
      ) : <p className="mt-3 text-sm text-muted-foreground">此订单不参与新提成制度，不按旧算法计算提成。</p>}
    </section>
  );
}

export type CommissionSummary = {
  ok: true;
  month: string;
  policyEffectiveDate: "2026-10-01";
  personalTotal: number;
  newCustomerTotal: number;
  regularPersonalTotal: number;
  teamPoolTotal: number;
  orderCount: number;
  reviewRequiredOrderCount: number;
  rows: Array<{ personnelId: string; name: string; personalAmount: number; newCustomerAmount: number; regularPersonalAmount: number }>;
};

export function parseCommissionSummary(value: unknown): CommissionSummary {
  const data = value as Partial<CommissionSummary> | null;
  if (!data || data.ok !== true || !/^\d{4}-(0[1-9]|1[0-2])$/.test(data.month ?? "")
    || data.policyEffectiveDate !== "2026-10-01"
    || ![data.personalTotal, data.newCustomerTotal, data.regularPersonalTotal, data.teamPoolTotal, data.orderCount]
      .every((amount) => typeof amount === "number" && Number.isFinite(amount))
    || !Number.isInteger(data.reviewRequiredOrderCount) || data.reviewRequiredOrderCount! < 0
    || !Array.isArray(data.rows) || !data.rows.every((row) => row && typeof row.personnelId === "string" && typeof row.name === "string"
      && [row.personalAmount, row.newCustomerAmount, row.regularPersonalAmount].every((amount) => typeof amount === "number" && Number.isFinite(amount)))) {
    throw new Error("月度提成数据不完整，请刷新重试");
  }
  return data as CommissionSummary;
}

export function CommissionSummaryContent({ data }: { data: CommissionSummary }) {
  return (
    <>
      {data.reviewRequiredOrderCount > 0 && (
        <p role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800 sm:px-5">
          有 {data.reviewRequiredOrderCount} 笔订单存在需核对项（如核销时间、金额或负责人），请先核对再确认提成。
        </p>
      )}
      <dl className="grid grid-cols-2 gap-4 border-b px-4 py-4 tabular-nums sm:px-5 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:[&>div]:px-5 lg:[&>div:first-child]:pl-0">
        <div><dt className="text-sm text-muted-foreground">个人提成合计</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{money(data.personalTotal)}</dd></div>
        <div><dt className="text-sm text-muted-foreground">普通订单个人提成</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{money(data.regularPersonalTotal)}</dd></div>
        <div><dt className="text-sm text-muted-foreground">新客首单个人提成</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{money(data.newCustomerTotal)}</dd></div>
        <div><dt className="text-sm text-muted-foreground">公共团队池</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{money(data.teamPoolTotal)}</dd><p className="mt-1 text-xs text-muted-foreground">单独记账，不计入任何个人提成</p></div>
      </dl>
      {data.rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">该月暂无符合新制度的核销提成记录。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <caption className="sr-only">{data.month} 全场地人员提成汇总</caption>
            <thead className="bg-muted/40 text-xs text-muted-foreground"><tr>
              <th scope="col" className="px-4 py-3 text-left font-medium">人员</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">普通订单 · 0.2%</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">已批准新客 · 5%</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">个人合计</th>
            </tr></thead>
            <tbody className="divide-y">{data.rows.map((row) => (
              <tr key={row.personnelId}>
                <th scope="row" className="px-4 py-3 text-left font-medium">{row.name || "未命名人员"}</th>
                <td className="px-4 py-3 text-right tabular-nums">{money(row.regularPersonalAmount)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{money(row.newCustomerAmount)}</td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums">{money(row.personalAmount)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

function CommissionSummarySection({ refreshKey }: { refreshKey: unknown }) {
  const [month, setMonth] = useState(currentCommissionMonth);
  const [data, setData] = useState<CommissionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < "2026-10" || month > currentCommissionMonth()) {
      setError("请选择 2026 年 10 月至本月之间的月份");
      setLoading(false);
      return () => controller.abort();
    }
    setLoading(true);
    void (async () => {
      try {
        const result = await requestJson(`/api/commissions/summary?month=${encodeURIComponent(month)}`, { signal: controller.signal, cache: "no-store" });
        const summary = parseCommissionSummary(result);
        if (summary.month !== month) throw new Error("返回月份不匹配，请刷新重试");
        if (!controller.signal.aborted) setData(summary);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "月度提成加载失败");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [month, refreshKey, refreshVersion]);

  return (
    <section className="order-2 rounded-xl border bg-card" aria-label="月度提成汇总" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">月度提成汇总<span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">全部场地</span></h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">统计与退款扣回均按核销月份（北京时间），不受顶部场地选择影响。</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">提成月份
            <Input className="h-10 w-40" type="month" min="2026-10" max={currentCommissionMonth()} value={month} onChange={(event) => setMonth(event.target.value)} />
          </label>
          <Button variant="outline" className="min-h-10" disabled={loading} onClick={() => setRefreshVersion((value) => value + 1)}><RefreshCw className="size-4" aria-hidden="true" />刷新</Button>
        </div>
      </div>
      {loading ? (
        <div className="px-4 py-6 sm:px-5" role="status"><div className="h-8 w-48 rounded bg-muted motion-safe:animate-pulse" /><p className="mt-3 text-sm text-muted-foreground">正在汇总月度提成…</p></div>
      ) : error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 sm:px-5" role="alert"><p className="text-sm text-destructive">{error}</p><Button variant="outline" className="min-h-10" onClick={() => setRefreshVersion((value) => value + 1)}>重试</Button></div>
      ) : data ? <CommissionSummaryContent data={data} /> : null}
      <p className="border-t px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">仅 2026 年 10 月 1 日起新建的零售订单参与。普通订单计个人 0.2%、公共团队池 0.3%。经批准的新客首单仅计个人 5%。批发订单不计个人、新客或团队提成。</p>
    </section>
  );
}

export function FinanceView({ onOpenOrder, openOrderRequest, onOpenOrderRequestHandled }: {
  onOpenOrder?: (orderId: string, siteId?: string) => void;
  openOrderRequest?: FinanceOrderOpenRequest | null;
  onOpenOrderRequestHandled?: (requestId: number) => void;
} = {}) {
  const { activeSiteId, state } = useStore();
  const permission = usePermission("finance");
  const canAccess = permission.isAdmin || permission.canCreate || permission.canUpdate || permission.canDelete;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewerKey = financeNavigationViewerKey(state.user);
  const overviewContext = JSON.stringify([viewerKey, activeSiteId, canAccess, captureNewCustomerSession()?.key]);
  const overviewContextRef = useRef(overviewContext);
  overviewContextRef.current = overviewContext;
  const viewerRef = useRef(state.user);
  viewerRef.current = state.user;
  const overviewRequestSequence = useRef(0);
  const handledOrderRequest = useRef<number | null>(null);
  const [overviewSnapshot, setOverviewSnapshot] = useState<{ context: string; data: FinanceOverview } | null>(null);
  const data = overviewSnapshot?.context === overviewContext ? overviewSnapshot.data : null;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [financeFilter, setFinanceFilter] = useState("all");
  const [ledgerMode, setLedgerMode] = useState<"orders" | "statements" | "transactions" | "transfers">("orders");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [selectedReconciliationNo, setSelectedReconciliationNo] = useState("");
  const [selectedStatementId, setSelectedStatementId] = useState("");
  const [statementImportOpen, setStatementImportOpen] = useState(false);
  const [selectedTransferId, setSelectedTransferId] = useState("");
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [verifyingTransferId, setVerifyingTransferId] = useState("");
  const [csvPanelOpen, setCsvPanelOpen] = useState(false);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);

  const loadOverview = useCallback(async (quiet = false) => {
    const sequence = ++overviewRequestSequence.current;
    const session = captureNewCustomerSession();
    const isCurrent = () => sequence === overviewRequestSequence.current &&
      overviewContextRef.current === overviewContext && isNewCustomerSessionCurrent(session, viewerRef.current);
    if (!canAccess) {
      setOverviewSnapshot(null);
      setLoading(false);
      return;
    }
    if (quiet) setRefreshing(true);
    else {
      setLoading(true);
      setOverviewSnapshot(null);
    }
    setError("");
    try {
      const result = await requestJson(`/api/finance/overview?siteId=${encodeURIComponent(activeSiteId)}`);
      if (isCurrent()) setOverviewSnapshot({ context: overviewContext, data: result as FinanceOverview });
    } catch (loadError) {
      if (isCurrent()) setError(loadError instanceof Error ? loadError.message : "财务数据加载失败");
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [activeSiteId, canAccess, overviewContext]);

  useEffect(() => {
    void loadOverview();
    return () => { overviewRequestSequence.current += 1; };
  }, [loadOverview]);

  useEffect(() => {
    if (!openOrderRequest || handledOrderRequest.current === openOrderRequest.requestId) return;
    const resolution = resolveFinanceOrderNavigation(openOrderRequest, {
      viewerKey, siteId: activeSiteId, canReview: permission.canUpdate, orders: data?.orders ?? null,
    });
    if (resolution === "wait") return;
    handledOrderRequest.current = openOrderRequest.requestId;
    if (resolution === "open") {
      setLedgerMode("orders");
      setSelectedOrderId(openOrderRequest.orderId);
    } else if (resolution === "missing") toast.error("订单不存在或无权查看，请核对所属场地");
    onOpenOrderRequestHandled?.(openOrderRequest.requestId);
  }, [activeSiteId, data, onOpenOrderRequestHandled, openOrderRequest, permission.canUpdate, viewerKey]);

  useEffect(() => {
    setCsvFile(null);
    setCsvText("");
    setPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [activeSiteId]);

  const selectedOrder = data?.orders.find((order) => order.id === selectedOrderId) ?? null;
  const selectedReconciliation = data?.reconciliations.find((row) => row.externalOrderNo === selectedReconciliationNo) ?? null;
  const selectedStatement = data?.statements.find((statement) => statement.id === selectedStatementId) ?? null;
  const selectedTransfer = data?.transfers.find((transfer) => transfer.id === selectedTransferId) ?? null;
  const statementPaymentMethods = useMemo(
    () => configuredPaymentMethods(state.systemSettings).filter((method) =>
      !isPlatformPaymentChannel(method.channel) && method.channel !== "cash"
    ),
    [state.systemSettings],
  );
  const normalizedSearch = search.trim().toLowerCase();
  const filteredOrders = useMemo(() => (data?.orders ?? []).filter((order) => {
    if (financeFilter !== "all" && order.financeStatus !== financeFilter) return false;
    if (!normalizedSearch) return true;
    return [
      order.orderNo,
      order.platformOrderNo,
      order.customerName,
      order.contactPerson,
      order.source,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedSearch));
  }), [data?.orders, financeFilter, normalizedSearch]);
  const filteredTransactions = useMemo(() => (data?.transactions ?? []).filter((transaction) => {
    if (!normalizedSearch) return true;
    return [
      transaction.orderNo,
      transaction.customerName,
      transaction.contactPerson,
      transaction.channel,
      transaction.account,
      transaction.externalTransactionNo,
      transaction.notes,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedSearch));
  }), [data?.transactions, normalizedSearch]);
  const filteredStatements = useMemo(() => (data?.statements ?? []).filter((statement) => {
    if (!normalizedSearch) return true;
    return [
      statement.externalTransactionNo,
      statement.payerName,
      statement.account,
      statement.matchedOrderNo,
      statement.matchedCustomerName,
      statement.matchedContactPerson,
      statement.notes,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedSearch));
  }), [data?.statements, normalizedSearch]);
  const filteredTransfers = useMemo(() => (data?.transfers ?? []).filter((transfer) => {
    if (!normalizedSearch) return true;
    return [
      transfer.sourceAccount,
      transfer.targetAccount,
      transfer.transactionNo,
      transfer.notes,
      paymentChannelLabel(transfer.channel),
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedSearch));
  }), [data?.transfers, normalizedSearch]);
  const unresolvedReconciliations = useMemo(
    () => (data?.reconciliations ?? []).filter((row) => row.status !== "已匹配"),
    [data?.reconciliations],
  );

  const chooseCsv = async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".csv")) {
      toast.error("请选择 CSV 格式的抖店结算文件");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast.error("CSV 文件不能超过 12MB");
      return;
    }
    setCsvFile(file);
    setPreview(null);
    setCsvText(await readCsvFileText(file));
  };

  const previewCsv = async () => {
    if (!csvFile || !csvText || previewing) return;
    if (activeSiteId === "all") {
      toast.error("请先选择具体场地再导入抖店账单");
      return;
    }
    setPreviewing(true);
    try {
      const result = await requestJson("/api/finance/douyin/preview", {
        method: "POST",
        body: JSON.stringify({
          siteId: activeSiteId,
          fileName: csvFile.name,
          csvText,
        }),
      });
      setPreview(result as ImportPreview);
      toast.success(`已解析 ${result.rowCount} 条结算记录`);
    } catch (previewError) {
      toast.error(previewError instanceof Error ? previewError.message : "抖店账单解析失败");
    } finally {
      setPreviewing(false);
    }
  };

  const importCsv = async () => {
    if (!csvFile || !csvText || !preview || importing || !permission.requirePermission("create")) return;
    if (!confirmWrite("导入", `导入抖店结算文件「${csvFile.name}」共 ${preview.rowCount} 条记录。`)) return;
    setImporting(true);
    try {
      const result = await requestJson("/api/finance/douyin/import", {
        method: "POST",
        body: JSON.stringify({
          siteId: activeSiteId,
          fileName: csvFile.name,
          csvText,
        }),
      });
      setCsvFile(null);
      setCsvText("");
      setPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await loadOverview(true);
      toast.success(result.duplicateFile
        ? "该文件已经导入，本次未重复写入"
        : `导入完成：匹配 ${result.matchedCount} 条，未匹配 ${result.unmatchedCount} 条`
      );
    } catch (importError) {
      toast.error(importError instanceof Error ? importError.message : "抖店账单导入失败");
    } finally {
      setImporting(false);
    }
  };

  const openNewTransfer = () => {
    if (!permission.requirePermission("create")) return;
    if (activeSiteId === "all") return toast.error("请先选择具体场地再登记到账批次");
    setSelectedTransferId("");
    setTransferDialogOpen(true);
  };

  const verifyTransfer = async (transfer: FinanceTransfer) => {
    if (verifyingTransferId || !permission.requirePermission("update")) return;
    if (!confirmWrite("核销", `确认 ${paymentChannelLabel(transfer.channel)} 到对公账户的 ${money(transfer.actualAmount)} 已实际到账。`)) return;
    setVerifyingTransferId(transfer.id);
    try {
      await requestJson("/api/finance/transfers", {
        method: "POST",
        body: JSON.stringify({ action: "verify", id: transfer.id }),
      });
      await loadOverview(true);
      toast.success("到账批次已核销");
    } catch (verifyError) {
      toast.error(verifyError instanceof Error ? verifyError.message : "到账批次核销失败");
    } finally {
      setVerifyingTransferId("");
    }
  };

  const deleteTransfer = async (transfer: FinanceTransfer) => {
    if (!permission.requirePermission("delete")) return;
    if (!confirmWrite("删除", `删除 ${paymentChannelLabel(transfer.channel)} 到账批次 ${money(transfer.actualAmount)}。`)) return;
    try {
      await requestJson("/api/finance/transfers", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id: transfer.id }),
      });
      await loadOverview(true);
      toast.success("到账批次已删除");
    } catch (deleteError) {
      toast.error(deleteError instanceof Error ? deleteError.message : "到账批次删除失败");
    }
  };

  if (!canAccess) {
    return (
      <div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
        当前账户没有财务模块权限。
      </div>
    );
  }

  return (
    <div className="fr-stack">
      <div className="fr-page-head">
        <div>
          <h2>财务台账</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {permission.isAdmin ? "逐单核对订单应收、收款、退款、平台扣费和订单负责人提成" : "逐单核对订单应收、收款、退款和平台扣费"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {permission.canCreate && (
            <Button
              variant="outline"
              onClick={() => {
                if (activeSiteId === "all") return toast.error("请先选择具体场地再导入收款账单");
                if (statementPaymentMethods.length === 0) return toast.error("请先在付款方式管理中配置微信、支付宝或银行卡收款账户");
                setStatementImportOpen(true);
              }}
            >
              <Upload className="size-4" /> 导入收款账单
            </Button>
          )}
          {permission.canCreate && (
            <Button
              variant={csvPanelOpen ? "secondary" : "outline"}
              aria-expanded={csvPanelOpen}
              onClick={() => setCsvPanelOpen((open) => !open)}
            >
              <Upload className="size-4" /> 导入抖店结算
            </Button>
          )}
          <Button variant="outline" size="icon" onClick={() => void loadOverview(true)} disabled={refreshing} aria-label="刷新财务数据" title="刷新财务数据">
            <RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={() => void loadOverview()}>重试</Button>
        </div>
      )}

      {permission.canUpdate && <PaymentProofQueue key={`proof-queue:${state.user?.username}:${activeSiteId}`} siteId={activeSiteId} refreshKey={data} onOpenOrder={(orderId) => { setLedgerMode("orders"); setSelectedOrderId(orderId); }} />}

      {permission.isAdmin && <CommissionSummarySection key={state.user?.username} refreshKey={data} />}

      <section className="order-2 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="选择台账" className="flex flex-wrap items-center gap-1 rounded-lg border bg-card p-1">
              <Button
                size="sm"
                variant={ledgerMode === "orders" ? "default" : "ghost"}
                aria-pressed={ledgerMode === "orders"}
                onClick={() => setLedgerMode("orders")}
                className="h-9"
              >
                <ReceiptText className="size-4" /> 按订单
              </Button>
              <Button
                size="sm"
                variant={ledgerMode === "statements" ? "default" : "ghost"}
                aria-pressed={ledgerMode === "statements"}
                onClick={() => setLedgerMode("statements")}
                className="h-9"
              >
                <FileSpreadsheet className="size-4" /> 收款账单
                {(data?.summary.unmatchedStatementCount ?? 0) > 0 && (
                  <span className="ml-1 rounded-full bg-amber-100 px-1.5 text-[11px] text-amber-800">{data?.summary.unmatchedStatementCount}</span>
                )}
              </Button>
              <Button
                size="sm"
                variant={ledgerMode === "transactions" ? "default" : "ghost"}
                aria-pressed={ledgerMode === "transactions"}
                onClick={() => setLedgerMode("transactions")}
                className="h-9"
              >
                <History className="size-4" /> 资金流水
              </Button>
              <Button
                size="sm"
                variant={ledgerMode === "transfers" ? "default" : "ghost"}
                aria-pressed={ledgerMode === "transfers"}
                onClick={() => setLedgerMode("transfers")}
                className="h-9"
              >
                <Landmark className="size-4" /> 到账批次
              </Button>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
              <label className="relative w-full min-w-0 sm:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label="搜索当前台账"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={ledgerMode === "transfers"
                    ? "账户、银行流水号或备注"
                    : ledgerMode === "statements"
                      ? "支付流水号、付款方、订单或账户"
                      : "订单号、客户或订单负责人"}
                  className="pl-9"
                />
              </label>
              {ledgerMode === "orders" && (
                <Select value={financeFilter} onValueChange={setFinanceFilter}>
                  <SelectTrigger aria-label="财务状态筛选" className="w-full sm:w-36"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部财务状态</SelectItem>
                    <SelectItem value="未核销">未核销</SelectItem>
                    <SelectItem value="部分收款">部分收款</SelectItem>
                    <SelectItem value="待核对">待核对</SelectItem>
                    <SelectItem value="已核销">已核销</SelectItem>
                    <SelectItem value="待退款">待退款</SelectItem>
                    <SelectItem value="有差异">有差异</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {ledgerMode === "transfers" && permission.canCreate && (
                <Button onClick={openNewTransfer}>
                  <Plus className="size-4" />登记到账批次
                </Button>
              )}
            </div>
          </div>

          {loading ? (
            <LoadingRows />
          ) : ledgerMode === "orders" ? (
            filteredOrders.length === 0 ? (
              <EmptyState>没有符合条件的订单财务记录</EmptyState>
            ) : (
              <>
                <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
                  <table className="fr-ledger-orders w-full min-w-[1140px] text-sm [&_td]:px-2.5 [&_th]:whitespace-nowrap [&_th]:px-2.5">
                    <colgroup>
                      <col style={{ width: permission.isAdmin ? "10%" : "18%" }} />
                      <col style={{ width: "16%" }} />
                      <col style={{ width: "9%" }} />
                      <col style={{ width: "9%" }} />
                      <col style={{ width: "8%" }} />
                      <col style={{ width: "7%" }} />
                      <col style={{ width: "7%" }} />
                      <col style={{ width: "8%" }} />
                      {permission.isAdmin && <col style={{ width: "8%" }} />}
                      <col style={{ width: "6%" }} />
                      <col style={{ width: "7%" }} />
                      <col style={{ width: "5%" }} />
                    </colgroup>
                    <thead className="bg-muted/60 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-3 text-left font-semibold">订单</th>
                        <th className="px-3 py-3 text-left font-semibold">客户 / 来源</th>
                        <th className="px-3 py-3 text-left font-semibold">订单负责人</th>
                        <th className="px-3 py-3 text-right font-semibold">订单应收</th>
                        <th className="px-3 py-3 text-right font-semibold">已收</th>
                        <th className="px-3 py-3 text-right font-semibold">已退</th>
                        <th className="px-3 py-3 text-right font-semibold">平台费用</th>
                        <th className="px-3 py-3 text-right font-semibold">余额</th>
                        {permission.isAdmin && <th className="px-3 py-3 text-right font-semibold leading-5">累计个人<br />提成</th>}
                        <th className="px-3 py-3 text-left font-semibold">物流</th>
                        <th className="px-3 py-3 text-left font-semibold">财务</th>
                        <th className="px-3 py-3 text-right font-semibold">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredOrders.map((order) => (
                        <tr key={order.id} className="hover:bg-muted/20">
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <div className="font-semibold tabular-nums">{order.orderNo}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">{order.date}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="max-w-44 truncate font-medium" title={order.customerName}>{order.customerName}</div>
                            <Badge
                              variant="outline"
                              className={`mt-1 h-6 px-2 py-0 text-[12px] font-medium ${orderSourceBadgeClass(order.source)}`}
                            >
                              {orderSourceLabel(order.source)}
                            </Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">{order.contactPerson || "—"}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{money(order.receivable)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{money(order.received)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{money(order.refunded)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{money(order.platformFees)}</td>
                          <td className={`whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums ${order.balance > 0.01 ? "text-amber-700" : order.balance < -0.01 ? "text-rose-700" : ""}`}>
                            {money(order.balance)}
                          </td>
                          {permission.isAdmin && <td className="px-3 py-2.5 text-right">
                            <div className="whitespace-nowrap font-medium tabular-nums">{order.commissionEligible || order.commissionCarriedForward ? money(order.personalCommissionAmount) : "不参与"}</div>
                            <div className="text-xs text-muted-foreground">{order.commissionPolicyLabel || "提成口径暂不可用"}</div>
                            {order.commissionReviewRequired && <div className="mt-1 text-xs text-amber-700" title={order.commissionReviewMessage}>平台退款归属待核对</div>}
                          </td>}
                          <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{order.logisticsStatus}</td>
                          <td className="px-3 py-2.5">
                            <Badge variant="outline" className={financeStatusClass(order.financeStatus)}>
                              {order.financeStatus}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <Button size="sm" variant="outline" className="text-primary" aria-label={`查看订单 ${order.orderNo} 的财务明细`} onClick={() => setSelectedOrderId(order.id)}>
                              明细
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="divide-y rounded-lg border bg-card md:hidden">
                  {filteredOrders.map((order) => (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => setSelectedOrderId(order.id)}
                      className="w-full px-3 py-3 text-left active:bg-muted/40"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate font-medium">{order.orderNo} · {order.customerName}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            <Badge
                              variant="outline"
                              className={`h-6 px-2 py-0 text-[12px] font-medium ${orderSourceBadgeClass(order.source)}`}
                            >
                              {orderSourceLabel(order.source)}
                            </Badge>
                            <span>{order.contactPerson || "未指定订单负责人"}</span>
                            <span>·</span>
                            <span>{order.logisticsStatus}</span>
                          </div>
                        </div>
                        <Badge variant="outline" className={financeStatusClass(order.financeStatus)}>
                          {order.financeStatus}
                        </Badge>
                      </div>
                      <div className={`finance-mobile-two-columns mt-3 grid gap-2 text-xs ${permission.isAdmin ? "grid-cols-4 sm:grid-cols-4" : "grid-cols-3"}`}>
                        <div><div className="text-muted-foreground">订单应收</div><div className="mt-0.5 font-medium">{money(order.receivable)}</div></div>
                        <div><div className="text-muted-foreground">已收</div><div className="mt-0.5 font-medium text-emerald-700">{money(order.received)}</div></div>
                        <div><div className="text-muted-foreground">余额</div><div className="mt-0.5 font-medium">{money(order.balance)}</div></div>
                        {permission.isAdmin && <div><div className="text-muted-foreground">累计个人提成</div><div className="mt-0.5 font-medium">{order.commissionEligible || order.commissionCarriedForward ? money(order.personalCommissionAmount) : "不参与"}</div>{order.commissionReviewRequired && <div className="mt-1 text-xs text-amber-700">平台退款归属待核对</div>}</div>}
                      </div>
                      {permission.isAdmin && <p className="mt-2 text-xs text-muted-foreground">{order.commissionPolicyLabel || "提成口径暂不可用"}</p>}
                    </button>
                  ))}
                </div>
              </>
            )
          ) : ledgerMode === "statements" ? (
            filteredStatements.length === 0 ? (
              <EmptyState>暂无收款账单流水</EmptyState>
            ) : (
              <>
                <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
                  <table className="w-full min-w-[1080px] text-sm">
                    <thead className="bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5 text-left font-medium">交易时间</th>
                        <th className="px-3 py-2.5 text-left font-medium">付款方</th>
                        <th className="px-3 py-2.5 text-left font-medium">支付流水号</th>
                        <th className="px-3 py-2.5 text-left font-medium">渠道 / 账户</th>
                        <th className="px-3 py-2.5 text-right font-medium">金额</th>
                        <th className="px-3 py-2.5 text-left font-medium">关联订单</th>
                        <th className="px-3 py-2.5 text-left font-medium">状态</th>
                        <th className="px-3 py-2.5 text-right font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredStatements.map((statement) => (
                        <tr key={statement.id}>
                          <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{displayDatetime(statement.occurredAt)}</td>
                          <td className="px-3 py-2.5"><div className="font-medium">{statement.payerName || "—"}</div>{statement.notes && <div className="max-w-48 truncate text-xs text-muted-foreground">{statement.notes}</div>}</td>
                          <td className="max-w-52 truncate px-3 py-2.5 font-mono text-xs" title={statement.externalTransactionNo}>{statement.externalTransactionNo || "—"}</td>
                          <td className="px-3 py-2.5"><div>{statement.paymentMethodName || paymentChannelLabel(statement.channel)}</div><div className="max-w-44 truncate text-xs text-muted-foreground">{statement.account}</div></td>
                          <td className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums ${statement.direction === "expense" ? "text-rose-700" : "text-emerald-700"}`}>{statement.direction === "expense" ? "−" : "+"}{money(statement.amount)}</td>
                          <td className="px-3 py-2.5">
                            {statement.matchedOrderId ? <button type="button" className="text-left hover:underline" onClick={() => setSelectedOrderId(statement.matchedOrderId)}><span className="block font-medium">{statement.matchedOrderNo}</span><span className="text-xs text-muted-foreground">{statement.matchedCustomerName} · {statement.matchedContactPerson || "未指定负责人"}</span></button> : <div><span className="text-amber-700">未关联</span><div className="text-xs text-muted-foreground">{statement.candidates.length > 0 ? `${statement.candidates.length} 个候选订单` : statement.matchReason}</div></div>}
                          </td>
                          <td className="px-3 py-2.5"><Badge variant="outline" className={statementStatusClass(statement.matchStatus)}>{statementStatusLabel(statement.matchStatus)}</Badge></td>
                          <td className="px-3 py-2.5 text-right">
                            {statement.matchStatus === "unmatched" && statement.candidates.length > 0 && permission.canUpdate ? <Button size="sm" variant="outline" onClick={() => setSelectedStatementId(statement.id)}><Link2 className="size-3.5" />关联订单</Button> : statement.matchedOrderId ? <Button size="sm" variant="ghost" onClick={() => setSelectedOrderId(statement.matchedOrderId)}>查看订单</Button> : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y rounded-lg border bg-card md:hidden">
                  {filteredStatements.map((statement) => (
                    <div key={statement.id} className="px-3 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0"><div className="font-medium">{statement.payerName || statement.paymentMethodName || "账单流水"}</div><div className="mt-1 truncate font-mono text-xs text-muted-foreground">{statement.externalTransactionNo || "无外部流水号"}</div></div>
                        <div className={`shrink-0 font-semibold ${statement.direction === "expense" ? "text-rose-700" : "text-emerald-700"}`}>{statement.direction === "expense" ? "−" : "+"}{money(statement.amount)}</div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span>{displayDatetime(statement.occurredAt)}</span><span>{statement.paymentMethodName || paymentChannelLabel(statement.channel)}</span><Badge variant="outline" className={statementStatusClass(statement.matchStatus)}>{statementStatusLabel(statement.matchStatus)}</Badge></div>
                      <div className="mt-2 rounded-md bg-muted/40 px-3 py-2 text-sm">{statement.matchedOrderId ? `${statement.matchedOrderNo} · ${statement.matchedCustomerName}` : statement.candidates.length > 0 ? `${statement.candidates.length} 个候选订单待确认` : statement.matchReason}</div>
                      <div className="mt-3 flex justify-end">
                        {statement.matchStatus === "unmatched" && statement.candidates.length > 0 && permission.canUpdate ? <Button size="sm" variant="outline" onClick={() => setSelectedStatementId(statement.id)}><Link2 className="size-3.5" />关联订单</Button> : statement.matchedOrderId ? <Button size="sm" variant="ghost" onClick={() => setSelectedOrderId(statement.matchedOrderId)}>查看订单</Button> : null}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )
          ) : ledgerMode === "transactions" ? (
            filteredTransactions.length === 0 ? (
              <EmptyState>暂无符合条件的手工资金流水</EmptyState>
            ) : (
              <>
              <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-medium">时间</th>
                      <th className="px-3 py-2.5 text-left font-medium">订单</th>
                      <th className="px-3 py-2.5 text-left font-medium">客户 / 订单负责人</th>
                      <th className="px-3 py-2.5 text-left font-medium">类型</th>
                      <th className="px-3 py-2.5 text-right font-medium">金额</th>
                      <th className="px-3 py-2.5 text-left font-medium">渠道 / 账户</th>
                      <th className="px-3 py-2.5 text-left font-medium">核销</th>
                      <th className="px-3 py-2.5 text-left font-medium">备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredTransactions.map((transaction) => (
                      <tr key={`${transaction.orderId}-${transaction.id}`}>
                        <td className="px-3 py-2.5 text-muted-foreground">{displayDatetime(transaction.time)}</td>
                        <td className="px-3 py-2.5 font-medium">{transaction.orderNo}</td>
                        <td className="px-3 py-2.5">
                          <div>{transaction.customerName}</div>
                          <div className="text-xs text-muted-foreground">{transaction.contactPerson || "—"}</div>
                        </td>
                        <td className="px-3 py-2.5">{PAYMENT_LABELS[transaction.type]}</td>
                        <td className={`px-3 py-2.5 text-right font-medium tabular-nums ${transaction.type === "refund" ? "text-rose-700" : "text-emerald-700"}`}>
                          {transaction.type === "refund" ? "−" : "+"}{money(transaction.amount)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div>{transaction.channel ? paymentChannelLabel(transaction.channel) : "未登记渠道"}</div>
                          <div className="text-xs text-muted-foreground">{transaction.account || "未登记账户"}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className={transaction.verificationStatus === "pending" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}>
                            {transaction.verificationStatus === "pending" ? "待核销" : "已核销"}
                          </Badge>
                        </td>
                        <td className="max-w-72 truncate px-3 py-2.5 text-muted-foreground">{transaction.notes || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="divide-y rounded-lg border bg-card md:hidden">
                {filteredTransactions.map((transaction) => (
                  <button
                    key={`${transaction.orderId}-${transaction.id}`}
                    type="button"
                    onClick={() => setSelectedOrderId(transaction.orderId)}
                    className="w-full px-3 py-3 text-left active:bg-muted/40"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-medium">{PAYMENT_LABELS[transaction.type]} · {transaction.orderNo}</div>
                        <div className="mt-1 text-xs text-muted-foreground">{displayDatetime(transaction.time)}</div>
                      </div>
                      <div className={`shrink-0 font-semibold tabular-nums ${transaction.type === "refund" ? "text-rose-700" : "text-emerald-700"}`}>
                        {transaction.type === "refund" ? "−" : "+"}{money(transaction.amount)}
                      </div>
                    </div>
                    <div className="mt-2 text-xs text-muted-foreground">
                      {transaction.customerName} · {transaction.contactPerson || "未指定订单负责人"}
                    </div>
                    {(transaction.channel || transaction.account || transaction.notes || transaction.proof.length > 0) && (
                      <div className="mt-1 truncate text-xs text-muted-foreground">
                        {[transaction.channel ? paymentChannelLabel(transaction.channel) : "", transaction.account, transaction.verificationStatus === "pending" ? "待核销" : "已核销", transaction.notes, transaction.proof.length > 0 ? `凭证 ${transaction.proof.length} 张` : ""].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </button>
                ))}
              </div>
              </>
            )
          ) : filteredTransfers.length === 0 ? (
            <EmptyState>暂无到账批次记录</EmptyState>
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
                <table className="w-full min-w-[980px] text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-medium">到账时间</th>
                      <th className="px-3 py-2.5 text-left font-medium">渠道</th>
                      <th className="px-3 py-2.5 text-left font-medium">转出账户</th>
                      <th className="px-3 py-2.5 text-left font-medium">对公到账账户</th>
                      <th className="px-3 py-2.5 text-right font-medium">渠道应到账</th>
                      <th className="px-3 py-2.5 text-right font-medium">实际到账</th>
                      <th className="px-3 py-2.5 text-right font-medium">差异</th>
                      <th className="px-3 py-2.5 text-left font-medium">状态</th>
                      <th className="px-3 py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredTransfers.map((transfer) => (
                      <tr key={transfer.id}>
                        <td className="px-3 py-2.5 text-muted-foreground">{displayDatetime(transfer.transferredAt)}</td>
                        <td className="px-3 py-2.5 font-medium">{paymentChannelLabel(transfer.channel)}</td>
                        <td className="px-3 py-2.5">{transfer.sourceAccount}</td>
                        <td className="px-3 py-2.5">{transfer.targetAccount}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{money(transfer.expectedAmount)}</td>
                        <td className="px-3 py-2.5 text-right font-medium tabular-nums">{money(transfer.actualAmount)}</td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${Math.abs(transfer.difference) > 0.01 ? "text-amber-700" : "text-muted-foreground"}`}>
                          {adjustmentMoney(transfer.difference)}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className={transfer.status === "verified" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>
                            {transfer.status === "verified" ? "已核销" : "待核销"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="flex justify-end gap-1">
                            {transfer.status === "pending" && permission.canUpdate && (
                              <Button size="sm" variant="outline" onClick={() => void verifyTransfer(transfer)} disabled={verifyingTransferId === transfer.id}>
                                {verifyingTransferId === transfer.id && <Loader2 className="size-3.5 animate-spin" />}
                                核销
                              </Button>
                            )}
                            {transfer.status === "pending" && permission.canUpdate && (
                              <Button size="icon" variant="ghost" className="size-8" title="修改到账批次" onClick={() => { setSelectedTransferId(transfer.id); setTransferDialogOpen(true); }}>
                                <Pencil className="size-3.5" />
                              </Button>
                            )}
                            {transfer.status === "pending" && permission.canDelete && (
                              <Button size="icon" variant="ghost" className="size-8 text-rose-600" title="删除到账批次" onClick={() => void deleteTransfer(transfer)}>
                                <Trash2 className="size-3.5" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="divide-y rounded-lg border bg-card md:hidden">
                {filteredTransfers.map((transfer) => (
                  <div key={transfer.id} className="px-3 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium">{paymentChannelLabel(transfer.channel)} · {money(transfer.actualAmount)}</div>
                        <div className="mt-1 truncate text-xs text-muted-foreground">{transfer.sourceAccount} → {transfer.targetAccount}</div>
                      </div>
                      <Badge variant="outline" className={transfer.status === "verified" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>
                        {transfer.status === "verified" ? "已核销" : "待核销"}
                      </Badge>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                      <div><span className="text-muted-foreground">渠道应到</span><div className="font-medium">{money(transfer.expectedAmount)}</div></div>
                      <div><span className="text-muted-foreground">差异</span><div className="font-medium">{adjustmentMoney(transfer.difference)}</div></div>
                      <div><span className="text-muted-foreground">到账时间</span><div className="font-medium">{displayDatetime(transfer.transferredAt)}</div></div>
                    </div>
                    <div className="mt-3 flex justify-end gap-1">
                      {transfer.status === "pending" && permission.canUpdate && (
                        <Button size="sm" variant="outline" onClick={() => void verifyTransfer(transfer)}>核销</Button>
                      )}
                      {transfer.status === "pending" && permission.canUpdate && (
                        <Button size="sm" variant="ghost" onClick={() => { setSelectedTransferId(transfer.id); setTransferDialogOpen(true); }}>修改</Button>
                      )}
                      {transfer.status === "pending" && permission.canDelete && (
                        <Button size="icon" variant="ghost" className="size-8 text-rose-600" onClick={() => void deleteTransfer(transfer)} title="删除到账批次"><Trash2 className="size-3.5" /></Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
      </section>

      {csvPanelOpen && (
        <div className="order-1 flex flex-col gap-4">
          <section className="rounded-lg border bg-card">
            <div className="flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold">导入抖店结算 CSV</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  预览确认后自动写回对应订单；同一文件和重复结算行不会重复写入。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="size-4" /> 选择 CSV
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(event) => event.target.files?.[0] && void chooseCsv(event.target.files[0])}
                />
                <Button size="sm" onClick={previewCsv} disabled={!csvFile || previewing}>
                  {previewing ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
                  解析预览
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setCsvPanelOpen(false)}
                  title="收起导入"
                >
                  <X className="size-4" />
                </Button>
              </div>
            </div>
            <div className="px-4 py-3">
              {csvFile ? (
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{csvFile.name}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {(csvFile.size / 1024).toFixed(1)} KB · 当前场地 {activeSiteId}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      setCsvFile(null);
                      setCsvText("");
                      setPreview(null);
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }}
                    title="移除文件"
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ) : (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  尚未选择抖店结算文件
                </div>
              )}
            </div>
          </section>

          {preview && (
            <section className="rounded-lg border bg-card">
              <div className="flex flex-col gap-3 border-b px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  <span>记录 <strong>{preview.rowCount}</strong></span>
                  <span className="text-emerald-700">已匹配 <strong>{preview.matchedCount}</strong></span>
                  <span className="text-rose-700">未匹配 <strong>{preview.unmatchedCount}</strong></span>
                  <span className="text-muted-foreground">重复 <strong>{preview.duplicateCount}</strong></span>
                  <span>净结算 <strong>{money(preview.totals.settlementAmount)}</strong></span>
                </div>
                <Button
                  size="sm"
                  onClick={importCsv}
                  disabled={importing || preview.duplicateFile || !permission.canCreate}
                >
                  {importing ? <Loader2 className="size-4 animate-spin" /> : <FileCheck2 className="size-4" />}
                  {preview.duplicateFile ? "该文件已导入" : "确认导入"}
                </Button>
              </div>
              {(preview.unmatchedCount > 0 || preview.formulaMismatchCount > 0 || preview.errors.length > 0) && (
                <div className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-800">
                  未匹配 {preview.unmatchedCount} 条，公式异常 {preview.formulaMismatchCount} 条，解析提示 {preview.errors.length} 条；可导入后继续在下方核对。
                </div>
              )}
              <div className="max-h-80 overflow-auto">
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">抖音订单</th>
                      <th className="px-3 py-2 text-left font-medium">系统订单</th>
                      <th className="px-3 py-2 text-left font-medium">商品</th>
                      <th className="px-3 py-2 text-right font-medium">收入</th>
                      <th className="px-3 py-2 text-right font-medium">退款</th>
                      <th className="px-3 py-2 text-right font-medium">平台费用</th>
                      <th className="px-3 py-2 text-right font-medium">净结算</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.rows.map((row) => (
                      <tr key={`${row.rowNumber}-${row.externalOrderNo}`} className={row.duplicate ? "text-muted-foreground" : ""}>
                        <td className="px-3 py-2 font-mono text-xs">{row.externalOrderNo}</td>
                        <td className="px-3 py-2">
                          {row.matchedOrderNo || <span className="text-rose-700">未匹配</span>}
                          {row.duplicate && <span className="ml-2 text-xs">重复</span>}
                        </td>
                        <td className="max-w-72 truncate px-3 py-2">{row.productName}</td>
                        <td className="px-3 py-2 text-right">{money(row.incomeTotal)}</td>
                        <td className="px-3 py-2 text-right text-rose-700">{money(row.refundTotal)}</td>
                        <td className="px-3 py-2 text-right">{money(row.platformFees)}</td>
                        <td className="px-3 py-2 text-right font-medium">{money(row.settlementAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <div>
            <h3 className="text-sm font-semibold">需要人工核对</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              这里只保留金额有差异或未找到系统订单的记录；正常匹配结果已自动写入订单台账。
            </p>
          </div>

          {loading ? (
            <LoadingRows />
          ) : unresolvedReconciliations.length === 0 ? (
            <EmptyState>当前没有需要人工核对的抖店结算记录</EmptyState>
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
                <table className="w-full min-w-[1040px] text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-medium">抖音订单</th>
                      <th className="px-3 py-2.5 text-left font-medium">系统订单</th>
                      <th className="px-3 py-2.5 text-left font-medium">结算时间</th>
                      <th className="px-3 py-2.5 text-right font-medium">系统应收</th>
                      <th className="px-3 py-2.5 text-right font-medium">平台收入</th>
                      <th className="px-3 py-2.5 text-right font-medium">退款</th>
                      <th className="px-3 py-2.5 text-right font-medium">平台费用</th>
                      <th className="px-3 py-2.5 text-right font-medium">净结算</th>
                      <th className="px-3 py-2.5 text-right font-medium">差异</th>
                      <th className="px-3 py-2.5 text-left font-medium">状态</th>
                      <th className="px-3 py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {unresolvedReconciliations.map((row) => (
                      <tr key={row.externalOrderNo}>
                        <td className="px-3 py-2.5 font-mono text-xs">{row.externalOrderNo}</td>
                        <td className="px-3 py-2.5">{row.internalOrderNo || "—"}</td>
                        <td className="px-3 py-2.5 text-muted-foreground">{displayDatetime(row.settlementTime)}</td>
                        <td className="px-3 py-2.5 text-right">{row.systemReceivable == null ? "—" : money(row.systemReceivable)}</td>
                        <td className="px-3 py-2.5 text-right">{money(row.incomeTotal)}</td>
                        <td className="px-3 py-2.5 text-right text-rose-700">{money(row.refundTotal)}</td>
                        <td className="px-3 py-2.5 text-right">{money(row.platformFees)}</td>
                        <td className="px-3 py-2.5 text-right font-medium">{money(row.settlementAmount)}</td>
                        <td className={`px-3 py-2.5 text-right font-medium ${Math.abs(row.difference ?? 0) > 0.01 ? "text-amber-700" : ""}`}>
                          {row.difference == null ? "—" : money(row.difference)}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className={reconciliationStatusClass(row.status)}>
                            {row.status}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {row.status === "未匹配" && permission.canUpdate ? (
                            <Button size="sm" variant="outline" onClick={() => setSelectedReconciliationNo(row.externalOrderNo)}>
                              <Link2 className="size-3.5" />关联订单
                            </Button>
                          ) : row.internalOrderId ? (
                            <Button size="sm" variant="ghost" onClick={() => setSelectedOrderId(row.internalOrderId)}>查看订单</Button>
                          ) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="divide-y rounded-lg border bg-card md:hidden">
                {unresolvedReconciliations.map((row) => (
                  <div key={row.externalOrderNo} className="px-3 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs">{row.externalOrderNo}</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {row.internalOrderNo || "未关联系统订单"} · {displayDatetime(row.settlementTime)}
                        </div>
                      </div>
                      <Badge variant="outline" className={reconciliationStatusClass(row.status)}>
                        {row.status}
                      </Badge>
                    </div>
                    <div className="finance-mobile-three-columns mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div><div className="text-muted-foreground">平台收入</div><div className="mt-0.5 font-medium">{money(row.incomeTotal)}</div></div>
                      <div><div className="text-muted-foreground">平台费用</div><div className="mt-0.5 font-medium">{money(row.platformFees)}</div></div>
                      <div><div className="text-muted-foreground">净结算</div><div className="mt-0.5 font-medium">{money(row.settlementAmount)}</div></div>
                    </div>
                    <div className={`mt-2 text-xs ${Math.abs(row.difference ?? 0) > 0.01 ? "text-amber-700" : "text-muted-foreground"}`}>
                      系统应收 {row.systemReceivable == null ? "—" : money(row.systemReceivable)} · 差异 {row.difference == null ? "—" : money(row.difference)}
                    </div>
                    <div className="mt-3 flex justify-end">
                      {row.status === "未匹配" && permission.canUpdate ? (
                        <Button size="sm" variant="outline" onClick={() => setSelectedReconciliationNo(row.externalOrderNo)}>
                          <Link2 className="size-3.5" />关联订单
                        </Button>
                      ) : row.internalOrderId ? (
                        <Button size="sm" variant="ghost" onClick={() => setSelectedOrderId(row.internalOrderId)}>查看订单</Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {(data?.importBatches.length ?? 0) > 0 && (
            <section className="border-t pt-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <History className="size-4" /> 最近导入
              </div>
              <div className="divide-y rounded-lg border bg-card">
                {data?.importBatches.slice(0, 8).map((batch) => (
                  <div key={batch.id} className="flex flex-col gap-1 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{batch.fileName}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {displayDatetime(batch.importedAt)} · {batch.importedBy}
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {batch.rowCount} 条 · 匹配 {batch.matchedCount} · 未匹配 {batch.unmatchedCount} · 重复 {batch.duplicateCount}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <OrderFinanceDialog
        onOpenOrder={onOpenOrder}
        order={selectedOrder}
        open={!!selectedOrder}
        onOpenChange={(open) => {
          if (!open) setSelectedOrderId("");
        }}
        onRefresh={() => loadOverview(true)}
      />

      <ReconciliationLinkDialog
        row={selectedReconciliation}
        orders={data?.orders ?? []}
        siteId={activeSiteId}
        open={!!selectedReconciliation}
        onOpenChange={(open) => {
          if (!open) setSelectedReconciliationNo("");
        }}
        onLinked={() => loadOverview(true)}
      />

      <StatementImportDialog
        open={statementImportOpen}
        siteId={activeSiteId}
        paymentMethods={statementPaymentMethods}
        onOpenChange={setStatementImportOpen}
        onImported={() => loadOverview(true)}
      />

      <StatementLinkDialog
        statement={selectedStatement}
        orders={data?.orders ?? []}
        open={!!selectedStatement}
        onOpenChange={(open) => {
          if (!open) setSelectedStatementId("");
        }}
        onLinked={() => loadOverview(true)}
      />

      <TransferDialog
        transfer={selectedTransfer}
        importBatches={data?.importBatches ?? []}
        transfers={data?.transfers ?? []}
        siteId={activeSiteId}
        open={transferDialogOpen}
        onOpenChange={(open) => {
          setTransferDialogOpen(open);
          if (!open) setSelectedTransferId("");
        }}
        onSaved={() => loadOverview(true)}
      />

    </div>
  );
}
