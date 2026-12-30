import { usePermission } from "../utils/permissions";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  Check,
  CheckCheck,
  CheckCircle2,
  ExternalLink,
  FilterX,
  FileUser,
  Inbox,
  Loader2,
  MapPin,
  PencilLine,
  Plus,
  RefreshCw,
  Trash2,
  Eye,
  UserRound,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  useStore,
  type Order,
  type PurchaseBatch,
  type Shipment,
  type StockItem,
  type StockPriceMode,
} from "../store";
import { authJsonHeaders } from "../utils/authSession";
import {
  NoticePaymentProof as OrderPaymentProofPanel,
  NoticeOwnerAssignment as OrderOwnerAssignmentPanel,
  NoticeNewCustomer as NewCustomerApprovalPanel,
} from "../viewModules";
import {
  createLatestRequestCoordinator,
  mergeNewCustomerApproval,
  projectStockChangeItems,
  profileApprovalActionReady,
  profileApprovalDetailsReady,
  profileAttachmentChangeKind,
  stockApprovalActionReady,
  stockApprovalDetailsReady,
  stockApprovalReviewState,
  stockApprovalSnapshotIdentityFields,
  stockApprovalPriceModeLabel,
  type NewCustomerApprovalDetail,
  type StockApprovalComparableItem,
} from "../utils/notificationCenter";
import type { NewCustomerApprovalUpdatedOrder } from "./NewCustomerApprovalPanel";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { CustomerApprovalNotice, customerApprovalLabel } from "./CustomerApprovalNotice";
import { REST_NOTICE, ScheduleApprovalNotice } from "./ScheduleApprovalNotice";
import { mergeOwnerAssignmentForSession } from "../utils/orderOwnerAssignment";
import { mergeNewCustomerLink } from "../utils/newCustomerLink";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { usePrivatePersonnelAttachmentPreview } from "./PrivatePersonnelAttachmentPreview";
import { createNotificationReadingState, type NotificationReadingState } from "../utils/notificationReadingPosition";
import { useNotificationReadingPosition } from "../utils/useNotificationReadingPosition";

type StockApprovalLinkedOrder = {
  id: string;
  orderNo: string;
  status: string;
  source: string;
};

type StockApprovalItemDetail = {
  stockItemId: string;
  code: string;
  rawCode?: string;
  productId?: string;
  productName?: string;
  speciesName?: string;
  size?: string;
  origin?: string;
  imageUrl?: string;
  subTankId?: string;
  tankName?: string;
  batchId?: string;
  batchNo?: string;
  batchDate?: string;
  supplier?: string;
  inDate?: string;
  status?: string;
  sold?: boolean;
  lost?: boolean;
  basePrice?: number;
  priceMode?: StockPriceMode;
  priceOverridden?: boolean;
  commissionRate?: number;
  lossDate?: string;
  lossReason?: string;
  lossProofCount?: number;
  notes?: string;
  siteId?: string;
  missing?: boolean;
  linkedOrders?: StockApprovalLinkedOrder[];
};

type StockDeletionApprovalDetails = {
  type: "stock_delete";
  reviewComplete?: boolean;
  reviewError?: string;
  requestedCount: number;
  availableCount: number;
  items: StockApprovalItemDetail[];
};

type StockChangeApprovalRow = {
  productId: string;
  productName: string;
  speciesName?: string;
  size?: string;
  origin?: string;
  batchId?: string;
  batchNo: string;
  batchDate?: string;
  supplier?: string;
  addCount: number;
  removeCount: number;
  updateCount: number;
};

type StockChangeApprovalDetails = {
  type: "stock_change";
  schemaVersion?: number;
  reviewComplete?: boolean;
  reviewError?: string;
  requestedCount: number;
  totals: { addCount: number; removeCount: number; updateCount: number };
  tanks: Array<{
    subTankId: string;
    tankName: string;
    addCount: number;
    removeCount: number;
    updateCount: number;
    rows: StockChangeApprovalRow[];
  }>;
  batches: Array<{
    batchId?: string;
    batchNo: string;
    batchDate?: string;
    supplier?: string;
    origins?: string[];
    addCount: number;
    removeCount: number;
    updateCount: number;
  }>;
  items: Array<{
    operation: "add" | "remove" | "update";
    stockItemId: string;
    before?: StockApprovalItemDetail | null;
    after?: StockApprovalItemDetail | null;
    lossProofChanged?: boolean;
  }>;
};

type StockApprovalDetails = StockDeletionApprovalDetails | StockChangeApprovalDetails;

type PersonnelProfileAttachment = {
  id: string;
  kind: string;
  originalName?: string;
  mime?: string;
  size?: number;
};

type PersonnelProfileChange = {
  field: string;
  label: string;
  section: string;
  beforeValue?: string;
  afterValue?: string;
  sensitive?: boolean;
  beforeAttachment?: PersonnelProfileAttachment | null;
  afterAttachment?: PersonnelProfileAttachment | null;
};

type StationNotification = {
  id: string;
  type: "credit_sale_confirmation" | "stock_approval" | "approval_result" | string;
  status: "pending" | "completed";
  resolution?: string;
  title: string;
  message: string;
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
  updatedAt?: string;
  readAt?: string;
  recipientUsername: string;
  recipientName: string;
  orderId?: string;
  orderNo?: string;
  siteId?: string;
  requiredOutstandingAmount?: number;
  canApprove?: boolean;
  approvalRequestId?: string;
  approvalAction?: string;
  notificationRole?: "approver" | "requester" | "assignee";
  ownerAssignmentRequestId?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  resolutionNote?: string;
  stockDetails?: StockApprovalDetails | null;
  profileRequestId?: string;
  profileChanges?: PersonnelProfileChange[];
  newCustomerReview?: NewCustomerApprovalDetail;
};

type NotificationFilter = "all" | "unread" | "pending" | "completed";

type NotificationFacet = {
  value: string;
  label: string;
};

type NotificationRefreshDetail = {
  source?: "notification-center";
  unreadCount?: number;
};

function mergeEntityChanges<T extends { id: string }>(
  current: T[],
  updates: T[] = [],
  deleteIds: string[] = []
): T[] {
  const deleted = new Set(deleteIds.map(String));
  const updatesById = new Map(updates.map((item) => [String(item.id), item]));
  const currentIds = new Set(current.map((item) => String(item.id)));
  const merged = current
    .filter((item) => !deleted.has(String(item.id)))
    .map((item) => updatesById.get(String(item.id)) ?? item);
  for (const update of updates) {
    if (!currentIds.has(String(update.id)) && !deleted.has(String(update.id))) merged.push(update);
  }
  return merged;
}

function formatNotificationTime(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace("T", " ").slice(0, 16);
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function notificationResultLabel(notification: StationNotification): string {
  if (notification.type === "sold_fish_condition") return notification.readAt ? "已读" : "未读提醒";
  if (notification.type === "credit_sale_confirmation") return "旧赊销审批已停用";
  if (notification.type === "payment_proof" && notification.status === "pending") return "凭证待核验";
  if (notification.type === "order_owner_assignment") {
    if (notification.status === "pending") return "待负责人确认";
    return ({ accepted: "已确认接手", rejected: "已拒绝接手", cancelled: "已撤回或失效" } as Record<string, string>)[notification.resolution || ""] || "已处理";
  }
  if (notification.status === "pending") {
    return notification.type === REST_NOTICE || Boolean(customerApprovalLabel(notification.type)) || ["stock_approval", "credit_sale_confirmation", "personnel_profile_approval", "new_customer_approval"].includes(notification.type)
      ? "待审批"
      : "待处理";
  }
  return {
    approved: "已批准",
    rejected: "已驳回",
    credit_confirmed: "已确认赊销",
    finance_verified: "财务已核销",
    platform_exempt: "平台免核销",
    offline_credit: "线下默认赊销",
    order_updated: "订单已更新",
    order_deleted: "订单已删除",
    reassigned: "已转交",
  }[notification.resolution ?? ""] ?? "已处理";
}

function notificationTypeKey(notification: StationNotification): string {
  if (notification.type === "stock_approval") {
    return `stock_approval:${notification.approvalAction || "stock_change"}`;
  }
  return notification.type || "system";
}

function notificationTypeLabel(notification: StationNotification): string {
  const customerLabel = customerApprovalLabel(notification.type);
  if (customerLabel) return customerLabel;
  if (notification.type === REST_NOTICE) return "休息日调整审批";
  if (notification.type === "sold_fish_condition") return "订单鱼只状态";
  if (notification.type === "stock_approval") {
    return {
      delete_stock: "库存删除",
      update_stock: "库存修改",
      add_stock_to_old_batch: "超时批次入库",
      inventory_adjustment: "盘库调整",
      mixed_stock_change: "库存综合变更",
      stock_change: "库存变更",
    }[notification.approvalAction ?? ""] ?? "库存审批";
  }
  if (notification.type === "approval_result") return "审批结果";
  if (notification.type === "credit_sale_confirmation") return "历史赊销确认";
  if (notification.type === "payment_proof") return "付款凭证核验";
  if (notification.type === "personnel_profile_approval") return "人员资料审批";
  if (notification.type === "new_customer_approval") return "新客首单审批";
  if (notification.type === "order_owner_assignment") return "负责人转交确认";
  return "系统消息";
}

function formatAttachmentSize(value?: number): string {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const PROFILE_ATTACHMENT_CHANGE_COPY = {
  added: { label: "新增附件", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  replaced: { label: "替换附件", className: "border-sky-200 bg-sky-50 text-sky-700" },
  removed: { label: "删除附件", className: "border-red-200 bg-red-50 text-red-700" },
  unchanged: { label: "附件未变", className: "border-slate-200 bg-slate-50 text-slate-700" },
} as const;

function ProfileAttachmentSnapshot({
  heading,
  attachment,
  requested,
  download,
  busy,
  disabled,
  onAccess,
}: {
  heading: string;
  attachment: PersonnelProfileAttachment | null | undefined;
  requested: boolean;
  download: boolean;
  busy: boolean;
  disabled: boolean;
  onAccess: (attachment: PersonnelProfileAttachment, download: boolean) => void;
}) {
  return (
    <div className={`min-w-0 rounded-md border px-3 py-3 ${requested ? "border-sky-200 bg-sky-50/70" : "bg-muted/30"}`}>
      <div className={`text-[11px] font-medium ${requested ? "text-sky-800" : "text-muted-foreground"}`}>{heading}</div>
      {attachment ? (
        <div className="mt-2 grid gap-2">
          <div className="min-w-0">
            <div className="font-medium [overflow-wrap:anywhere]">{attachment.originalName || "资料附件"}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              {[attachment.mime, formatAttachmentSize(attachment.size)].filter(Boolean).join(" · ") || "受保护附件"}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 w-full"
            disabled={disabled}
            aria-label={`${heading}：在线预览附件`}
            onClick={() => onAccess(attachment, download)}
          >
            {busy
              ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              : <Eye className="size-3.5" aria-hidden="true" />}
            {busy ? "读取中" : "在线预览"}
          </Button>
        </div>
      ) : (
        <div className={`mt-2 rounded border border-dashed px-3 py-4 text-center text-sm ${requested ? "border-sky-200 text-sky-800" : "text-muted-foreground"}`}>
          {requested ? "申请删除，不再保留附件" : "当前档案未上传附件"}
        </div>
      )}
    </div>
  );
}

function actorLabel(name?: string, username?: string): string {
  const safeName = String(name ?? "").trim();
  const safeUsername = String(username ?? "").trim();
  if (safeName && safeUsername && safeName !== safeUsername) return `${safeName}（${safeUsername}）`;
  return safeName || safeUsername || "系统";
}

function notificationSenderKey(notification: StationNotification): string {
  const username = String(notification.createdBy ?? "").trim();
  const name = String(notification.createdByName ?? "").trim();
  return username || (name ? `name:${name}` : "system");
}

function notificationDateKey(notification: StationNotification): string {
  const value = notification.updatedAt || notification.createdAt;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? "").slice(0, 10);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function stockStatusLabel(status?: string): string {
  return {
    healthy: "正常",
    feeding: "开口",
    sick: "疾病",
  }[String(status ?? "")] ?? "状态未知";
}

function reviewValue(value: unknown): string {
  const normalized = String(value ?? "").trim();
  return normalized || "未填写";
}

function stockProductReviewValue(item?: StockApprovalComparableItem | null): string {
  if (!item) return "未填写";
  const values = [item.productName, item.speciesName, item.size, item.origin]
    .map((value) => String(value ?? "").trim())
    .filter((value, index, all) => value && all.indexOf(value) === index);
  return values.join(" · ") || reviewValue(item.productId);
}

function stockBatchReviewValue(item?: StockApprovalComparableItem | null): string {
  if (!item) return "未填写";
  const values = [item.batchNo, item.supplier]
    .map((value) => String(value ?? "").trim())
    .filter((value, index, all) => value && all.indexOf(value) === index);
  return values.join(" · ") || reviewValue(item.batchId);
}

function stockMoneyReviewValue(value: unknown): string {
  if (value === "" || value == null) return "未填写";
  const amount = Number(value);
  return Number.isFinite(amount) ? `¥${amount.toFixed(2)}` : reviewValue(value);
}

function stockCountReviewValue(value: unknown): string {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? `${count} 份` : "无";
}

function stockCodeReviewValue(item: StockApprovalComparableItem): string {
  const value = Object.prototype.hasOwnProperty.call(item, "rawCode") ? item.rawCode : item.code;
  return reviewValue(value);
}

function StockItemReviewSnapshot({
  heading,
  item,
}: {
  heading: string;
  item: StockApprovalComparableItem | null;
}) {
  if (!item) {
    return (
      <div className="rounded-md border border-dashed bg-muted/20 px-3 py-4 text-sm text-muted-foreground">
        <div className="text-xs font-medium">{heading}</div>
        <div className="mt-2">库存快照缺失</div>
      </div>
    );
  }
  const fields: Array<[string, string]> = [
    ...stockApprovalSnapshotIdentityFields(item).map((field) => [field.label, field.value] as [string, string]),
    ["商品", stockProductReviewValue(item)],
    ["缸位", reviewValue(item.tankName ?? item.subTankId)],
    ["批次", stockBatchReviewValue(item)],
    ["入库日期", reviewValue(item.inDate)],
    ["状态", stockStatusLabel(String(item.status ?? ""))],
    ["已售", item.sold === true ? "是" : "否"],
    ["损耗", item.lost === true ? "是" : "否"],
    ["售价", stockMoneyReviewValue(item.basePrice)],
    ["价格来源", stockApprovalPriceModeLabel(item.priceMode)],
    ["特殊售价", item.priceOverridden === true ? "是" : "否"],
    ["损耗日期", reviewValue(item.lossDate)],
    ["损耗原因", reviewValue(item.lossReason)],
    ["损耗凭证", stockCountReviewValue(item.lossProofCount)],
    ["鱼码", stockCodeReviewValue(item)],
    ["备注", reviewValue(item.notes)],
  ];
  return (
    <div className="rounded-md border bg-muted/20 px-3 py-3">
      <div className="text-xs font-semibold text-muted-foreground">{heading}</div>
      <dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 break-words whitespace-pre-wrap">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function notifyNotificationRefresh(unreadCount?: number) {
  window.dispatchEvent(new CustomEvent<NotificationRefreshDetail>("fishroom:notifications-refresh", {
    detail: {
      source: "notification-center",
      ...(Number.isFinite(unreadCount) ? { unreadCount } : {}),
    },
  }));
}

export function useNotificationUnreadCount(username: string) {
  const [unreadCount, setUnreadCount] = useState(0);
  const sequence = useRef(0);

  const loadUnreadCount = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await fetch("/api/notifications?limit=1&countOnly=1", { headers: authJsonHeaders() });
      const result = await response.json().catch(() => ({}));
      if (request !== sequence.current || !response.ok || !result.ok) return;
      setUnreadCount(Math.max(0, Number(result.unreadCount ?? 0)));
    } catch {
      // The indicator stays silent when the background refresh is unavailable.
    }
  }, []);

  useEffect(() => {
    setUnreadCount(0);
    void loadUnreadCount();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadUnreadCount();
    }, 30_000);
    const refresh = (event: Event) => {
      const nextUnreadCount = Number((event as CustomEvent<NotificationRefreshDetail>).detail?.unreadCount);
      if (Number.isFinite(nextUnreadCount)) {
        sequence.current++;
        setUnreadCount(Math.max(0, nextUnreadCount));
        return;
      }
      void loadUnreadCount();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void loadUnreadCount();
    };
    window.addEventListener("fishroom:notifications-refresh", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      sequence.current++;
      window.clearInterval(timer);
      window.removeEventListener("fishroom:notifications-refresh", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [loadUnreadCount, username]);

  return unreadCount;
}

export function NotificationNavBadge({ unreadCount }: { unreadCount: number }) {
  if (unreadCount <= 0) return null;
  return (
    <span
      className="ml-auto flex min-w-5 shrink-0 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-semibold leading-5 text-white"
      aria-label={`${unreadCount} 条未读站内信`}
    >
      {unreadCount > 99 ? "99+" : unreadCount}
    </span>
  );
}

const detailLoading = <p className="py-4 text-sm text-muted-foreground" role="status">正在加载详情…</p>;

type NotificationCenterProps = {
  onOpenOrder: (orderId: string, siteId?: string) => void;
  onOpenFinance?: (orderId: string, siteId?: string) => void;
  financeOnDesktopOnly?: boolean;
  readingState?: NotificationReadingState;
};

export function NotificationCenterView(props: NotificationCenterProps) {
  const { state, activeSiteId } = useStore();
  const context = JSON.stringify([activeSiteId, state.user?.username, state.user?.role, state.user?.visibleSiteIds, state.user?.account, captureNewCustomerSession()?.key]);
  const localState = useRef({ context, value: createNotificationReadingState() });
  if (localState.current.context !== context) localState.current = { context, value: createNotificationReadingState() };
  return <NotificationCenterContent key={context} {...props} readingState={props.readingState || localState.current.value} />;
}

function NotificationCenterContent({ onOpenOrder, onOpenFinance, financeOnDesktopOnly = false, readingState }: NotificationCenterProps & { readingState: NotificationReadingState }) {
  const { state, setState } = useStore();
  const financePermission = usePermission("finance");
  const viewerRef = useRef(state.user);
  viewerRef.current = state.user;
  const notificationRequestSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [notificationLoadError, setNotificationLoadError] = useState("");
  const [notifications, setNotifications] = useState<StationNotification[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<NotificationFilter>(readingState.filters.filter);
  const [startDate, setStartDate] = useState(readingState.filters.startDate);
  const [endDate, setEndDate] = useState(readingState.filters.endDate);
  const [typeFilter, setTypeFilter] = useState(readingState.filters.typeFilter);
  const [senderFilter, setSenderFilter] = useState(readingState.filters.senderFilter);
  useLayoutEffect(() => {
    readingState.filters = { filter, startDate, endDate, typeFilter, senderFilter };
  }, [readingState, filter, startDate, endDate, typeFilter, senderFilter]);
  const [proofNotification, setProofNotification] = useState<StationNotification | null>(null);
  useEffect(() => { setProofNotification(null); }, [state.user?.username, state.user?.role, state.user?.visibleSiteIds]);
  const [selectedApproval, setSelectedApproval] = useState<StationNotification | null>(null);
  const [approvalDecision, setApprovalDecision] = useState<"approve" | "reject" | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [processingApproval, setProcessingApproval] = useState(false);
  const [loadingApprovalDetails, setLoadingApprovalDetails] = useState(false);
  const [approvalDetailError, setApprovalDetailError] = useState("");
  const [loadedStockDetailNotificationId, setLoadedStockDetailNotificationId] = useState("");
  const [selectedProfileApproval, setSelectedProfileApproval] = useState<StationNotification | null>(null);
  const [selectedNewCustomerApproval, setSelectedNewCustomerApproval] = useState<StationNotification | null>(null);
  const [selectedScheduleApproval, setSelectedScheduleApproval] = useState<StationNotification | null>(null);
  const [selectedCustomerApproval, setSelectedCustomerApproval] = useState<StationNotification | null>(null);
  const [selectedOwnerAssignment, setSelectedOwnerAssignment] = useState<StationNotification | null>(null);
  const [profileDecision, setProfileDecision] = useState<"approve" | "reject" | null>(null);
  const [profileNote, setProfileNote] = useState("");
  const [processingProfileApproval, setProcessingProfileApproval] = useState(false);
  const [loadingProfileDetails, setLoadingProfileDetails] = useState(false);
  const [profileDetailError, setProfileDetailError] = useState("");
  const [loadedProfileDetailNotificationId, setLoadedProfileDetailNotificationId] = useState("");
  const attachmentPreview = usePrivatePersonnelAttachmentPreview(selectedProfileApproval?.id || "");
  const accessingProfileAttachmentId = attachmentPreview.loadingId;
  const stockDetailRequestCoordinator = useMemo(() => createLatestRequestCoordinator(), []);
  const profileDetailRequestCoordinator = useMemo(() => createLatestRequestCoordinator(), []);

  const typeOptions = useMemo<NotificationFacet[]>(() => {
    const options = new Map<string, string>();
    notifications.forEach((notification) => {
      options.set(notificationTypeKey(notification), notificationTypeLabel(notification));
    });
    return [...options.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
  }, [notifications]);
  const senderOptions = useMemo<NotificationFacet[]>(() => {
    const options = new Map<string, string>();
    notifications.forEach((notification) => {
      options.set(
        notificationSenderKey(notification),
        actorLabel(notification.createdByName, notification.createdBy)
      );
    });
    return [...options.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
  }, [notifications]);
  const facetFilteredNotifications = useMemo(() => notifications.filter((notification) => {
    const date = notificationDateKey(notification);
    if (startDate && date < startDate) return false;
    if (endDate && date > endDate) return false;
    if (typeFilter !== "all" && notificationTypeKey(notification) !== typeFilter) return false;
    if (senderFilter !== "all" && notificationSenderKey(notification) !== senderFilter) return false;
    return true;
  }), [endDate, notifications, senderFilter, startDate, typeFilter]);
  const pendingCount = useMemo(
    () => facetFilteredNotifications.filter((notification) => notification.status === "pending").length,
    [facetFilteredNotifications]
  );
  const completedCount = useMemo(
    () => facetFilteredNotifications.filter((notification) => notification.status === "completed" && (notification.type !== "sold_fish_condition" || Boolean(notification.readAt))).length,
    [facetFilteredNotifications]
  );
  const filteredNotifications = useMemo(() => facetFilteredNotifications.filter((notification) => {
    if (filter === "unread") return !notification.readAt;
    if (filter === "pending") return notification.status === "pending";
    if (filter === "completed") return notification.status === "completed" && (notification.type !== "sold_fish_condition" || Boolean(notification.readAt));
    return true;
  }), [facetFilteredNotifications, filter]);
  const hasFacetFilters = Boolean(startDate || endDate || typeFilter !== "all" || senderFilter !== "all");
  const reading = useNotificationReadingPosition(readingState, !loading && !notificationLoadError,
    filteredNotifications,
    Boolean(proofNotification || selectedApproval || selectedProfileApproval || selectedNewCustomerApproval || selectedCustomerApproval || selectedScheduleApproval || selectedOwnerAssignment));

  const loadNotifications = useCallback(async (silent = false) => {
    const session = captureNewCustomerSession();
    const sequence = ++notificationRequestSequence.current;
    const current = () => sequence === notificationRequestSequence.current && isNewCustomerSessionCurrent(session, viewerRef.current);
    if (!current()) return;
    if (!silent) setLoading(true);
    setNotificationLoadError("");
    try {
      const response = await fetch("/api/notifications?limit=500", { headers: authJsonHeaders() });
      const result = await response.json().catch(() => ({}));
      if (!current()) return;
      if (!response.ok || !result.ok) throw new Error(result.error || "站内信加载失败");
      const loaded = Array.isArray(result.notifications) ? result.notifications : [];
      reading.beforeListChange();
      setNotifications(loaded);
      setTotalCount(Math.max(loaded.length, Number(result.totalCount ?? loaded.length)));
      setUnreadCount(Math.max(0, Number(result.unreadCount ?? 0)));
    } catch (error) {
      if (!current()) return;
      const message = error instanceof Error ? error.message : "站内信加载失败";
      setNotificationLoadError(message);
      if (!silent) toast.error(message);
    } finally {
      if (!silent && current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadNotifications(true);
    }, 30_000);
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<NotificationRefreshDetail>).detail;
      if (detail?.source === "notification-center") return;
      void loadNotifications(true);
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void loadNotifications(true);
    };
    window.addEventListener("fishroom:notifications-refresh", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("fishroom:notifications-refresh", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      stockDetailRequestCoordinator.cancel();
      profileDetailRequestCoordinator.cancel();
      notificationRequestSequence.current += 1;
    };
  }, [loadNotifications, profileDetailRequestCoordinator, stockDetailRequestCoordinator]);

  const applyNotificationPayload = (result: {
    notifications?: StationNotification[];
    totalCount?: number;
    unreadCount?: number;
  }): boolean => {
    if (!Array.isArray(result.notifications)) return false;
    const nextUnreadCount = Math.max(0, Number(result.unreadCount ?? 0));
    reading.beforeListChange();
    setNotifications(result.notifications);
    setTotalCount(Math.max(result.notifications.length, Number(result.totalCount ?? result.notifications.length)));
    setUnreadCount(nextUnreadCount);
    notifyNotificationRefresh(nextUnreadCount);
    return true;
  };

  const markRead = async (notification: StationNotification) => {
    if (notification.readAt) return;
    const session = captureNewCustomerSession();
    const currentSession = () => isNewCustomerSessionCurrent(session, viewerRef.current);
    if (!currentSession()) return;
    reading.beforeListChange();
    const readAt = new Date().toISOString();
    setNotifications((current) => current.map((item) =>
      item.id === notification.id ? { ...item, readAt } : item
    ));
    setUnreadCount((current) => Math.max(0, current - 1));
    try {
      const response = await fetch("/api/notifications/read", {
        method: "POST",
        headers: authJsonHeaders(),
        body: JSON.stringify({ id: notification.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!currentSession()) return;
      if (!response.ok || result.ok === false) throw new Error(result.error || "标记失败");
      const nextUnreadCount = Math.max(0, Number(result.unreadCount ?? 0));
      setUnreadCount(nextUnreadCount);
      notifyNotificationRefresh(nextUnreadCount);
    } catch {
      if (!currentSession()) return;
      toast.error("标记已读失败，请重试");
      void loadNotifications(true);
    }
  };

  const markAllRead = async () => {
    if (unreadCount === 0) return;
    const session = captureNewCustomerSession();
    const currentSession = () => isNewCustomerSessionCurrent(session, viewerRef.current);
    if (!currentSession()) return;
    reading.beforeListChange();
    const readAt = new Date().toISOString();
    setNotifications((current) => current.map((notification) => ({
      ...notification,
      readAt: notification.readAt || readAt,
    })));
    setUnreadCount(0);
    try {
      const response = await fetch("/api/notifications/read", {
        method: "POST",
        headers: authJsonHeaders(),
        body: JSON.stringify({ all: true }),
      });
      const result = await response.json().catch(() => ({}));
      if (!currentSession()) return;
      if (!response.ok || result.ok === false) throw new Error(result.error || "标记失败");
      const nextUnreadCount = Math.max(0, Number(result.unreadCount ?? 0));
      setUnreadCount(nextUnreadCount);
      notifyNotificationRefresh(nextUnreadCount);
    } catch {
      if (!currentSession()) return;
      toast.error("全部已读保存失败，请重试");
      void loadNotifications(true);
    }
  };

  const openOrder = (notification: StationNotification) => {
    void markRead(notification);
    if (!notification.orderId) return;
    onOpenOrder(notification.orderId, notification.siteId);
  };

  const openNewCustomerApproval = (notification: StationNotification) => {
    if (!notification.orderId) return;
    setSelectedNewCustomerApproval(notification);
    void markRead(notification);
  };

  const applyNewCustomerOrder = (order: NewCustomerApprovalUpdatedOrder, session?: NewCustomerSession) => {
    setState((current) => !isNewCustomerSessionCurrent(session, current.user) ? current : ({
      ...current,
      orders: mergeNewCustomerApproval(current.orders, order),
    }));
  };

  const finishNewCustomerApproval = async () => {
    setSelectedNewCustomerApproval(null);
    notifyNotificationRefresh();
    await loadNotifications(true);
  };

  const loadStockApprovalDetails = async (notification: StationNotification, force = false) => {
    stockDetailRequestCoordinator.cancel();
    setLoadedStockDetailNotificationId("");
    const cachedDetailsReady = stockApprovalDetailsReady({
      selectedNotificationId: notification.id,
      loadedNotificationId: notification.id,
      stockDetails: notification.stockDetails,
    });
    const cachedReviewState = stockApprovalReviewState(notification.stockDetails);
    if (!force && cachedDetailsReady && cachedReviewState.reviewComplete) {
      setLoadingApprovalDetails(false);
      setApprovalDetailError("");
      setLoadedStockDetailNotificationId(notification.id);
      return;
    }
    const request = stockDetailRequestCoordinator.begin(notification.id);
    setLoadingApprovalDetails(true);
    setApprovalDetailError("");
    try {
      const response = await fetch(`/api/notifications/detail?id=${encodeURIComponent(notification.id)}`, {
        headers: authJsonHeaders(),
        signal: request.signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok || !result.notification) {
        throw new Error(result.error || "库存审批明细加载失败");
      }
      if (!stockDetailRequestCoordinator.isCurrent(request)) return;
      if (
        String(result.notification.id ?? "") !== notification.id ||
        String(result.notification.approvalRequestId ?? "") !== String(notification.approvalRequestId ?? "")
      ) throw new Error("库存审批明细与当前申请不匹配，请重新打开后重试");
      if (!stockApprovalDetailsReady({
        selectedNotificationId: notification.id,
        loadedNotificationId: notification.id,
        stockDetails: result.notification.stockDetails,
      })) throw new Error("库存审批没有可核对的逐条明细，请驳回后让申请人重新提交");
      setSelectedApproval((current) => current?.id === notification.id ? result.notification : current);
      setLoadedStockDetailNotificationId(notification.id);
    } catch (error) {
      if (!stockDetailRequestCoordinator.isCurrent(request)) return;
      const message = error instanceof Error ? error.message : "库存审批明细加载失败";
      setApprovalDetailError(message);
      toast.error(message);
    } finally {
      if (stockDetailRequestCoordinator.isCurrent(request)) setLoadingApprovalDetails(false);
    }
  };

  const closeStockApproval = () => {
    stockDetailRequestCoordinator.cancel();
    setSelectedApproval(null);
    setApprovalDecision(null);
    setApprovalNote("");
    setApprovalDetailError("");
    setLoadedStockDetailNotificationId("");
    setLoadingApprovalDetails(false);
  };

  const openStockApproval = (
    notification: StationNotification,
    decision: "approve" | "reject" | null
  ) => {
    stockDetailRequestCoordinator.cancel();
    setApprovalDecision(decision);
    setApprovalNote("");
    setApprovalDetailError("");
    setLoadedStockDetailNotificationId("");
    setLoadingApprovalDetails(true);
    setSelectedApproval(notification);
    void markRead(notification);
    void loadStockApprovalDetails(notification);
  };

  const processStockApproval = async () => {
    if (approvalDecision === "reject" && !approvalNote.trim()) {
      toast.error("请填写驳回原因，便于申请人核对后重新提交");
      return;
    }
    if (!stockActionReady || !selectedApproval?.approvalRequestId) return;
    setProcessingApproval(true);
    try {
      const response = await fetch("/api/approvals/stock", {
        method: "POST",
        headers: authJsonHeaders(),
        body: JSON.stringify({
          requestId: selectedApproval.approvalRequestId,
          decision: approvalDecision,
          note: approvalNote.trim(),
          responseMode: "compact",
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "库存审批处理失败");
      setState((current) => ({
        ...current,
        stock: Array.isArray(result.stock)
          ? result.stock
          : result.mutation
            ? mergeEntityChanges<StockItem>(
                current.stock,
                Array.isArray(result.mutation.stockUpserts) ? result.mutation.stockUpserts : [],
                Array.isArray(result.mutation.stockDeleteIds) ? result.mutation.stockDeleteIds : []
              )
            : current.stock,
        batches: Array.isArray(result.batches)
          ? result.batches
          : result.mutation
            ? mergeEntityChanges<PurchaseBatch>(
                current.batches,
                Array.isArray(result.mutation.batchUpdates) ? result.mutation.batchUpdates : []
              )
            : current.batches,
        orders: Array.isArray(result.orders)
          ? result.orders
          : result.mutation
            ? mergeEntityChanges<Order>(
                current.orders,
                Array.isArray(result.mutation.orderUpdates) ? result.mutation.orderUpdates : []
              )
            : current.orders,
        shipments: Array.isArray(result.shipments)
          ? result.shipments
          : result.mutation
            ? mergeEntityChanges<Shipment>(
                current.shipments,
                Array.isArray(result.mutation.shipmentUpdates) ? result.mutation.shipmentUpdates : []
              )
            : current.shipments,
        operationLogs: result.operationLog
          ? [result.operationLog, ...(current.operationLogs ?? [])]
              .filter((log, index, all) => all.findIndex((item) => item.id === log.id) === index)
              .slice(0, 10000)
          : current.operationLogs,
      }));
      closeStockApproval();
      if (!applyNotificationPayload(result)) {
        notifyNotificationRefresh();
        void loadNotifications(true);
      }
      toast.success(result.message || (approvalDecision === "approve" ? "已批准并执行" : "已驳回"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "库存审批处理失败");
    } finally {
      setProcessingApproval(false);
    }
  };

  const loadProfileApprovalDetails = async (notification: StationNotification, force = false) => {
    profileDetailRequestCoordinator.cancel();
    setLoadedProfileDetailNotificationId("");
    if (!force && Array.isArray(notification.profileChanges)) {
      setLoadingProfileDetails(false);
      setProfileDetailError("");
      setLoadedProfileDetailNotificationId(notification.id);
      return;
    }
    const request = profileDetailRequestCoordinator.begin(notification.id);
    setLoadingProfileDetails(true);
    setProfileDetailError("");
    try {
      const response = await fetch(`/api/notifications/detail?id=${encodeURIComponent(notification.id)}`, {
        headers: authJsonHeaders(),
        signal: request.signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok || !result.notification || !Array.isArray(result.notification.profileChanges)) {
        throw new Error(result.error || "人员资料审批明细加载失败");
      }
      if (!profileDetailRequestCoordinator.isCurrent(request)) return;
      if (
        String(result.notification.id ?? "") !== notification.id ||
        String(result.notification.profileRequestId ?? "") !== String(notification.profileRequestId ?? "")
      ) throw new Error("人员资料审批明细与当前申请不匹配，请重新打开后重试");
      setSelectedProfileApproval((current) => current?.id === notification.id ? result.notification : current);
      setLoadedProfileDetailNotificationId(notification.id);
    } catch (error) {
      if (!profileDetailRequestCoordinator.isCurrent(request)) return;
      const message = error instanceof Error ? error.message : "人员资料审批明细加载失败";
      setProfileDetailError(message);
      toast.error(message);
    } finally {
      if (profileDetailRequestCoordinator.isCurrent(request)) setLoadingProfileDetails(false);
    }
  };

  const closeProfileApproval = () => {
    attachmentPreview.closePreview();
    profileDetailRequestCoordinator.cancel();
    setSelectedProfileApproval(null);
    setProfileDecision(null);
    setProfileNote("");
    setProfileDetailError("");
    setLoadedProfileDetailNotificationId("");
    setLoadingProfileDetails(false);
  };

  const openProfileApproval = (
    notification: StationNotification,
    decision: "approve" | "reject" | null
  ) => {
    profileDetailRequestCoordinator.cancel();
    setProfileDecision(decision);
    setProfileNote("");
    setProfileDetailError("");
    setLoadedProfileDetailNotificationId("");
    setLoadingProfileDetails(true);
    setSelectedProfileApproval(notification);
    void markRead(notification);
    void loadProfileApprovalDetails(notification);
  };

  const processProfileApproval = async () => {
    if (profileDecision === "reject" && !profileNote.trim()) {
      toast.error("请填写驳回原因，便于申请人修改后重新提交");
      return;
    }
    if (!profileActionReady || !selectedProfileApproval?.profileRequestId) return;
    setProcessingProfileApproval(true);
    try {
      const response = await fetch("/api/personnel/profile-requests/decision", {
        method: "POST",
        headers: authJsonHeaders(),
        body: JSON.stringify({
          requestId: selectedProfileApproval.profileRequestId,
          decision: profileDecision,
          note: profileNote.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "人员资料审批处理失败");
      if (Array.isArray(result.personnel)) {
        setState((current) => ({
          ...current,
          personnel: result.personnel,
          operationLogs: result.operationLog
            ? [result.operationLog, ...(current.operationLogs ?? [])]
                .filter((log, index, all) => all.findIndex((item) => item.id === log.id) === index)
                .slice(0, 10000)
            : current.operationLogs,
        }));
      }
      closeProfileApproval();
      if (!applyNotificationPayload(result)) {
        notifyNotificationRefresh();
        void loadNotifications(true);
      }
      toast.success(result.message || (profileDecision === "approve" ? "人员资料已批准并生效" : "人员资料申请已驳回"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "人员资料审批处理失败");
    } finally {
      setProcessingProfileApproval(false);
    }
  };

  const accessProfileAttachment = (attachment: PersonnelProfileAttachment, allowDownload: boolean) =>
    attachmentPreview.openPreview(attachment, allowDownload);

  const filters: { value: NotificationFilter; label: string; count: number }[] = [
    { value: "all", label: "全部", count: hasFacetFilters ? facetFilteredNotifications.length : totalCount },
    { value: "unread", label: "未读", count: facetFilteredNotifications.filter((notification) => !notification.readAt).length },
    { value: "pending", label: "待处理", count: pendingCount },
    { value: "completed", label: "已处理", count: completedCount },
  ];
  const selectedStockDetails = selectedApproval?.stockDetails?.type === "stock_delete"
    ? selectedApproval.stockDetails
    : null;
  const selectedStockChangeDetails = selectedApproval?.stockDetails?.type === "stock_change"
    ? selectedApproval.stockDetails
    : null;
  const projectedStockChangeItems = projectStockChangeItems(selectedStockChangeDetails?.items);
  const hasUnreviewableStockUpdate = projectedStockChangeItems.some((item) =>
    item.operation === "update" && !item.reviewableUpdate
  );
  const stockDetailsReady = stockApprovalDetailsReady({
    selectedNotificationId: selectedApproval?.id,
    loadedNotificationId: loadedStockDetailNotificationId,
    stockDetails: selectedApproval?.stockDetails,
  });
  const stockReviewState = stockApprovalReviewState(selectedApproval?.stockDetails);
  const stockActionReady = stockApprovalActionReady({
    approvalRequestId: selectedApproval?.approvalRequestId,
    decision: approvalDecision,
    processing: processingApproval,
    loadingDetails: loadingApprovalDetails,
    detailError: approvalDetailError,
    detailsReady: stockDetailsReady,
    reviewComplete: stockReviewState.reviewComplete,
    reviewError: stockReviewState.reviewError,
    hasUnreviewableUpdate: hasUnreviewableStockUpdate,
    canApprove: selectedApproval?.canApprove === true,
    note: approvalNote,
  });
  const groupedProfileChanges = (selectedProfileApproval?.profileChanges ?? []).reduce<Record<string, PersonnelProfileChange[]>>(
    (groups, change) => {
      const section = change.section || "资料变更";
      (groups[section] ??= []).push(change);
      return groups;
    },
    {}
  );
  const profileDetailsReady = profileApprovalDetailsReady({
    selectedNotificationId: selectedProfileApproval?.id,
    loadedNotificationId: loadedProfileDetailNotificationId,
    profileChanges: selectedProfileApproval?.profileChanges,
  });
  const profileActionReady = profileApprovalActionReady({
    profileRequestId: selectedProfileApproval?.profileRequestId,
    decision: profileDecision,
    processing: processingProfileApproval,
    loadingDetails: loadingProfileDetails,
    detailError: profileDetailError,
    detailsReady: profileDetailsReady,
    note: profileNote,
  });

  return (
    <>
      <div ref={reading.rootRef} tabIndex={-1} onClickCapture={event => reading.rememberAction(event.target)} className="fr-inbox fr-stack w-full outline-none">
        <div className="fr-page-head">
          <h1 className="fishroom-page-title">站内信中心</h1>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadNotifications()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void markAllRead()}
              disabled={unreadCount === 0}
              title="将所有站内信标为已读，包括筛选外的消息"
            >
              <CheckCheck className="size-4" />
              全部标为已读
            </Button>
          </div>
        </div>

        <div className="fishroom-card overflow-hidden">
          <div role="group" aria-label="消息状态" className="fr-inbox-tabs flex overflow-x-auto border-b">
            {filters.map((item) => (
              <Button
                key={item.value}
                type="button"
                variant="ghost"
                aria-pressed={filter === item.value}
                className="h-13 shrink-0 gap-1.5 rounded-none border-b-2 border-transparent px-2 text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-primary"
                onClick={() => { reading.clearPosition(); setFilter(item.value); }}
              >
                {item.label}
                <span className="text-xs tabular-nums">
                  {item.count}
                </span>
              </Button>
            ))}
          </div>
          <div className="fr-inbox-filters fr-grid">
            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="notification-start-date">
                开始日期
              </label>
              <Input
                id="notification-start-date"
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(event) => { reading.clearPosition(); setStartDate(event.target.value); }}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="notification-end-date">
                结束日期
              </label>
              <Input
                id="notification-end-date"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(event) => { reading.clearPosition(); setEndDate(event.target.value); }}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">消息类型</label>
              <Select value={typeFilter} onValueChange={value => { reading.clearPosition(); setTypeFilter(value); }}>
                <SelectTrigger className="w-full" aria-label="消息类型"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部类型</SelectItem>
                  {typeOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">发件人</label>
              <Select value={senderFilter} onValueChange={value => { reading.clearPosition(); setSenderFilter(value); }}>
                <SelectTrigger className="w-full" aria-label="发件人"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部发件人</SelectItem>
                  {senderOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="justify-self-end"
              disabled={!hasFacetFilters}
              onClick={() => {
                reading.clearPosition();
                setStartDate("");
                setEndDate("");
                setTypeFilter("all");
                setSenderFilter("all");
              }}
            >
              <FilterX className="size-4" />清除筛选
            </Button>
          </div>
        </div>

        <div className="fishroom-card overflow-hidden">
          <div className="fr-inbox-heading flex items-center justify-between border-b">
            <div className="text-sm font-semibold">
              {filters.find((item) => item.value === filter)?.label}消息
            </div>
            <div className="text-xs text-muted-foreground">
              {filteredNotifications.length} 条
            </div>
          </div>

          {notificationLoadError && (
            <div className="m-3 flex flex-col items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-900 sm:flex-row sm:items-center" role="alert">
              <div>
                <div className="font-medium">
                  {notifications.length > 0 ? "站内信刷新失败，以下内容可能不是最新" : "站内信暂时无法加载"}
                </div>
                <div className="mt-1 text-xs leading-5 text-red-800">{notificationLoadError}</div>
              </div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0"
                disabled={loading}
                onClick={() => void loadNotifications()}
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                {loading ? "重新加载中" : "重新加载"}
              </Button>
            </div>
          )}

          {loading && notifications.length === 0 ? (
            <div className="flex min-h-56 items-center justify-center text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />正在加载站内信
            </div>
          ) : notificationLoadError && notifications.length === 0 ? null : filteredNotifications.length === 0 ? (
            <div className="flex min-h-56 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <Inbox className="size-6" />
              <span className="font-medium text-foreground">{hasFacetFilters ? "没有符合筛选条件的消息" : filter === "unread" ? "没有未读消息" : filter === "pending" ? "没有待处理的消息" : filter === "completed" ? "暂无已处理消息" : "暂无站内信"}</span>
              {hasFacetFilters && <span>调整日期、消息类型或发件人后再试</span>}
            </div>
          ) : (
            <div className="divide-y">
              {filteredNotifications.map((notification) => {
                const pending = notification.status === "pending";
                return (
                  <div
                    key={notification.id}
                    data-notification-id={notification.id}
                    className="fr-inbox-row fr-grid" data-unread={!notification.readAt}
                  >
                    <div className="fr-inbox-info">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {!notification.readAt && <span className="fr-unread-dot"><span className="sr-only">未读</span></span>}
                          <div className="text-[15px] font-semibold text-foreground">{notification.title}</div>
                          <Badge variant="secondary" className="fr-inbox-type font-normal">
                            {notificationTypeLabel(notification)}
                          </Badge>
                        </div>
                        <div className="mt-1 text-sm leading-6 text-secondary-foreground">{notification.message}</div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>{formatNotificationTime(notification.updatedAt || notification.createdAt)}</span>
                          <span className="inline-flex items-center gap-1">
                            <UserRound className="size-3.5" />
                            来自：{actorLabel(notification.createdByName, notification.createdBy)}
                          </span>
                          {notification.resolvedBy && (
                            <span>
                              {notification.type === "credit_sale_confirmation" ? "审批人" : "处理人"}：
                              {actorLabel(notification.resolvedByName, notification.resolvedBy)}
                            </span>
                          )}
                        </div>
                        {notification.resolutionNote && (
                          <div className="mt-2 rounded-md bg-muted/50 px-3 py-2 text-xs leading-5 text-muted-foreground">
                            处理说明：{notification.resolutionNote}
                          </div>
                        )}
                      </div>
                      <Badge
                        variant="outline"
                        className={notification.type === "sold_fish_condition" && !notification.readAt
                          ? "w-fit shrink-0 border-sky-200 bg-sky-50 text-sky-700"
                          : pending
                          ? "w-fit shrink-0 border-amber-200 bg-amber-50 text-amber-700"
                          : notification.resolution === "rejected"
                            ? "w-fit shrink-0 border-red-200 bg-red-50 text-red-700"
                            : "w-fit shrink-0 border-emerald-200 bg-emerald-50 text-emerald-700"}
                      >
                        {notificationResultLabel(notification)}
                      </Badge>
                    </div>
                    <div className="fr-inbox-actions">
                      {!notification.readAt && (
                        <Button variant="ghost" size="sm" onClick={() => void markRead(notification)}>
                          <Check className="size-3.5" />标为已读
                        </Button>
                      )}
                      {notification.orderId && notification.type !== "payment_proof" && (
                        <Button variant="outline" size="sm" onClick={() => openOrder(notification)}>
                          <ExternalLink className="size-3.5" />{notification.type === "sold_fish_condition" ? "查看关联订单" : "查看订单"}
                        </Button>
                      )}
                      {notification.type === "stock_approval" && notification.approvalRequestId && (
                        <Button variant="outline" size="sm" onClick={() => openStockApproval(notification, null)}>
                          <Boxes className="size-3.5" />查看明细
                        </Button>
                      )}
                      {notification.type === "personnel_profile_approval" && notification.profileRequestId && (
                        <Button variant="outline" size="sm" onClick={() => openProfileApproval(notification, null)}>
                          <FileUser className="size-3.5" />查看资料变更
                        </Button>
                      )}
                      {notification.type === "new_customer_approval" && notification.orderId && notification.approvalRequestId && (
                        <Button
                          variant={pending && notification.canApprove === true ? "default" : "outline"}
                          size="sm"
                          onClick={() => openNewCustomerApproval(notification)}
                        >
                          <UserRound className="size-3.5" />
                          {pending && notification.canApprove === true ? "审核新客首单" : "查看新客申请"}
                        </Button>
                      )}
                      {notification.type === REST_NOTICE && notification.approvalRequestId && (
                        <Button type="button" className="min-h-11" variant={pending && notification.canApprove ? "default" : "outline"}
                          onClick={() => { setSelectedScheduleApproval(notification); void markRead(notification); }}>
                          <FileUser className="size-4" />
                          {pending && notification.canApprove ? "审批休息日调整" : "查看休息日申请"}
                        </Button>
                      )}
                      {customerApprovalLabel(notification.type) && notification.approvalRequestId && (
                        <Button type="button" className="min-h-11" variant={pending && notification.canApprove ? "default" : "outline"}
                          onClick={() => { setSelectedCustomerApproval(notification); void markRead(notification); }}>
                          <FileUser className="size-4" />
                          {pending && notification.canApprove ? (notification.type === "mini_point_approval" ? "审批积分调整" : "审批客服转移") : "查看申请"}
                        </Button>
                      )}
                      {notification.type === "order_owner_assignment" && notification.orderId && notification.ownerAssignmentRequestId && (
                        <Button variant={pending && notification.notificationRole === "assignee" ? "default" : "outline"} className="!min-h-[44px]" onClick={() => { setSelectedOwnerAssignment(notification); void markRead(notification); }}>
                          <UserRound className="size-4" aria-hidden="true" />{pending && notification.notificationRole === "assignee" ? "确认负责人" : "查看转交申请"}
                        </Button>
                      )}
                      {notification.type === "credit_sale_confirmation" && <p className="text-xs text-muted-foreground">旧赊销审批已停用。未被到账或付款凭证覆盖的金额，发货时自动记录赊销。</p>}
                      {notification.type === "payment_proof" && notification.orderId && <>
                        <Button type="button" className="min-h-11" variant="outline" onClick={() => { setProofNotification(notification); void markRead(notification); }}><FileUser className="size-4" />查看付款凭证</Button>
                        {financePermission.canUpdate && !financeOnDesktopOnly && onOpenFinance && <Button type="button" className="min-h-11" variant={pending ? "default" : "outline"} onClick={() => { void markRead(notification); onOpenFinance(notification.orderId!, notification.siteId); }}><ExternalLink className="size-4" />去财务核验</Button>}
                        {financePermission.canUpdate && financeOnDesktopOnly && <p className="text-xs text-muted-foreground">凭证核验请在电脑端财务管理办理。</p>}
                      </>}
                      {pending && notification.type === "stock_approval" && notification.canApprove === true && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openStockApproval(notification, "reject")}
                          >
                            <XCircle className="size-3.5" />驳回
                          </Button>
                          <Button size="sm" onClick={() => openStockApproval(notification, "approve")}>
                            <CheckCircle2 className="size-3.5" />批准
                          </Button>
                        </>
                      )}
                      {pending && notification.type === "personnel_profile_approval" && notification.canApprove === true && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openProfileApproval(notification, "reject")}
                          >
                            <XCircle className="size-3.5" />驳回
                          </Button>
                          <Button size="sm" onClick={() => openProfileApproval(notification, "approve")}>
                            <CheckCircle2 className="size-3.5" />批准
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {totalCount > notifications.length && (
            <div className="border-t bg-muted/20 px-4 py-2 text-center text-xs text-muted-foreground">
              当前显示最近 {notifications.length} 条，共 {totalCount} 条
            </div>
          )}
        </div>
      </div>

      <Dialog open={!!proofNotification} onOpenChange={nextOpen => { if (!nextOpen) setProofNotification(null); }}>
        <DialogContent onCloseAutoFocus={reading.onCloseAutoFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader><DialogTitle>付款凭证 · {proofNotification?.orderNo || "订单"}</DialogTitle><DialogDescription>此处查看凭证与核验结果，{financeOnDesktopOnly ? "核验请在电脑端财务管理办理。" : "核验操作请前往财务管理。"}</DialogDescription></DialogHeader>
          {proofNotification?.orderId && <Suspense fallback={detailLoading}>
            <OrderPaymentProofPanel key={`notice-proof:${proofNotification.orderId}:${state.user?.username}`} orderId={proofNotification.orderId}
              allowSubmit={false} />
          </Suspense>}
          {proofNotification?.orderId && financePermission.canUpdate && !financeOnDesktopOnly && onOpenFinance && <DialogFooter>
            <Button type="button" className="min-h-11" onClick={() => {
              onOpenFinance(proofNotification.orderId!, proofNotification.siteId);
              setProofNotification(null);
            }}><ExternalLink className="size-4" />去财务核验</Button>
          </DialogFooter>}
        </DialogContent>
      </Dialog>

      {selectedScheduleApproval && <ScheduleApprovalNotice
        key={selectedScheduleApproval.id}
        notice={selectedScheduleApproval}
        onCloseAutoFocus={reading.onCloseAutoFocus}
        onClose={() => setSelectedScheduleApproval(null)}
        onRefresh={() => { notifyNotificationRefresh(); void loadNotifications(true); }}
      />}

      {selectedCustomerApproval && <CustomerApprovalNotice
        key={selectedCustomerApproval.id}
        notice={selectedCustomerApproval}
        onCloseAutoFocus={reading.onCloseAutoFocus}
        onClose={() => setSelectedCustomerApproval(null)}
        onRefresh={() => { notifyNotificationRefresh(); void loadNotifications(true); }}
      />}

      <Dialog open={!!selectedOwnerAssignment} onOpenChange={nextOpen => { if (!nextOpen) setSelectedOwnerAssignment(null); }}>
        <DialogContent onCloseAutoFocus={reading.onCloseAutoFocus} aria-describedby={undefined} className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader><DialogTitle className="break-words">负责人转交 · {selectedOwnerAssignment?.orderNo || "订单"}</DialogTitle><DialogDescription>请核对原负责人、接收人和转交状态。</DialogDescription></DialogHeader>
          {selectedOwnerAssignment?.orderId && <>
            <Button type="button" variant="outline" className="!min-h-[44px] w-fit" onClick={() => { openOrder(selectedOwnerAssignment); setSelectedOwnerAssignment(null); }}><ExternalLink className="size-4" />查看订单</Button>
            <Suspense fallback={detailLoading}>
              <OrderOwnerAssignmentPanel orderId={selectedOwnerAssignment.orderId} requestId={selectedOwnerAssignment.ownerAssignmentRequestId} viewer={state.user}
                customerLinked={Boolean(state.orders.find(order => order.id === selectedOwnerAssignment.orderId)?.customerId)}
                onOrderUpdated={(updated, session) => setState(current => mergeOwnerAssignmentForSession(current, updated, session))}
                onChanged={() => { void loadNotifications(true); }} />
            </Suspense>
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedNewCustomerApproval} onOpenChange={(nextOpen) => {
        if (!nextOpen) setSelectedNewCustomerApproval(null);
      }}>
        <DialogContent onCloseAutoFocus={reading.onCloseAutoFocus} aria-describedby={undefined} className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>新客首单审批 · {selectedNewCustomerApproval?.orderNo || "订单"}</DialogTitle>
            <DialogDescription>
              核对客户身份、首单证据和申请理由。批准后按商品实收与退款核销月份执行新规则。
            </DialogDescription>
          </DialogHeader>
          {selectedNewCustomerApproval?.orderId && (
            <Suspense fallback={detailLoading}>
              <NewCustomerApprovalPanel
                orderId={selectedNewCustomerApproval.orderId}
                notificationId={selectedNewCustomerApproval.id}
                approvalRequestId={selectedNewCustomerApproval.approvalRequestId}
                onOrderUpdated={applyNewCustomerOrder}
                onCustomerLinked={(change, session) => setState(current => mergeNewCustomerLink(current, change, session))}
                onChanged={() => finishNewCustomerApproval()}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedApproval} onOpenChange={(nextOpen) => {
        if (!nextOpen && !processingApproval) {
          closeStockApproval();
        }
      }}>
        <DialogContent onCloseAutoFocus={reading.onCloseAutoFocus} className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>
              {approvalDecision === "approve"
                ? "批准库存操作"
                : approvalDecision === "reject"
                  ? "驳回库存操作"
                  : "库存操作明细"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              核对库存操作涉及的批次、供应商、产地、商品和各缸位增减数量。
            </DialogDescription>
          </DialogHeader>
          <div className={`rounded-md border px-3 py-2 text-sm leading-6 ${
            approvalDecision === "approve"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : approvalDecision === "reject"
                ? "border-red-200 bg-red-50 text-red-900"
                : "border-sky-200 bg-sky-50 text-sky-900"
          }`}>
            <div>{selectedApproval?.message}</div>
            <div className="mt-1 text-xs opacity-80">
              发起人：{actorLabel(selectedApproval?.createdByName, selectedApproval?.createdBy)}
            </div>
          </div>
          {loadingApprovalDetails && (
            <div className="flex min-h-28 items-center justify-center rounded-md border bg-muted/20 text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />正在加载库存审批明细
            </div>
          )}
          {approvalDetailError && (
            <div className="flex flex-col items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-800 sm:flex-row sm:items-center">
              <span>{approvalDetailError}</span>
              {selectedApproval && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadStockApprovalDetails(selectedApproval, true)}
                >
                  <RefreshCw className="size-3.5" />重试
                </Button>
              )}
            </div>
          )}
          {stockDetailsReady && selectedStockChangeDetails && (
            <section className="grid gap-3" aria-label="库存变更明细">
              {!stockReviewState.reviewComplete && (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-950" role="alert">
                  <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    {stockReviewState.reviewError || "库存审批明细不完整，不能批准"}。如需终止该申请，请填写原因后驳回。
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 divide-x divide-y rounded-md border bg-muted/30 text-center sm:grid-cols-4 sm:divide-y-0">
                <div className="px-2 py-2">
                  <div className="text-xs text-muted-foreground">涉及缸位</div>
                  <div className="mt-0.5 font-semibold">{selectedStockChangeDetails.tanks.length}</div>
                </div>
                <div className="px-2 py-2">
                  <div className="text-xs text-muted-foreground">增加</div>
                  <div className="mt-0.5 font-semibold text-emerald-700">+{selectedStockChangeDetails.totals.addCount}</div>
                </div>
                <div className="px-2 py-2">
                  <div className="text-xs text-muted-foreground">减少</div>
                  <div className="mt-0.5 font-semibold text-red-700">-{selectedStockChangeDetails.totals.removeCount}</div>
                </div>
                <div className="px-2 py-2">
                  <div className="text-xs text-muted-foreground">修改</div>
                  <div className="mt-0.5 font-semibold text-sky-700">{selectedStockChangeDetails.totals.updateCount}</div>
                </div>
              </div>

              <section className="overflow-hidden rounded-md border" aria-label="逐条库存操作">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
                  <div className="text-sm font-semibold">逐条操作</div>
                  <Badge variant="outline">共 {projectedStockChangeItems.length} 条</Badge>
                </div>
                {projectedStockChangeItems.length === 0 ? (
                  <div className="flex items-start gap-2 bg-amber-50 px-3 py-4 text-sm text-amber-900" role="alert">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>没有可核对的逐条库存明细，当前申请不可批准。</span>
                  </div>
                ) : (
                  <div className="divide-y" role="list" aria-label="库存新增、删除和修改列表">
                    {projectedStockChangeItems.map((change, index) => {
                      const operationStyle = change.operation === "add"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : change.operation === "remove"
                          ? "border-red-200 bg-red-50 text-red-800"
                          : "border-sky-200 bg-sky-50 text-sky-800";
                      const operationIcon = change.operation === "add"
                        ? <Plus className="size-3.5" aria-hidden="true" />
                        : change.operation === "remove"
                          ? <Trash2 className="size-3.5" aria-hidden="true" />
                          : <PencilLine className="size-3.5" aria-hidden="true" />;
                      return (
                        <article
                          key={`${change.operation}-${change.stockItemId || "missing"}-${index}`}
                          className="grid gap-3 px-3 py-3"
                          role="listitem"
                          aria-label={`${change.operationLabel}库存 ${change.identifier}`}
                        >
                          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="break-all text-sm font-semibold">{change.identifier}</div>
                              <div className="mt-0.5 break-all text-xs text-muted-foreground">
                                库存 ID：{change.stockItemId || "未记录"}
                              </div>
                            </div>
                            <Badge variant="outline" className={`shrink-0 ${operationStyle}`}>
                              {operationIcon}{change.operationLabel}
                            </Badge>
                          </div>

                          {change.operation === "update" ? (
                            change.reviewableUpdate ? (
                              <div className="overflow-hidden rounded-md border">
                                <div className="hidden grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)] border-b bg-muted/35 px-3 py-2 text-xs font-medium text-muted-foreground md:grid">
                                  <div>变更字段</div>
                                  <div>修改前</div>
                                  <div>修改后</div>
                                </div>
                                <div className="divide-y">
                                  {change.differences.map((difference) => (
                                    <div key={difference.field} className="grid gap-2 px-3 py-3 text-sm md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)]">
                                      <div className="font-medium">{difference.label}</div>
                                      <div className="rounded bg-muted/35 px-2.5 py-2 text-muted-foreground">
                                        <div className="mb-0.5 text-[11px] md:hidden">修改前</div>
                                        <div className="break-words whitespace-pre-wrap">{difference.beforeValue}</div>
                                      </div>
                                      <div className="rounded bg-sky-50 px-2.5 py-2 text-sky-950">
                                        <div className="mb-0.5 text-[11px] text-sky-700 md:hidden">修改后</div>
                                        <div className="break-words whitespace-pre-wrap">{difference.afterValue}</div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-900" role="alert">
                                <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />
                                <span>该条被标记为修改，但修改前后没有任何可审查差异。为避免盲批，不能批准；如申请无效，请填写原因后驳回。</span>
                              </div>
                            )
                          ) : (
                            <StockItemReviewSnapshot
                              heading={change.operation === "add" ? "新增后库存" : "删除前库存"}
                              item={change.operation === "add" ? change.after : change.before}
                            />
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {hasUnreviewableStockUpdate && (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-950" role="alert">
                  <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />
                  <span>申请中存在无实际可展示差异的“修改”记录，批准已停用；仍可填写驳回原因后驳回。</span>
                </div>
              )}

              <div className="overflow-hidden rounded-md border">
                <div className="border-b bg-muted/40 px-3 py-2 text-sm font-semibold">批次信息</div>
                <div className="divide-y">
                  {selectedStockChangeDetails.batches.map((batch) => (
                    <div key={batch.batchId || batch.batchNo} className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[150px_120px_1fr_auto] sm:items-center sm:gap-3">
                      <div className="font-semibold">{batch.batchNo}</div>
                      <div className="text-muted-foreground">{batch.batchDate || "日期未记录"}</div>
                      <div className="min-w-0">
                        <div>{batch.supplier || "供应商未记录"}</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          产地：{batch.origins?.length ? batch.origins.join("、") : "未记录"}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5 sm:justify-end">
                        {batch.addCount > 0 && <Badge className="bg-emerald-100 text-emerald-800">增加 {batch.addCount}</Badge>}
                        {batch.removeCount > 0 && <Badge className="bg-red-100 text-red-800">减少 {batch.removeCount}</Badge>}
                        {batch.updateCount > 0 && <Badge variant="secondary">修改 {batch.updateCount}</Badge>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="max-h-[42vh] space-y-2 overflow-y-auto pr-1">
                {selectedStockChangeDetails.tanks.map((tank) => (
                  <div key={tank.subTankId || tank.tankName} className="overflow-hidden rounded-md border">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/35 px-3 py-2">
                      <div className="inline-flex items-center gap-1.5 text-sm font-semibold">
                        <MapPin className="size-3.5 text-sky-700" />{tank.tankName}
                      </div>
                      <div className="flex gap-1.5 text-xs">
                        {tank.addCount > 0 && <span className="font-semibold text-emerald-700">+{tank.addCount}</span>}
                        {tank.removeCount > 0 && <span className="font-semibold text-red-700">-{tank.removeCount}</span>}
                        {tank.updateCount > 0 && <span className="font-semibold text-sky-700">修改 {tank.updateCount}</span>}
                      </div>
                    </div>
                    <div className="divide-y">
                      {tank.rows.map((row) => (
                        <div key={`${row.productId}-${row.batchId}`} className="grid gap-2 px-3 py-2.5 text-sm md:grid-cols-[1.2fr_1fr_1.35fr_auto] md:items-center">
                          <div>
                            <div className="font-medium">{row.productName}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              {[row.speciesName !== row.productName ? row.speciesName : "", row.size, row.origin].filter(Boolean).join(" · ") || "商品信息未完整记录"}
                            </div>
                          </div>
                          <div className="text-xs">
                            <div>{row.batchNo}</div>
                            <div className="mt-0.5 text-muted-foreground">{row.batchDate || "日期未记录"}</div>
                          </div>
                          <div className="text-xs">
                            <div>{row.supplier || "供应商未记录"}</div>
                            <div className="mt-0.5 text-muted-foreground">产地：{row.origin || "未记录"}</div>
                          </div>
                          <div className="flex flex-wrap gap-1.5 md:justify-end">
                            {row.addCount > 0 && <Badge className="bg-emerald-100 text-emerald-800">增加 {row.addCount}</Badge>}
                            {row.removeCount > 0 && <Badge className="bg-red-100 text-red-800">减少 {row.removeCount}</Badge>}
                            {row.updateCount > 0 && <Badge variant="secondary">修改 {row.updateCount}</Badge>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          {stockDetailsReady && selectedStockDetails && (
            <section className="grid gap-2" aria-label="待删除库存明细">
              {!stockReviewState.reviewComplete && (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-950" role="alert">
                  <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    {stockReviewState.reviewError || "删除申请明细不完整，不能批准"}。如需终止该申请，请填写原因后驳回。
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Trash2 className="size-4 text-red-600" />
                  删除明细
                </div>
                <Badge variant="outline">
                  共 {selectedStockDetails.requestedCount} 条
                </Badge>
              </div>
              {selectedStockDetails.availableCount < selectedStockDetails.requestedCount && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
                  有 {selectedStockDetails.requestedCount - selectedStockDetails.availableCount} 条库存已无法从当前数据中读取，仍保留申请时的库存 ID 供核对。
                </div>
              )}
              <div className="max-h-[46vh] overflow-auto rounded-md border">
                <div className="divide-y md:hidden">
                  {selectedStockDetails.items.map((item) => (
                    <div key={item.stockItemId} className="grid gap-3 p-3">
                      <div className="flex min-w-0 items-start gap-3">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt=""
                            className="size-14 shrink-0 rounded-md border object-cover"
                          />
                        ) : (
                          <div className="flex size-14 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                            <Boxes className="size-5" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="break-all text-sm font-semibold">{item.code}</div>
                          <div className="mt-0.5 text-sm">{item.missing ? "原库存已不存在" : item.productName}</div>
                          {!item.missing && (
                            <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                              {item.speciesName && item.speciesName !== item.productName && <span>{item.speciesName}</span>}
                              {item.size && <span>{item.size}</span>}
                              {item.origin && <span>{item.origin}</span>}
                            </div>
                          )}
                        </div>
                      </div>
                      {!item.missing && (
                        <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                          <div>
                            <div className="text-muted-foreground">缸位</div>
                            <div className="mt-0.5 inline-flex items-start gap-1 font-medium">
                              <MapPin className="mt-0.5 size-3 shrink-0" />{item.tankName || "未设置"}
                            </div>
                          </div>
                          <div>
                            <div className="text-muted-foreground">批次 / 供应商</div>
                            <div className="mt-0.5 font-medium">{item.batchNo || "未设置"}</div>
                            {item.supplier && <div className="mt-0.5 text-muted-foreground">{item.supplier}</div>}
                          </div>
                          <div>
                            <div className="text-muted-foreground">库存状态</div>
                            <div className="mt-1 flex flex-wrap gap-1">
                              <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{stockStatusLabel(item.status)}</Badge>
                              {item.sold && <Badge className="h-5 bg-amber-100 px-1.5 text-[11px] text-amber-800">已售</Badge>}
                              {item.lost && <Badge className="h-5 bg-red-100 px-1.5 text-[11px] text-red-800">已损耗</Badge>}
                            </div>
                          </div>
                          <div>
                            <div className="text-muted-foreground">入库日期 / 底价</div>
                            <div className="mt-0.5 font-medium">{item.inDate || "未记录"}</div>
                            <div className="mt-0.5">¥{Number(item.basePrice ?? 0).toFixed(2)}</div>
                            <div className="mt-0.5 text-muted-foreground">{stockApprovalPriceModeLabel(item.priceMode)}</div>
                          </div>
                        </div>
                      )}
                      {!!item.linkedOrders?.length && (
                        <div className="rounded-md bg-amber-50 px-2.5 py-2 text-xs leading-5 text-amber-900">
                          关联订单：{item.linkedOrders.map((order) => order.orderNo || order.id).join("、")}
                        </div>
                      )}
                      {item.notes && (
                        <div className="text-xs leading-5 text-muted-foreground">备注：{item.notes}</div>
                      )}
                    </div>
                  ))}
                </div>

                <table className="hidden w-full min-w-[920px] table-fixed text-sm md:table">
                  <thead className="sticky top-0 z-10 bg-muted/95 text-left text-xs text-muted-foreground backdrop-blur">
                    <tr>
                      <th className="w-[210px] px-3 py-2 font-medium">鱼只</th>
                      <th className="w-[135px] px-3 py-2 font-medium">缸位</th>
                      <th className="w-[150px] px-3 py-2 font-medium">批次 / 供应商</th>
                      <th className="w-[110px] px-3 py-2 font-medium">状态</th>
                      <th className="w-[120px] px-3 py-2 font-medium">入库 / 底价</th>
                      <th className="w-[145px] px-3 py-2 font-medium">关联订单</th>
                      <th className="px-3 py-2 font-medium">备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {selectedStockDetails.items.map((item) => (
                      <tr key={item.stockItemId} className="align-top">
                        <td className="px-3 py-3">
                          <div className="flex min-w-0 gap-2.5">
                            {item.imageUrl ? (
                              <img src={item.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                            ) : (
                              <div className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                <Boxes className="size-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="break-all font-semibold">{item.code}</div>
                              <div className="mt-0.5 break-words text-xs text-muted-foreground">
                                {item.missing
                                  ? "原库存已不存在"
                                  : [item.productName, item.speciesName !== item.productName ? item.speciesName : "", item.size, item.origin]
                                      .filter(Boolean)
                                      .join(" · ")}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="break-words px-3 py-3 text-xs">
                          {item.missing ? "-" : item.tankName || "未设置"}
                        </td>
                        <td className="break-words px-3 py-3 text-xs">
                          <div>{item.missing ? "-" : item.batchNo || "未设置"}</div>
                          {item.supplier && <div className="mt-1 text-muted-foreground">{item.supplier}</div>}
                        </td>
                        <td className="px-3 py-3">
                          {!item.missing && (
                            <div className="flex flex-wrap gap-1">
                              <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{stockStatusLabel(item.status)}</Badge>
                              {item.sold && <Badge className="h-5 bg-amber-100 px-1.5 text-[11px] text-amber-800">已售</Badge>}
                              {item.lost && <Badge className="h-5 bg-red-100 px-1.5 text-[11px] text-red-800">已损耗</Badge>}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {item.missing ? (
                            "-"
                          ) : (
                            <>
                              <div>{item.inDate || "未记录"}</div>
                              <div className="mt-1 font-medium">¥{Number(item.basePrice ?? 0).toFixed(2)}</div>
                              <div className="mt-1 text-muted-foreground">{stockApprovalPriceModeLabel(item.priceMode)}</div>
                            </>
                          )}
                        </td>
                        <td className="break-words px-3 py-3 text-xs leading-5">
                          {item.linkedOrders?.length
                            ? item.linkedOrders.map((order) => (
                                <div key={order.id || order.orderNo}>
                                  {order.orderNo || order.id}
                                  {order.source && <span className="text-muted-foreground"> · {order.source}</span>}
                                </div>
                              ))
                            : "无"}
                        </td>
                        <td className="break-words px-3 py-3 text-xs leading-5 text-muted-foreground">
                          {item.notes || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {approvalDecision && <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor="stock-approval-note">
              审批说明
              {approvalDecision === "reject" && <span className="ml-1 text-red-600" aria-hidden="true">*</span>}
              {approvalDecision === "reject" && <span className="sr-only">（必填）</span>}
            </label>
            <Textarea
              id="stock-approval-note"
              rows={3}
              maxLength={500}
              required={approvalDecision === "reject"}
              aria-required={approvalDecision === "reject"}
              value={approvalNote}
              onChange={(event) => setApprovalNote(event.target.value)}
              placeholder={approvalDecision === "approve" ? "可填写批准说明" : "请填写驳回原因"}
            />
          </div>}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={processingApproval}
              onClick={closeStockApproval}
            >
              {approvalDecision ? "取消" : "关闭"}
            </Button>
            {approvalDecision && <Button
              variant={approvalDecision === "approve" ? "default" : "destructive"}
              disabled={!stockActionReady}
              onClick={() => void processStockApproval()}
            >
              {processingApproval
                ? <Loader2 className="size-4 animate-spin" />
                : approvalDecision === "approve"
                  ? <CheckCircle2 className="size-4" />
                  : <XCircle className="size-4" />}
              {processingApproval
                ? "处理中"
                : approvalDecision === "approve"
                  ? "批准并执行"
                  : "确认驳回"}
            </Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedProfileApproval} onOpenChange={(nextOpen) => {
        if (!nextOpen && !processingProfileApproval) closeProfileApproval();
      }}>
        <DialogContent onCloseAutoFocus={reading.onCloseAutoFocus} className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {profileDecision === "approve"
                ? "批准人员资料修改"
                : profileDecision === "reject"
                  ? "驳回人员资料修改"
                  : "人员资料修改明细"}
            </DialogTitle>
            <DialogDescription>
              仅批准后才会写入正式人员档案。申请本人只能在线预览自己的附件；管理员下载当前或申请附件均会留痕，请妥善保管本地副本。
            </DialogDescription>
          </DialogHeader>

          <div className={`rounded-md border px-3 py-2 text-sm leading-6 ${
            profileDecision === "approve"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : profileDecision === "reject"
                ? "border-red-200 bg-red-50 text-red-900"
                : "border-sky-200 bg-sky-50 text-sky-900"
          }`}>
            <div>{selectedProfileApproval?.message}</div>
            <div className="mt-1 text-xs opacity-80">
              申请人：{actorLabel(selectedProfileApproval?.createdByName, selectedProfileApproval?.createdBy)}
            </div>
            {profileDecision === "approve" && (
              <div className="mt-1 text-xs opacity-80">
                本次只写入下方本人资料；部门、岗位、入职日期和工作区域可由管理员后续补充，不影响本次批准。
              </div>
            )}
          </div>

          {loadingProfileDetails && (
            <div className="flex min-h-28 items-center justify-center rounded-md border bg-muted/20 text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />正在安全加载资料变更
            </div>
          )}
          {profileDetailError && (
            <div className="flex flex-col items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-800 sm:flex-row sm:items-center">
              <span>{profileDetailError}</span>
              {selectedProfileApproval && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadProfileApprovalDetails(selectedProfileApproval)}
                >
                  <RefreshCw className="size-3.5" />重试
                </Button>
              )}
            </div>
          )}

          {!loadingProfileDetails && !profileDetailError && (
            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {Object.entries(groupedProfileChanges).length === 0 ? (
                <div className="grid justify-items-center gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-8 text-center text-sm text-amber-900" role="alert">
                  <span>没有可核对的资料差异，当前申请不可批准或驳回。</span>
                  {selectedProfileApproval && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => void loadProfileApprovalDetails(selectedProfileApproval, true)}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />重新加载明细
                    </Button>
                  )}
                </div>
              ) : Object.entries(groupedProfileChanges).map(([section, changes]) => (
                <section key={section} className="overflow-hidden rounded-md border" aria-label={section}>
                  <div className="border-b bg-muted/40 px-3 py-2 text-sm font-semibold">{section}</div>
                  <div className="divide-y">
                    {changes.map((change) => {
                      const hasAttachmentChange = Boolean(change.beforeAttachment || change.afterAttachment);
                      const attachmentChange = profileAttachmentChangeKind(change.beforeAttachment, change.afterAttachment);
                      const attachmentChangeCopy = PROFILE_ATTACHMENT_CHANGE_COPY[attachmentChange];
                      const requesterPreview = selectedProfileApproval?.notificationRole === "requester";
                      return (
                        <div key={change.field} className="grid gap-2 px-3 py-3 text-sm md:grid-cols-[9rem_1fr_1fr] md:items-start">
                          <div className="font-medium">
                            {change.label}
                            {change.sensitive && (
                                <Badge variant="outline" className="ml-2 border-amber-200 text-[10px] text-amber-700">敏感</Badge>
                              )}
                            {hasAttachmentChange && (
                              <Badge variant="outline" className={`ml-2 text-[10px] ${attachmentChangeCopy.className}`}>
                                {attachmentChangeCopy.label}
                              </Badge>
                            )}
                          </div>
                          {hasAttachmentChange ? (
                            <div className="grid gap-2 sm:grid-cols-2 md:col-span-2">
                              <ProfileAttachmentSnapshot
                                heading="当前档案"
                                attachment={change.beforeAttachment}
                                requested={false}
                                download={!requesterPreview}
                                busy={accessingProfileAttachmentId === change.beforeAttachment?.id}
                                disabled={Boolean(accessingProfileAttachmentId)}
                                onAccess={(attachment, download) => void accessProfileAttachment(attachment, download)}
                              />
                              <ProfileAttachmentSnapshot
                                heading="申请修改为"
                                attachment={change.afterAttachment}
                                requested
                                download={!requesterPreview}
                                busy={accessingProfileAttachmentId === change.afterAttachment?.id}
                                disabled={Boolean(accessingProfileAttachmentId)}
                                onAccess={(attachment, download) => void accessProfileAttachment(attachment, download)}
                              />
                            </div>
                          ) : (
                            <>
                              <div className="rounded-md bg-muted/30 px-3 py-2 text-muted-foreground">
                                <div className="mb-0.5 text-[11px]">修改前</div>
                                <div className="break-words whitespace-pre-wrap">{change.beforeValue || "未填写"}</div>
                              </div>
                              <div className="rounded-md bg-sky-50 px-3 py-2 text-sky-950">
                                <div className="mb-0.5 text-[11px] text-sky-700">申请修改为</div>
                                <div className="break-words whitespace-pre-wrap">{change.afterValue || "未填写"}</div>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {profileDecision && (
            <div className="grid gap-1.5">
              <label className="text-sm font-medium" htmlFor="profile-approval-note">
                审批说明{profileDecision === "reject" && <span className="ml-0.5 text-red-500">*</span>}
              </label>
              <Textarea
                id="profile-approval-note"
                rows={3}
                maxLength={500}
                value={profileNote}
                onChange={(event) => setProfileNote(event.target.value)}
                placeholder={profileDecision === "approve" ? "可填写核对说明" : "请说明需要修改的内容"}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={processingProfileApproval}
              onClick={closeProfileApproval}
            >
              {profileDecision ? "取消" : "关闭"}
            </Button>
            {profileDecision && (
              <Button
                variant={profileDecision === "approve" ? "default" : "destructive"}
                disabled={!profileActionReady}
                onClick={() => void processProfileApproval()}
              >
                {processingProfileApproval
                  ? <Loader2 className="size-4 animate-spin" />
                  : profileDecision === "approve"
                    ? <CheckCircle2 className="size-4" />
                    : <XCircle className="size-4" />}
                {processingProfileApproval
                  ? "处理中"
                  : profileDecision === "approve"
                    ? "批准并写入档案"
                    : "确认驳回"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {attachmentPreview.previewDialog}
    </>
  );
}
