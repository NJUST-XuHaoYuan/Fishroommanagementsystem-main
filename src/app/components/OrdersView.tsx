import { groupOrderShipments } from "../utils/orderShipments";
import { businessDate } from "../../../server/business-calendar.mjs";
import { useCallback, useState, useMemo, useRef, useEffect } from "react";
import {
  useStore, BioRecord, Order, OrderItem, OrderStatus, Shipment, ShipmentDamageReplacement, Product, StockItem,
  Customer, CustomerType, MaintenanceSaveResult, Personnel, ShipmentStatus, StockTankTransfer, StockTransferListItem, Store, TankGroup, uid,
  ORDER_SOURCE_OPTIONS, configuredPaymentMethod, configuredPaymentMethods,
  isPersonnelAccountEnabled, isPersonnelResigned, PaymentChannel, PaymentMethodSetting, isPaymentVerified, paymentChannelLabel,
  configuredOrderPackagingFee, configuredShippingCarriers, ShippingFeeMode, ShippingSettlementTiming,
} from "../store";
import { DataTable } from "./common";
import { MobileOrderCard, type OrderDetailTab } from "./MobileOrderCard";
import type { LinkedOrderTarget } from "../utils/linkedOrderNavigation";
import { OrdersToolbar } from "./OrdersToolbar";
import { itemDamageLabel, orderHandlingLabels, OrderProcessingHistory } from "./OrderProcessingHistory";
import { OrderVoucherPicker, voucherBlock } from "./OrderVoucherPicker";
import type { OrderVoucher } from "./OrderCustomerService";
import { OrderCustomerDetail, orderOwnerName } from "./OrderCustomerDetail";
import { SalesWorkbenchToolbar, SalesWorkbenchOrderList } from "./SalesWorkbenchToolbar";
import { OrderFollowupPanel } from "./OrderFollowupPanel";
import { readOrderFollowupSummary, salesCollectionRemaining, salesPendingShipment, type FollowupSummaryRow, type SalesTodoKind } from "../utils/salesWorkbench";
import { ShippingSettlementChoice } from "./ShippingSettlementChoice";
import { OrderCashierPanel } from "./OrderCashierPanel";
import { OrderCarePanel } from "./OrderCarePanel";
import { OrderCareDraftButton, OrderCareDraftDialog } from "./OrderCareDraftDialog";
import { OrderCustomerPointsPanel } from "./OrderCustomerPointsPanel";
import { OrderProofUploader as ProofUploader } from "./OrderProofUploader";
import { ShipmentWorkflowHeader } from "./ShipmentWorkflowHeader";
import { OrderCompletionActions, type OrderCompletionCheck } from "./OrderCompletionActions";
import { orderCompletionFinancialCheck } from "../../../server/order-completion-finance.mjs";
import { getRegisteredOrderCashSummary, getShippingSettlementSummary, shippingSettlementFilterStatus, shippingSettlementStatusLabel, type RegisteredOrderCashSummary } from "../utils/shippingSettlement";
import { orderPaymentProofSummary } from "../utils/orderPaymentProof";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { mergeNewCustomerApproval, OrderAcquisitionBadge, OrderAcquisitionTag } from "./OrderAcquisitionTag";
import { mergeNewCustomerLink } from "../utils/newCustomerLink";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { OrderOwnerAssignmentBadge, OrderOwnerAssignmentPanel, useOrderOwnerCandidates } from "./OrderOwnerAssignment";
import { customerServiceBlock, FixedOrderOwner, orderMembershipBlock, OrderCustomerMembership, useOrderCustomerService } from "./OrderCustomerService";
import { MiniMembershipReview } from "./MiniMembershipReview";
import { canManageMiniMemberships } from "../utils/miniMembershipPermissions";
import { StockStatusHistoryPanel } from "./StockStatusHistoryPanel";
import { StockOrderReleaseDetails, StockOrderReleaseLoadState, stockOrderReleaseTimelineEvents, useStockOrderReleaseHistory } from "./StockOrderReleaseHistory";
import { mergeOwnerAssignmentForSession, ownerSelectionHint, retainNewerOwnerAssignments } from "../utils/orderOwnerAssignment";
import { matchesWholesaleOrderFilter, mergeWholesaleOrderTagForSession, retainNewerWholesaleOrderTags, OrderWholesaleBadge, OrderWholesaleTag, type OrderWholesaleFilterValue } from "./OrderWholesaleTag";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "./ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { Input } from "./ui/input";
import { useIsMobile } from "./ui/use-mobile";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Checkbox } from "./ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "./ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { statusRingClass } from "./StatusIcon";
import { toast } from "sonner";
import {
  Fish, CheckCircle, XCircle, Eye, ShoppingCart, Plus, Trash2,
  ChevronDown, Check, Truck, X, MapPin, AlertTriangle,
  Camera, Clock, PackageCheck, Download, Video, ArrowRightLeft,
  MessageCircle, RotateCcw, Search,
  ChevronLeft, ChevronRight, Loader2, Tag, Gavel,
  CircleDollarSign, UploadCloud,
} from "lucide-react";
import { ShipDialog, ShipFormData } from "./ShipDialog";
import { currentTankLocationLabel, orderOutboundItems, stockLocationSnapshot, type ExpectedStockLocations, type StockLocationSnapshot } from "../utils/orderOutbound";
import { getInventoryOutStockIds, isPhysicallyInTank } from "../utils/inventory";
import { canRegisterMaintenanceLoss, requireMaintenanceLossPermissions, usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { ORIGINAL_VIDEO_ACCEPT, downloadMedia, uploadOriginalMedia } from "../utils/media";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { MediaVideo } from "./MediaVideo";
import { authJsonHeaders } from "../utils/authSession";
import { normalizeSiteId, siteName, visibleSitesForUser } from "../utils/sites";
import { mergeOrderDelta, orderSnapshotVersion, protectOrderReply, rememberOrderVersion, type OrderMutationDelta } from "../utils/orderMutationDelta";
import { indexOrderTanks, latestOrderStockPhotos, orderGroupLabel, replacementInventory } from "../utils/orderInventory";
import { orderFishSearchCodes, rankOrderSearchRows } from "../utils/orderSearch";
import { paymentClaimsForOrderScope } from "../utils/personalOrderWorkspace";
import { canManageOrderBusiness, isMyOrder, orderBusinessContext } from "../utils/orderBusinessOwnership";
import { beijingOrderCalendar, matchesPlannedShipmentRange } from "../utils/order-date-filters";
import {
  isAddressOrderSource,
  isPlatformOrderSource,
  isPlatformPaymentChannel,
  orderSourceBadgeClass,
  orderSourceLabel,
  platformOrderDisplayName,
  platformOrderNoForOrder,
  platformOrderNoLabel,
  platformPaymentChannelForOrderSource,
} from "../utils/orderSources";
import {
  formatBioRecordTime,
  minDatetimeForDate,
  normalizeBioRecordTime,
  nowDatetimeLocal,
} from "../utils/localDateTime";
import { PreciseDateTimeInput } from "./PreciseDateTimeInput";
import { TransferIssueFields, useTransferIssue } from "./TransferIssueFields";
import { TransferSlipDialog } from "./TransferSlipDialog";
import { notifyStockTransfersChanged, stockTransferRecordLabel } from "./StockTransferDialog";
import { useRecordMediaUpload } from "../utils/useRecordMediaUpload";
import { bioRecordFromDraft, hasBioRecordDraftContent } from "../utils/bioRecordDraft";
import {
  beginMaintenanceRequest,
  createMaintenanceClientMutationId,
  finishMaintenanceRequest,
  isMaintenanceRequestInFlight,
  maintenanceMutationTicket,
  maintenanceStockExpectedSnapshot,
  type MaintenanceMutationTicket,
} from "../utils/maintenanceMutation";
import {
  getBillableShippingFee,
  getOrderReceivable,
  hasActualShippingFee,
  orderHasPendingActualShippingFee,
  orderShippingFeeMode,
  shipmentHasPendingActualShippingFee,
  shippingFeeAdjustmentForOrder,
  shippingFeeModeLabel,
  SHIPPING_FEE_MODE_OPTIONS,
} from "../utils/orderFees";
import { ShipmentProofDialog, shipmentPackingProofs } from "./ShipmentProofDialog";
import { ShipmentPickingSlipDialog } from "./ShipmentPickingSlipDialog";
import { ShipmentCancelDialog } from "./ShipmentCancelDialog";
import { assertShipmentReceipt, shipmentJson, ShipmentResultUnknown } from "../utils/shipmentRequest";
import { mergeReturnHistory, type ShipmentReturnHistory } from "../utils/shipmentCancellation";
import { ShipmentFulfillmentCorrectionDialog, ShipmentFulfillmentRecord } from "./ShipmentFulfillmentCorrectionDialog";
import { fulfillmentCorrectionCanApply, shipmentFulfillmentState } from "../utils/shipmentFulfillmentCorrection";
import {
  actualShippingFeePayload,
  canApplyActualShippingFeeResponse,
  canEditShipmentActualShippingFee,
  MAX_ACTUAL_SHIPPING_FEE,
  normalizedPositiveShippingFee,
  normalizedRecordedShippingFee,
} from "../utils/shipmentFee";

// ─── Constants ────────────────────────────────────────────────────────────────

const SHIPMENT_STATUS_LABEL: Record<ShipmentStatus, string> = {
  preparing: "待发货",
  outbound: "已出库/待发货",
  shipped: "运输中",
  delivered: "已签收",
  damaged: "已报损",
};
const SHIP_METHOD_LABEL: Record<NonNullable<Shipment["shipMethod"]>, string> = {
  express: "物流发货",
  pickup: "上门自提",
};
const CUSTOMER_TYPE_OPTIONS: { value: Exclude<CustomerType, "">; label: string }[] = [
  { value: "B", label: "B端（批发）" },
  { value: "C", label: "C端（零售）" },
];
const ORDER_FORM_SCHEMA_VERSION = 3;
const MOBILE_ORDER_PAGE_SIZE = 12;
const NEW_ORDER_SOURCE_CHOICES = [
  {
    value: "平台下单",
    label: "抖音",
    description: "填写抖音订单编号，无需客户和地址",
    icon: Video,
  },
  {
    value: "闲鱼平台",
    label: "闲鱼",
    description: "填写闲鱼订单编号，无需客户和地址",
    icon: Tag,
  },
  {
    value: "微拍堂平台",
    label: "微拍堂",
    description: "填写微拍堂订单编号，无需客户和地址",
    icon: Gavel,
  },
  {
    value: "私域线上",
    label: "线上私域",
    description: "选择已绑定小程序的客户，填写收货地址并安排发货",
    icon: MessageCircle,
  },
  {
    value: "线下",
    label: "线下自提",
    description: "选择已绑定小程序的客户，由客户到店自提",
    icon: MapPin,
  },
  {
    value: "批发",
    label: "批发",
    description: "B 端客户免绑小程序，批发单不计提成",
    icon: PackageCheck,
  },
] as const;

function isPickupOrderSource(source?: string): boolean {
  return ["线下", "线下自提"].includes(String(source ?? "").trim());
}

function paymentMethodsForOrderSource(methods: PaymentMethodSetting[], source?: string): PaymentMethodSetting[] {
  const platformChannel = platformPaymentChannelForOrderSource(source);
  return methods.filter((method) => platformChannel
    ? method.channel === platformChannel
    : !isPlatformPaymentChannel(method.channel));
}

function paymentMethodDisplayLabel(method: Pick<PaymentMethodSetting, "name" | "channel">): string {
  const channelLabel = paymentChannelLabel(method.channel);
  return method.name === channelLabel ? method.name : `${method.name} · ${channelLabel}`;
}

function historicalOrderPaymentMethodId(orderId: string): string {
  return `historical-order-${orderId}`;
}


function effectiveOrderAddress(order?: Pick<Order, "shippingAddress"> | null, customer?: Pick<Customer, "address"> | null) {
  return String(order?.shippingAddress ?? "").trim() || String(customer?.address ?? "").trim();
}

type OrderPickerItem = {
  stockItemId: string;
  productId: string;
  price: number;
  minReturnPrice: number;
  minReturnPriceExempt?: boolean;
  minReturnPriceExemptReason?: "sick";
  commissionRate?: number;
};

function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[－–—]/g, "-")
    .replace(/\s+/g, "")
    .trim();
}

function normalizeFishCode(value: unknown): string {
  return normalizeSearchText(value).replace(/[-_]/g, "");
}

function splitFishCodeInput(value: string): string[] {
  const seen = new Set<string>();
  return value
    .split(/[\s,，、;；]+/)
    .map((code) => code.trim())
    .filter((code) => {
      const normalized = normalizeFishCode(code);
      if (!normalized || seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    });
}

type OrderApiErrorPayload = { code?: string; order?: Order; [key: string]: unknown };

class OrderApiError extends Error {
  code: string;
  payload: OrderApiErrorPayload;
  status: number;

  constructor(message: string, payload: OrderApiErrorPayload = {}, status = 0) {
    super(message);
    this.name = "OrderApiError";
    this.code = String(payload.code ?? "");
    this.payload = payload;
    this.status = status;
  }
}

async function postOrderApi(path: string, body: Record<string, unknown>, snapshot?: Store) {
  const base = orderSnapshotVersion(snapshot);
  const session = snapshot ? captureNewCustomerSession() : null;
  if (snapshot && !isNewCustomerSessionCurrent(session, snapshot.user)) throw new Error("登录状态已变化，请重新登录");
  const options: RequestInit = {
    method: "POST",
    headers: { ...authJsonHeaders(), ...(base ? { "X-Fishroom-Order-Base": base } : {}),
      ...(snapshot ? { "X-Fishroom-Order-Reply": "changes-v1" } : {}) },
    body: JSON.stringify(body),
  };
  const shipmentRequest = path.startsWith("shipments/");
  const { response, result } = shipmentRequest
    ? await shipmentJson(`/api/${path}`, options)
    : await fetch(`/api/${path}`, options).then(async response => ({ response, result: await response.json().catch(() => ({})) }));
  if (result.notification || result.order?.ownerAssignment || result.code === "CREDIT_SALE_CONFIRMATION_REQUIRED") {
    window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
  }
  if (!response.ok || !result.ok) {
    if (shipmentRequest && response.status === 409) window.dispatchEvent(new Event("fishroom:orders-reconcile"));
    throw new OrderApiError(result.error || `HTTP ${response.status}`, result, response.status);
  }
  if (shipmentRequest) assertShipmentReceipt(path, body, result.shipment);
  if (session) result.orderRequestSession = session;
  return result;
}

function mergeOperationLog(current: Store, operationLog: Store["operationLogs"][number] | undefined) {
  if (!operationLog) return current.operationLogs;
  const seen = new Set<string>();
  return [operationLog, ...(current.operationLogs ?? [])]
    .filter(log => {
      if (seen.has(log.id)) return false;
      seen.add(log.id);
      return true;
    })
    .slice(0, 10000);
}

function mergeApiRecord<T extends { id: string }>(items: T[], record?: T): T[] {
  if (!record) return items;
  const exists = items.some((item) => item.id === record.id);
  return exists
    ? items.map((item) => item.id === record.id ? record : item)
    : [record, ...items];
}

function applyOrderApiResult(
  setState: (value: Store | ((current: Store) => Store)) => void,
  result: {
    orderDelta?: OrderMutationDelta;
    orderReplyVersion?: string;
    orderRequestSession?: NewCustomerSession;
    returnHistory?: ShipmentReturnHistory;
    batchUpdates?: Store["batches"];
    orders?: Store["orders"];
    shipments?: Store["shipments"];
    order?: Store["orders"][number];
    shipment?: Store["shipments"][number];
    stock?: Store["stock"];
    batches?: Store["batches"];
    bioRecords?: Store["bioRecords"];
    publicCatalogPolicy?: Store["publicCatalogPolicy"];
    inventoryProjection?: Store["inventoryProjection"];
    operationLog?: Store["operationLogs"][number];
  },
  options: {
    requireExistingShipmentId?: string;
    shouldApply?: (current: Store) => boolean;
    session?: NewCustomerSession;
  } = {}
) {
  setState((current) => {
    if (result.orderRequestSession && !isNewCustomerSessionCurrent(result.orderRequestSession, current.user)) return current;
    if (options.session && !isNewCustomerSessionCurrent(options.session, current.user)) return current;
    if (options.shouldApply && !options.shouldApply(current)) return current;
    if (options.requireExistingShipmentId && !current.shipments.some(
      (shipment) => shipment.id === options.requireExistingShipmentId
    )) return current;
    const delta = result.orderDelta;
    const changed = delta ? mergeOrderDelta(current, delta) : null;
    if (delta && !changed) return current;
    const orders = changed?.orders ?? (Array.isArray(result.orders) ? result.orders : current.orders);
    const shipments = changed?.shipments ?? (Array.isArray(result.shipments) ? result.shipments : current.shipments);
    const updatedBatches = new Map(result.batchUpdates?.map(batch => [batch.id, batch]));
    const next = protectOrderReply(current, {
      ...current,
      orders: retainNewerOwnerAssignments(current.orders, retainNewerWholesaleOrderTags(current.orders, changed ? orders : mergeApiRecord(orders, result.order))),
      shipments: changed ? shipments : mergeApiRecord(shipments, result.shipment),
      stock: changed?.stock ?? (Array.isArray(result.stock) ? result.stock : current.stock),
      batches: updatedBatches.size ? current.batches.map(batch => updatedBatches.get(batch.id) ?? batch)
        : Array.isArray(result.batches) ? result.batches : current.batches,
      bioRecords: result.returnHistory ? mergeReturnHistory(current.bioRecords, result.returnHistory)
        : Array.isArray(result.bioRecords) ? result.bioRecords : current.bioRecords,
      publicCatalogPolicy: result.publicCatalogPolicy ?? current.publicCatalogPolicy,
      inventoryProjection: result.inventoryProjection ?? current.inventoryProjection,
      operationLogs: mergeOperationLog(current, result.operationLog),
    }, result);
    if (delta && !delta.partial && delta.base === orderSnapshotVersion(current) && next.orders.every((o, i) => o === orders[i])) {
      rememberOrderVersion(next, delta.version);
    }
    return next;
  });
  if (result.orderDelta?.partial) window.dispatchEvent(new Event("fishroom:orders-reconcile"));
  if (Array.isArray(result.stock) || result.orderDelta?.stock.updates.length || result.orderDelta?.stock.removed.length) notifyStockTransfersChanged();
  else if (result.returnHistory) notifyStockTransfersChanged();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function countsAsBillableShipment(shipment: Shipment): boolean {
  return shipment.status !== "preparing" && !(shipment.status === "damaged" && shipment.damageResolution === "reship");
}

function countsAsFulfillmentShipment(shipment: Shipment): boolean {
  return shipment.status !== "preparing";
}

function shipmentHasActuallyShipped(shipment: Shipment): boolean {
  if (shipment.shipMethod === "pickup" && shipment.packingWorkflowVersion !== 1 && shipment.status !== "preparing") return true;
  return ["shipped", "delivered", "damaged"].includes(shipment.status) ||
    Boolean(String(shipment.shippedAt ?? "").trim());
}

function calcAmountDue(order: Order, shipments: Shipment[] = []): number {
  return getOrderReceivable(order, shipments).calculatedReceivable;
}

function calcVerifiedNetPayment(order: Order): number {
  return Number((order.payments ?? [])
    .filter(isPaymentVerified)
    .reduce((sum, payment) => payment.type === "refund"
      ? sum - Number(payment.amount ?? 0)
      : sum + Number(payment.amount ?? 0), 0)
    .toFixed(2));
}

function isDamageRefundOrder(order: Order, shipments: Shipment[] = []): boolean {
  const orderShipments = shipments.filter((shipment) => shipment.orderId === order.id);
  return order.status === "damaged" ||
    orderShipments.some((shipment) => shipment.status === "damaged" && shipment.damageResolution === "refund");
}

type OrderStatusTag = {
  label: string;
  className: string;
};

const ORDER_STATUS_TAG_STYLE = {
  pendingShip: "bg-amber-50 text-amber-800",
  outNoTracking: "bg-sky-50 text-sky-800",
  receiving: "bg-sky-50 text-sky-800",
  completed: "bg-emerald-50 text-emerald-800",
  cancelled: "bg-muted text-muted-foreground",
  damaged: "bg-red-100 text-red-700",
  outbound: "bg-sky-100 text-sky-700",
  delivered: "bg-emerald-50 text-emerald-800",
  paymentVerified: "bg-emerald-50 text-emerald-800",
  paymentPending: "bg-amber-50 text-amber-800",
  paymentCredit: "bg-amber-50 text-amber-900",
  paymentExempt: "bg-muted text-muted-foreground",
};

function getOrderPaymentStatusTag(order: Order, shipments: Shipment[] = []): OrderStatusTag | null {
  if (order.status === "cancelled") return null;
  const summary = orderPaymentProofSummary(order, calcAmountDue(order, shipments));
  if (summary.amountDue === 0) {
    const cash = getRegisteredOrderCashSummary(order);
    if (cash.pendingRefundCount) return { label: "退款待核验", className: ORDER_STATUS_TAG_STYLE.paymentPending };
    if (cash.pendingProofCount || cash.pendingReceiptCount) return { label: "收款待核验", className: ORDER_STATUS_TAG_STYLE.paymentPending };
    if (cash.invalidRecordCount || cash.netRecorded !== 0) return { label: "收支待核对", className: ORDER_STATUS_TAG_STYLE.paymentPending };
    return cash.verifiedRefunded > 0 ? { label: "退款已核验", className: ORDER_STATUS_TAG_STYLE.paymentVerified } : null;
  }
  if (summary.amountDue - summary.verifiedAmount <= 0.005) return { label: order.shippingSettlementTiming && !getShippingSettlementSummary(order, shipments).finalized ? "已登记款已核验" : "已核销", className: ORDER_STATUS_TAG_STYLE.paymentVerified };
  const dispatched = shipments.some(shipment => shipment.orderId === order.id && shipment.status !== "preparing");
  const pending = summary.pendingProofAmount > 0;
  const rejected = order.paymentClaims?.some(claim => claim.status === "rejected");
  const label = pending ? "凭证待核验" : rejected ? "付款凭证已驳回" : "未上传付款凭证";
  return { label: label + (summary.creditAmount > 0 ? ` · ${dispatched ? "赊销" : "拟赊销"} ¥${summary.creditAmount.toFixed(2)}` : ""), className: summary.creditAmount > 0 ? ORDER_STATUS_TAG_STYLE.paymentCredit : ORDER_STATUS_TAG_STYLE.paymentPending };
}

function getAllOrderStatusTags(order: Order, shipments: Shipment[] = []): OrderStatusTag[] {
  const paymentTag = getOrderPaymentStatusTag(order, shipments);
  const tags = paymentTag ? [...getOrderStatusTags(order, shipments), paymentTag] : getOrderStatusTags(order, shipments);
  const freight = getShippingSettlementSummary(order, shipments);
  if (freight.enabled && order.status !== "cancelled") {
    tags.push({ label: shippingSettlementStatusLabel(freight.status), className: freight.status === "settled" ? ORDER_STATUS_TAG_STYLE.paymentVerified : ORDER_STATUS_TAG_STYLE.paymentPending });
  }
  return tags;
}

function getOrderStatusTags(order: Order, shipments: Shipment[] = []): OrderStatusTag[] {
  const orderShipments = shipments.filter((shipment) => shipment.orderId === order.id);
  const tags: OrderStatusTag[] = [];
  const correctedStates = orderShipments.map(shipmentFulfillmentState).filter(state => state?.pending);
  const fulfillmentPending = correctedStates.length > 0;
  if (fulfillmentPending) tags.push({
    label: correctedStates.some(state => state?.needsVerification) ? "履约待核实" : "实际尚未收到",
    className: ORDER_STATUS_TAG_STYLE.pendingShip,
  });

  if (order.status === "cancelled") {
    tags.push({ label: "已取消", className: ORDER_STATUS_TAG_STYLE.cancelled });
    return tags;
  }

  const handled = orderHandlingLabels(order, orderShipments);
  for (const label of handled) {
    tags.push({ label, className: label.includes("报损") ? ORDER_STATUS_TAG_STYLE.damaged
      : label.includes("待核对") ? ORDER_STATUS_TAG_STYLE.paymentPending : ORDER_STATUS_TAG_STYLE.cancelled });
  }
  if (order.status === "completed") {
    tags.push({ label: fulfillmentPending ? "原登记已完成" : "已完成", className: fulfillmentPending ? ORDER_STATUS_TAG_STYLE.cancelled : ORDER_STATUS_TAG_STYLE.completed });
    return tags;
  }

  const activeShipments = orderShipments.filter(countsAsFulfillmentShipment);
  const activeShippedItemIds = new Set(activeShipments.flatMap((shipment) => shipment.itemStockIds ?? []));
  const inventoryActiveItems = order.items.filter((item) => !item.inventoryRemovedAt);
  const removedInventoryCount = order.items.length - inventoryActiveItems.length;
  const hasUnshippedItems = inventoryActiveItems.some((item) => !activeShippedItemIds.has(item.stockItemId));
  const outboundShipments = activeShipments.filter((shipment) => shipment.status === "outbound");
  const shippedInProgress = activeShipments.filter((shipment) => shipment.status === "shipped");
  const needsTracking = shippedInProgress.some((shipment) =>
    (shipment.shipMethod ?? "express") !== "pickup" && !String(shipment.trackingNo ?? "").trim()
  );
  const waitingReceive = shippedInProgress.some((shipment) =>
    (shipment.shipMethod ?? "express") !== "pickup" && !!String(shipment.trackingNo ?? "").trim()
  );
  const allResolved = activeShipments.length > 0 && activeShipments.every((shipment) =>
    shipment.status === "delivered" || shipment.status === "damaged"
  );

  if (removedInventoryCount > 0) {
    tags.push({
      label: `库存已移除 ${removedInventoryCount} 件`,
      className: ORDER_STATUS_TAG_STYLE.cancelled,
    });
  }

  if (activeShipments.length === 0 && inventoryActiveItems.length > 0) {
    tags.push({
      label: isPickupOrderSource(order.source) ? "待自提" : "待发货",
      className: ORDER_STATUS_TAG_STYLE.pendingShip,
    });
    return tags;
  }

  if (hasUnshippedItems) {
    tags.push({
      label: isPickupOrderSource(order.source) ? "部分未自提" : "部分未发货",
      className: ORDER_STATUS_TAG_STYLE.pendingShip,
    });
  }
  if (outboundShipments.length > 0) {
    tags.push({
      label: outboundShipments.every(isPickupShipment)
        ? hasUnshippedItems ? "部分已出库/待自提" : "已出库/待自提"
        : hasUnshippedItems ? "部分已出库/待发货" : "已出库/待发货",
      className: ORDER_STATUS_TAG_STYLE.outbound,
    });
  }
  if (needsTracking) {
    tags.push({
      label: hasUnshippedItems ? "部分已出库/待填单号" : "已出库/待填单号",
      className: ORDER_STATUS_TAG_STYLE.outNoTracking,
    });
  }
  if (waitingReceive) {
    tags.push({
      label: hasUnshippedItems ? "部分待收货" : "待收货",
      className: ORDER_STATUS_TAG_STYLE.receiving,
    });
  }
  if (allResolved && !hasUnshippedItems && !fulfillmentPending && activeShipments.some(s => s.status === "delivered")) {
    tags.push({
      label: isPickupOrderSource(order.source) ? "已自提" : "已签收",
      className: ORDER_STATUS_TAG_STYLE.delivered,
    });
  }

  return tags;
}

function getOrderStatusText(order: Order, shipments: Shipment[] = []): string {
  return getAllOrderStatusTags(order, shipments).map((tag) => tag.label).join("、");
}

function hasPaymentRecords(order: Order): boolean {
  return (order.payments ?? []).length > 0;
}

function todayDateString(): string {
  return businessDate();
}

function expectedBioRecord(record: BioRecord) {
  return {
    id: record.id,
    stockItemId: record.stockItemId,
    date: record.date,
    text: record.text,
    photos: [...(record.photos ?? [])],
    videos: [...(record.videos ?? [])],
  };
}

function orderNoSequence(orderNo: string): number {
  const match = orderNo.match(/(\d+)$/);
  return match ? Number(match[1]) || 0 : 0;
}

function compareOrdersByCreatedDesc(a: Order, b: Order): number {
  const aCreated = a.createdAt || "";
  const bCreated = b.createdAt || "";
  if (aCreated || bCreated) {
    const createdCompare = bCreated.localeCompare(aCreated);
    if (createdCompare !== 0) return createdCompare;
  }
  const dateCompare = b.date.localeCompare(a.date);
  if (dateCompare !== 0) return dateCompare;
  const sequenceCompare = orderNoSequence(b.orderNo) - orderNoSequence(a.orderNo);
  if (sequenceCompare !== 0) return sequenceCompare;
  return b.orderNo.localeCompare(a.orderNo);
}

function fmtDatetime(iso: string): string {
  return iso.replace("T", " ");
}

function formatLocalDateTimeMinute(value: string | undefined, emptyLabel: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return emptyLabel;
  const localMatch = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (localMatch && !/[zZ]|[+-]\d{2}:\d{2}$/.test(raw)) {
    return `${localMatch[1]} ${localMatch[2]}`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw.replace("T", " ").slice(0, 16);
  const local = new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16).replace("T", " ");
}

function formatOrderCreatedAt(value?: string): string {
  return formatLocalDateTimeMinute(value, "历史订单未记录");
}

function formatShipmentCreatedAt(value?: string): string {
  return formatLocalDateTimeMinute(value, "历史发货未记录");
}

function normalizedContactReference(value?: string): string {
  return String(value ?? "").trim();
}

function getDefaultContactPersonnel(personnel: Personnel[], username?: string): Personnel | undefined {
  const activePersonnel = personnel.filter((person) => !isPersonnelResigned(person));
  const reference = normalizedContactReference(username);
  if (!reference) return undefined;
  const usernameMatch = activePersonnel.find((person) => normalizedContactReference(person.username) === reference);
  if (usernameMatch) return usernameMatch;
  return undefined;
}

function resolveOrderContactPersonnel(
  personnel: Personnel[],
  order: Pick<Order, "contactPersonnelId" | "contactPerson">,
  requireEnabledAccount = false
): Personnel | undefined {
  const isEligible = (person: Personnel) =>
    requireEnabledAccount ? isPersonnelAccountEnabled(person) : !isPersonnelResigned(person);
  const personnelId = normalizedContactReference(order.contactPersonnelId);
  if (personnelId) {
    return personnel.find((person) =>
      normalizedContactReference(person.id) === personnelId && isEligible(person)
    );
  }

  const reference = normalizedContactReference(order.contactPerson);
  if (!reference) return undefined;
  const matches = personnel.filter((person) =>
    isEligible(person) &&
    [person.name, person.username].some((value) => normalizedContactReference(value) === reference)
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function isActiveOrder(order: Order): boolean {
  return order.status !== "completed" && order.status !== "cancelled";
}

function excelEscape(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function money(value: number | undefined): string {
  return `¥${Number(value ?? 0).toFixed(2)}`;
}

function normalizeMoneyAmount(value: unknown): number {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Number(amount.toFixed(2));
}

function normalizeMinReturnPrice(value: unknown): number {
  return normalizeMoneyAmount(value);
}

function isMinimumReturnPriceExempt(
  item: { minReturnPriceExempt?: boolean },
  stockItem?: Pick<StockItem, "status"> | null
): boolean {
  return item.minReturnPriceExempt === true || stockItem?.status === "sick";
}

function orderMinimumReturnTotal(items: { minReturnPrice?: number; minReturnPriceExempt?: boolean }[]): number {
  return items.reduce(
    (sum, item) => sum + (item.minReturnPriceExempt ? 0 : normalizeMinReturnPrice(item.minReturnPrice)),
    0
  );
}

function orderGoodsNetTotal(itemsTotal: number, discount: number): number {
  return Number((itemsTotal - normalizeMoneyAmount(discount)).toFixed(2));
}

function draftAmountLabel(amount: number): string {
  return amount < 0 ? "请调整优惠" : `¥${amount.toFixed(2)}`;
}

function productMinReturnPrice(product?: Pick<Product, "minReturnPrice"> | null): number {
  return normalizeMinReturnPrice(product?.minReturnPrice);
}

function orderItemMinReturnPrice(
  item: { minReturnPrice?: number; productId?: string },
  product?: Pick<Product, "minReturnPrice"> | null
): number {
  if (item.minReturnPrice != null) return normalizeMinReturnPrice(item.minReturnPrice);
  return productMinReturnPrice(product);
}

function safeExcelFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, "_");
}

function effectiveItemPlannedShipDate(order: Order, _item: OrderItem): string {
  return order.plannedShipDate || "";
}

function activeShippedItemIds(orderId: string, shipments: Shipment[]): Set<string> {
  return new Set(
    shipments
      .filter((shipment) => shipment.orderId === orderId && countsAsFulfillmentShipment(shipment))
      .flatMap((shipment) => shipment.itemStockIds ?? [])
  );
}

function subTankNameFromState(state: Store, id?: string): string {
  return id ? currentTankLocationLabel(id, state.tankGroups, state.sites) : "—";
}

function isPickupShipment(shipment: Shipment): boolean {
  return shipment.shipMethod === "pickup" || String(shipment.carrier ?? "").includes("上门自取");
}

function shipmentStatusText(shipment: Shipment) {
  if (isPickupShipment(shipment)) {
    if (shipment.status === "outbound") return "已出库/待自提";
    if (shipment.status === "delivered") return "已自提";
  }
  return SHIPMENT_STATUS_LABEL[shipment.status];
}

function hasPendingTrackingShipmentOrder(order: Pick<Order, "id">, shipments: Shipment[]): boolean {
  return shipments.some((shipment) =>
    shipment.orderId === order.id &&
    shipment.status === "outbound" &&
    !isPickupShipment(shipment)
  );
}

type PendingTrackingShipmentRow = {
  shipmentId: string;
  shipDate: string;
  shipmentCreatedAt: string;
  carrier: string;
  orderNo: string;
  orderIndex: number;
  customerName: string;
  phone: string;
  wechat: string;
  douyin: string;
  address: string;
  contactPerson: string;
  productName: string;
  size: string;
  origin: string;
  code: string;
  tankName: string;
  stockStatus: string;
  price: number;
  orderNotes: string;
  shipmentNotes: string;
  stockNotes: string;
};

type ShipmentWeatherDay = {
  date?: string;
  weather?: string;
  tempMin?: number;
  tempMax?: number;
  precipitationProbabilityMax?: number;
};

type ShipmentWeatherResponse = {
  ok?: boolean;
  locationName?: string;
  forecast?: ShipmentWeatherDay[];
  error?: string;
};

function collectPendingTrackingShipmentRows(orders: Order[], state: Store): PendingTrackingShipmentRow[] {
  const customers = state.customers ?? [];
  const product = (id: string) => state.products.find((entry) => entry.id === id);
  const stockItem = (id: string) => state.stock.find((entry) => entry.id === id);
  const customer = (id: string) => customers.find((entry) => entry.id === id);

  const targetOrderIds = new Set(orders.map((order) => order.id));
  const targetShipments = state.shipments
    .filter((shipment) =>
      targetOrderIds.has(shipment.orderId) &&
      shipment.status === "outbound" &&
      !isPickupShipment(shipment)
    )
    .slice()
    .sort((a, b) =>
      a.shipDate.localeCompare(b.shipDate) ||
      formatShipmentCreatedAt(a.createdAt).localeCompare(formatShipmentCreatedAt(b.createdAt))
    );

  const rows = targetShipments.flatMap((shipment) => {
    const order = orders.find((entry) => entry.id === shipment.orderId);
    if (!order) return [];
    const orderCustomer = customer(order.customerId);
    return (shipment.itemStockIds ?? []).flatMap((stockItemId, index) => {
      const orderItem = order.items.find((item) => item.stockItemId === stockItemId);
      if (!orderItem) return [];
      const stock = stockItem(orderItem.stockItemId);
      const itemProduct = product(orderItem.productId);
      return [{
        shipmentId: shipment.id,
        shipDate: shipment.shipDate,
        shipmentCreatedAt: formatShipmentCreatedAt(shipment.createdAt),
        carrier: shipment.carrier || "",
        orderNo: order.orderNo,
        orderIndex: index + 1,
        customerName: orderCustomer?.name ?? "—",
        phone: orderCustomer?.phone || "",
        wechat: orderCustomer?.wechat || "",
        douyin: orderCustomer?.douyin || "",
        address: effectiveOrderAddress(order, orderCustomer) || "待确认",
        contactPerson: order.contactPerson || "",
        productName: itemProduct?.name ?? orderItem.productId,
        size: itemProduct?.size ?? "",
        origin: itemProduct?.origin ?? "",
        code: stock?.code ?? "",
        tankName: subTankNameFromState(state, stock?.subTankId),
        stockStatus: stock?.status === "sick" ? "疾病" : stock?.status === "feeding" ? "开口" : "正常",
        price: orderItem.price,
        orderNotes: order.notes || "",
        shipmentNotes: shipment.notes || "",
        stockNotes: stock?.notes || "",
      }];
    });
  });

  return rows;
}

function groupPendingTrackingRows(rows: PendingTrackingShipmentRow[]): PendingTrackingShipmentRow[][] {
  const shipmentGroups = new Map<string, PendingTrackingShipmentRow[]>();
  for (const row of rows) {
    shipmentGroups.set(row.shipmentId, [...(shipmentGroups.get(row.shipmentId) ?? []), row]);
  }
  return [...shipmentGroups.values()];
}

function normalizeWeatherAddress(address: unknown): string {
  return String(address ?? "").trim();
}

function formatWeatherDate(date?: string): string {
  const match = String(date ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(date ?? "").trim() || "日期未知";
  return `${Number(match[2])}月${Number(match[3])}日`;
}

function formatShipmentWeatherDay(day: ShipmentWeatherDay): string {
  const weather = String(day.weather ?? "").trim() || "天气未知";
  const tempParts = [
    typeof day.tempMin === "number" ? `${Math.round(day.tempMin)}℃` : "",
    typeof day.tempMax === "number" ? `${Math.round(day.tempMax)}℃` : "",
  ].filter(Boolean);
  const temp = tempParts.length === 2 ? `${tempParts[0]}~${tempParts[1]}` : tempParts[0] || "";
  const rain = typeof day.precipitationProbabilityMax === "number"
    ? `降水概率${Math.round(day.precipitationProbabilityMax)}%`
    : "";
  return [formatWeatherDate(day.date), weather, temp, rain].filter(Boolean).join(" ");
}

function formatShipmentWeatherForecast(result?: ShipmentWeatherResponse): string {
  if (!result?.ok || !Array.isArray(result.forecast) || result.forecast.length === 0) {
    return result?.error ? `未获取到预报：${result.error}` : "未获取到预报";
  }
  const location = String(result.locationName ?? "").trim();
  const days = result.forecast.slice(0, 2).map(formatShipmentWeatherDay).filter(Boolean);
  return [location ? `预报地点：${location}` : "", ...days].filter(Boolean).join("；") || "未获取到预报";
}

async function fetchWeatherForecastsForPendingTrackingRows(rows: PendingTrackingShipmentRow[]): Promise<Map<string, string>> {
  const addresses = [...new Set(rows
    .map((row) => normalizeWeatherAddress(row.address))
    .filter((address) => address && address !== "待确认")
  )];
  const forecasts = new Map<string, string>();
  if (addresses.length === 0) return forecasts;

  toast.info("正在获取发货目的地未来两天天气预报…");
  await Promise.all(addresses.map(async (address) => {
    try {
      const response = await fetch(`/api/weather/forecast?address=${encodeURIComponent(address)}`, {
        method: "GET",
        headers: authJsonHeaders(),
      });
      const result = await response.json().catch(() => ({})) as ShipmentWeatherResponse;
      forecasts.set(address, response.ok && result.ok ? formatShipmentWeatherForecast(result) : formatShipmentWeatherForecast({
        ok: false,
        error: String(result?.error ?? `HTTP ${response.status}`),
      }));
    } catch (error) {
      forecasts.set(address, formatShipmentWeatherForecast({
        ok: false,
        error: error instanceof Error ? error.message : "请求失败",
      }));
    }
  }));
  return forecasts;
}

function weatherForPendingTrackingRow(row: PendingTrackingShipmentRow, forecasts: Map<string, string>): string {
  const address = normalizeWeatherAddress(row.address);
  if (!address || address === "待确认") return "地址待确认，未获取到预报";
  return forecasts.get(address) ?? "未获取到预报";
}

async function exportPendingTrackingShipmentsExcel(orders: Order[], state: Store) {
  const rows = collectPendingTrackingShipmentRows(orders, state);

  if (rows.length === 0) {
    toast.error("没有符合条件的发货商品：需已出库、未确认发货且不是上门自取");
    return;
  }

  const shipmentGroupList = groupPendingTrackingRows(rows);
  const weatherForecasts = await fetchWeatherForecastsForPendingTrackingRows(rows);

  const tableRow = (cells: unknown[], header = false, className = "") =>
    `<tr${className ? ` class="${className}"` : ""}>${cells.map((cell) => `<${header ? "th" : "td"} class="text">${excelEscape(cell)}</${header ? "th" : "td"}>`).join("")}</tr>`;
  const table = (title: string, dataRows: { cells: unknown[]; className?: string }[]) => `
    <table>
      <tr><td class="section" colspan="4">${excelEscape(title)}</td></tr>
      ${dataRows.map((row) => tableRow(row.cells, false, row.className)).join("")}
    </table>
  `;

  const groupedRows = shipmentGroupList.flatMap((items, index) => {
    const first = items[0];
    const sortedItems = [...items].sort((a, b) =>
      a.tankName.localeCompare(b.tankName, "zh-Hans-CN") ||
      a.productName.localeCompare(b.productName, "zh-Hans-CN") ||
      a.code.localeCompare(b.code, "zh-Hans-CN")
    );
    return [
      {
        className: "order-row",
        cells: [
          `订单 ${index + 1} 客户`,
          first.customerName,
          "发货地址",
          first.address,
        ],
      },
      {
        className: "note-row",
        cells: ["订单备注", first.orderNotes || "—", "商品数", `${items.length} 条`],
      },
      {
        className: "weather-row",
        cells: ["未来两天天气", weatherForPendingTrackingRow(first, weatherForecasts), "预报来源", "Open-Meteo"],
      },
      {
        className: "item-header",
        cells: ["商品名", "缸位", "尺寸", "备注"],
      },
      ...sortedItems.map((item, itemIndex) => ({
        className: "item-row",
        cells: [
          `${itemIndex + 1}. ${item.productName}`,
          item.tankName,
          item.size,
          item.stockNotes,
        ],
      })),
      { className: "spacer-row", cells: ["", "", "", ""] },
    ];
  });

  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: Arial, "Microsoft YaHei", sans-serif; }
          table { border-collapse: collapse; margin-bottom: 20px; width: 100%; }
          th, td { border: 1px solid #d9d9d9; padding: 6px 8px; font-size: 12px; vertical-align: top; }
          th { background: #f3f6f8; font-weight: 700; }
          .section { background: #0f70a8; color: #fff; font-size: 14px; font-weight: 700; }
          .order-row td { background: #eaf5ff; font-weight: 700; }
          .note-row td { background: #f7fbff; color: #333; }
          .weather-row td { background: #ecfdf5; color: #064e3b; }
          .item-header td { background: #eef2f6; font-weight: 700; text-align: center; }
          .item-row td { background: #fff; }
          .item-row td:first-child { font-weight: 700; }
          .spacer-row td { height: 10px; background: #fff; border-left: none; border-right: none; }
          .text { mso-number-format: "\\@"; }
        </style>
      </head>
      <body>
        ${table(
          "出库发货表（按订单分组）",
          groupedRows
        )}
      </body>
    </html>`;
  const blob = new Blob(["\ufeff", html], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeExcelFilename(todayDateString())}_出库发货表.xls`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast.success(`已导出 ${rows.length} 条已出库待发货商品`);
}

async function exportPendingTrackingShipmentsWord(orders: Order[], state: Store) {
  const rows = collectPendingTrackingShipmentRows(orders, state);
  if (rows.length === 0) {
    toast.error("没有符合条件的发货商品：需已出库、未确认发货且不是上门自取");
    return;
  }

  const shipmentGroupList = groupPendingTrackingRows(rows);
  const weatherForecasts = await fetchWeatherForecastsForPendingTrackingRows(rows);
  const blocks = shipmentGroupList.map((items, index) => {
    const first = items[0];
    const sortedItems = [...items].sort((a, b) =>
      a.tankName.localeCompare(b.tankName, "zh-Hans-CN") ||
      a.productName.localeCompare(b.productName, "zh-Hans-CN") ||
      a.code.localeCompare(b.code, "zh-Hans-CN")
    );
    return `
      <div class="order-block">
        <table>
          <thead>
            <tr class="order-head">
              <th colspan="4">
                <div class="order-title">订单 ${index + 1} · ${excelEscape(first.customerName)}</div>
                <div class="muted">商品数：${excelEscape(`${items.length} 条`)}</div>
              </th>
              <th class="order-no">${excelEscape(first.orderNo)}</th>
            </tr>
            <tr class="meta-row">
              <th class="meta-label">收货地址</th>
              <td colspan="4">${excelEscape(first.address)}</td>
            </tr>
            <tr class="meta-row">
              <th class="meta-label">订单备注</th>
              <td colspan="4">${excelEscape(first.orderNotes || "—")}</td>
            </tr>
            <tr class="meta-row weather-row">
              <th class="meta-label">未来两天天气</th>
              <td colspan="4">${excelEscape(weatherForPendingTrackingRow(first, weatherForecasts))}</td>
            </tr>
            <tr>
              <th class="idx">#</th>
              <th>商品名</th>
              <th>缸位</th>
              <th class="size">尺寸</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody>
            ${sortedItems.map((item, itemIndex) => `
              <tr>
                <td class="idx">${itemIndex + 1}</td>
                <td>${excelEscape(item.productName)}</td>
                <td>${excelEscape(item.tankName)}</td>
                <td class="size">${excelEscape(item.size || "—")}</td>
                <td>${excelEscape(item.stockNotes || "—")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  }).join("");

  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          @page { size: A4 portrait; margin: 14mm 12mm; }
          body { font-family: Arial, "Microsoft YaHei", sans-serif; color: #111827; font-size: 10.5pt; }
          h1 { margin: 0 0 4pt; font-size: 18pt; }
          .summary { margin-bottom: 12pt; color: #4b5563; font-size: 9.5pt; }
          .order-block { page-break-inside: avoid; break-inside: avoid; margin-bottom: 12pt; }
          .order-title { font-size: 13pt; font-weight: 700; }
          .order-no { font-weight: 700; color: #0f70a8; white-space: nowrap; }
          .muted { margin-top: 2pt; color: #6b7280; font-size: 9pt; }
          .meta-label { font-weight: 700; background: #f8fafc; color: #475569; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th, td { border: 1px solid #cbd5e1; padding: 6pt 7pt; vertical-align: top; word-break: break-word; }
          th { background: #f3f6f8; font-weight: 700; text-align: left; }
          .order-head th { background: #eaf5ff; }
          .meta-row th, .meta-row td { background: #fff; }
          .meta-row .meta-label { background: #f8fafc; }
          .weather-row th, .weather-row td { background: #ecfdf5; color: #064e3b; }
          .idx { width: 22pt; text-align: center; }
          .size { width: 48pt; text-align: center; }
        </style>
      </head>
      <body>
        <h1>出库发货表</h1>
        <div class="summary">共 ${shipmentGroupList.length} 个发货单，${rows.length} 条商品 · 导出时间 ${new Date().toLocaleString("zh-CN", { hour12: false })}</div>
        ${blocks}
      </body>
    </html>`;

  const blob = new Blob(["\ufeff", html], { type: "application/msword;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeExcelFilename(todayDateString())}_出库发货表_打印版.doc`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast.success(`已导出 Word 打印版：${rows.length} 条已出库待发货商品`);
}

export function exportOrdersExcel(orders: Order[], state: Store) {
  if (orders.length === 0) {
    toast.error("请先选择要导出的订单");
    return;
  }
  const customers = state.customers ?? [];
  const product = (id: string) => state.products.find((entry) => entry.id === id);
  const stockItem = (id: string) => state.stock.find((entry) => entry.id === id);
  const batch = (id?: string) => state.batches.find((entry) => entry.id === id);
  const customer = (id: string) => customers.find((entry) => entry.id === id);
  const subTankName = (id?: string) => subTankNameFromState(state, id);
  const shipmentsForOrder = (orderId: string) => state.shipments.filter((shipment) => shipment.orderId === orderId);
  const shipmentForItem = (orderShipments: Shipment[], stockItemId: string) =>
    orderShipments.find((shipment) => (shipment.itemStockIds ?? []).includes(stockItemId));
  const joinedShipmentProducts = (order: Order, shipment: Shipment) =>
    (shipment.itemStockIds ?? []).map((stockItemId) => {
      const orderItem = order.items.find((item) => item.stockItemId === stockItemId);
      const stock = stockItem(stockItemId);
      const itemProduct = product(orderItem?.productId ?? stock?.productId ?? "");
      return `${itemProduct?.name ?? orderItem?.productId ?? stockItemId}${stock?.code ? `(${stock.code})` : ""}`;
    }).join("、");

  const row = (cells: unknown[], header = false) =>
    `<tr>${cells.map((cell) => `<${header ? "th" : "td"} class="text">${excelEscape(cell)}</${header ? "th" : "td"}>`).join("")}</tr>`;
  const table = (title: string, headers: string[], rows: unknown[][]) => `
    <table>
      <tr><td class="section" colspan="${headers.length}">${excelEscape(title)}</td></tr>
      ${row(headers, true)}
      ${rows.length > 0 ? rows.map((cells) => row(cells)).join("") : row(["暂无记录", ...Array(headers.length - 1).fill("")])}
    </table>
  `;

  const orderRows = orders.map((order, index) => {
    const orderCustomer = customer(order.customerId);
    const orderShipments = shipmentsForOrder(order.id);
    const itemSubtotal = order.items.reduce((sum, item) => sum + item.price, 0);
    const billableShippingFee = getBillableShippingFee(order, state.shipments);
    const shippingDiscount = orderShippingFeeMode(order) === "free" ? billableShippingFee : 0;
    const amountDue = calcAmountDue(order, state.shipments);
    return [
      index + 1,
      order.orderNo,
      getOrderStatusText(order, state.shipments),
      orderSourceLabel(order.source),
      platformOrderNoForOrder(order),
      orderCustomer?.name ?? (isPlatformOrderSource(order.source) ? platformOrderDisplayName(order) : "—"),
      orderCustomer?.phone || "",
      isAddressOrderSource(order.source) ? effectiveOrderAddress(order, orderCustomer) || "" : "",
      order.date,
      isPickupOrderSource(order.source)
        ? "无需发货"
        : order.status === "completed" ? "—" : order.plannedShipDate || "—",
      order.contactPerson || "",
      order.items.length,
      orderShipments.length,
      money(itemSubtotal),
      shippingFeeModeLabel(orderShippingFeeMode(order)),
      money(billableShippingFee),
      money(order.packagingFee),
      money(order.discount),
      money(shippingDiscount),
      money(amountDue),
      order.notes || "",
    ];
  });

  const productRows = orders.flatMap((order) => {
    const orderCustomer = customer(order.customerId);
    const orderShipments = shipmentsForOrder(order.id);
    const activeShipments = orderShipments.filter(countsAsFulfillmentShipment);
    const shippedItemIds = new Set(activeShipments.flatMap((shipment) => shipment.itemStockIds ?? []));
    return order.items.map((orderItem, index) => {
      const stock = stockItem(orderItem.stockItemId);
      const itemProduct = product(orderItem.productId);
      const itemBatch = batch(stock?.batchId);
      const itemShipment = shipmentForItem(orderShipments, orderItem.stockItemId);
      return [
        order.orderNo,
        orderCustomer?.name ?? (isPlatformOrderSource(order.source) ? platformOrderDisplayName(order) : "—"),
        index + 1,
        stock?.code ?? "",
        orderItem.stockItemId,
        itemProduct?.name ?? orderItem.productId,
        itemProduct?.size ?? "",
        itemProduct?.origin ?? "",
        subTankName(stock?.subTankId),
        itemBatch?.batchNo ?? "",
        itemBatch?.supplier ?? "",
        stock?.inDate ?? "",
        isPickupOrderSource(order.source) ? "无需发货" : effectiveItemPlannedShipDate(order, orderItem) || "",
        stock?.status === "sick" ? "疾病" : stock?.status === "feeding" ? "开口" : "正常",
        stock?.lost
          ? "已损耗"
          : itemShipment?.status === "outbound"
            ? isPickupShipment(itemShipment) ? "已出库待自提" : "已出库待发货"
            : shippedItemIds.has(orderItem.stockItemId)
              ? isPickupOrderSource(order.source) ? "已自提" : "已发货"
              : isPickupOrderSource(order.source) ? "待自提" : "待发货",
        itemShipment ? `发货单${orderShipments.findIndex((shipment) => shipment.id === itemShipment.id) + 1}` : "",
        money(orderItem.price),
        stock?.notes ?? "",
      ];
    });
  });

  const shipmentRows = orders.flatMap((order) => {
    const orderCustomer = customer(order.customerId);
    return shipmentsForOrder(order.id).map((shipment, index) => [
      order.orderNo,
      orderCustomer?.name ?? (isPlatformOrderSource(order.source) ? platformOrderDisplayName(order) : "—"),
      index + 1,
      SHIP_METHOD_LABEL[shipment.shipMethod ?? "express"],
      shipment.shipDate,
      shipment.shippedAt || "",
      shipment.deliveredAt || "",
      shipmentFulfillmentState(shipment)?.label || "未更正",
      shipment.fulfillmentCorrection?.shippingTimeStatus === "known" ? shipment.fulfillmentCorrection.actualShippedAt || "" : shipment.fulfillmentCorrection ? "无法核实" : "",
      shipmentFulfillmentState(shipment)?.receiptLabel || "",
      shipment.fulfillmentCorrection?.actualDeliveredAt || "",
      shipment.carrier || "—",
      shipment.trackingNo || "—",
      shipmentStatusText(shipment),
      shipment.damageResolution === "refund" ? "退款" : shipment.damageResolution === "reship" ? "补发" : "",
      shipmentHasPendingActualShippingFee(order, shipment) ? "待补运费" : money(shipment.actualShippingFee ?? 0),
      (shipment.itemStockIds ?? []).length,
      joinedShipmentProducts(order, shipment),
      shipment.notes || "",
    ]);
  });

  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: Arial, "Microsoft YaHei", sans-serif; }
          table { border-collapse: collapse; margin-bottom: 18px; width: 100%; }
          th, td { border: 1px solid #d9d9d9; padding: 6px 8px; font-size: 12px; vertical-align: top; }
          th { background: #f3f6f8; font-weight: 700; }
          .section { background: #0f70a8; color: #fff; font-size: 14px; font-weight: 700; }
          .text { mso-number-format: "\\@"; }
        </style>
      </head>
      <body>
        ${table("订单汇总", ["序号", "订单号", "状态", "来源", "平台订单编号", "客户", "手机", "收货地址", "下单日期", "预计发货", "订单负责人", "商品数", "发货单数", "商品小计", "运费方式", "计费运费", "包装费", "订单优惠", "包邮折扣", "订单应收", "备注"], orderRows)}
        ${table("商品明细", ["订单号", "客户", "序号", "编号", "库存ID", "商品", "尺寸", "产地", "缸位", "批次", "供应商", "入库日期", "计划发货", "状态", "发货状态", "所属发货单", "售价", "备注"], productRows)}
        ${table("发货信息", ["订单号", "客户", "发货单", "方式", "原登记发货日期", "原登记发货时间", "原登记签收时间", "履约核对状态", "实际发货时间", "实际收货情况", "实际签收时间", "承运方", "运单号", "原登记状态", "报损处理", "实际运费", "商品数", "商品", "备注"], shipmentRows)}
      </body>
    </html>`;
  const blob = new Blob(["\ufeff", html], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const suffix = orders.length === 1 ? orders[0].orderNo : `${orders.length}个订单_${todayDateString()}`;
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeExcelFilename(suffix)}_订单信息.xls`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// ─── Small UI pieces ──────────────────────────────────────────────────────────

function OrderStatusTags({
  order,
  shipments,
  className = "",
}: {
  order: Order;
  shipments: Shipment[];
  className?: string;
}) {
  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {getAllOrderStatusTags(order, shipments).map((tag) => (
        <span key={tag.label} className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium leading-5 tabular-nums ${tag.className}`}>
          {tag.label}
        </span>
      ))}
      <OrderAcquisitionBadge marked={order.isAcquisitionOrder} approvalStatus={order.newCustomerApproval?.status} />
      <OrderWholesaleBadge marked={order.isWholesaleOrder} />
      <OrderOwnerAssignmentBadge order={order} />
    </span>
  );
}

function LostItemOverlay({ compact = false }: { compact?: boolean }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-red-600/85 text-white">
      <AlertTriangle className={compact ? "size-3" : "size-5"} />
      <span className={compact ? "text-[8px] leading-none font-bold" : "text-[10px] leading-none font-bold"}>
        损耗
      </span>
    </div>
  );
}

export function ShipmentStatusBadge({
  shipment,
  onClick,
}: {
  shipment: Shipment;
  onClick?: () => void;
}) {
  const corrected = shipmentFulfillmentState(shipment);
  if (corrected) {
    const className = `inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold ${corrected.pending ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`;
    const content = <>{corrected.pending ? <AlertTriangle className="size-3" aria-hidden="true" /> : <CheckCircle className="size-3" aria-hidden="true" />}{corrected.label}</>;
    return onClick
      ? <button type="button" onClick={onClick} title="查看履约记录和发货操作" className={`${className} min-h-11 cursor-pointer hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}>{content}</button>
      : <span className={className}>{content}</span>;
  }
  if (shipment.status === "delivered") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-700">
        <CheckCircle className="size-3" /> {shipmentStatusText(shipment)}
      </span>
    );
  }

  if (shipment.status === "damaged") {
    const label = shipment.damageResolution === "reship" ? "已报损 · 补发" : "已报损 · 退款";
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-100 text-red-700">
        <XCircle className="size-3" /> {label}
      </span>
    );
  }

  if (shipment.status === "outbound") {
    if (!onClick) return <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-1 text-xs font-semibold text-sky-800"><PackageCheck className="size-3" aria-hidden="true" />{shipmentStatusText(shipment)}</span>;
    return (
      <button
        type="button"
        onClick={onClick}
        title={isPickupShipment(shipment) ? "上传打包前视频并确认自提" : "上传打包照片并确认发货"}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-700 hover:bg-sky-200 transition-colors cursor-pointer"
      >
        <PackageCheck className="size-3" /> {shipmentStatusText(shipment)}
      </button>
    );
  }

  if (shipment.status === "shipped") {
    if (!onClick) return <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-800"><Truck className="size-3" aria-hidden="true" />运输中</span>;
    return (
      <button
        type="button"
        onClick={onClick}
        title="点击处理运输状态"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-blue-100 text-blue-700 hover:bg-blue-200 transition-colors cursor-pointer"
      >
        <Truck className="size-3" /> 运输中
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-700">
      <Truck className="size-3" /> 待发货
    </span>
  );
}

// ─── CustomerCombobox ─────────────────────────────────────────────────────────

function CustomerCombobox({
  value, onChange, customers,
}: { value: string; onChange: (id: string) => void; customers: Customer[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setQ(""); }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const selected = customers.find((c) => c.id === value);
  const filtered = customers.filter(
    (c) => !q || c.name.includes(q) || c.phone.includes(q) || c.wechat.includes(q)
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`w-full flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm bg-background hover:bg-accent/40 transition-colors ${!value ? "text-muted-foreground" : ""}`}
        onClick={() => { setOpen((o) => !o); setTimeout(() => inputRef.current?.focus(), 50); }}
      >
        <span>
          {selected
            ? `${selected.name}${selected.phone ? ` · ${selected.phone}` : ""}`
            : "请选择客户"}
        </span>
        <ChevronDown className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-popover shadow-lg overflow-hidden">
          <div className="px-2 py-2 border-b">
            <Input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索客户名、手机号…"
              className="h-8 text-sm"
              onKeyDown={(e) => e.key === "Escape" && (setOpen(false), setQ(""))}
            />
          </div>
          <div className="max-h-52 overflow-y-auto">
            {filtered.length === 0 && (
              <div className="px-3 py-4 text-xs text-muted-foreground text-center">无匹配客户</div>
            )}
            {filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                className="w-full flex items-center gap-2 px-3 py-2.5 hover:bg-accent text-left"
                onClick={() => { onChange(c.id); setOpen(false); setQ(""); }}
              >
                <Check className={`size-3.5 shrink-0 ${value === c.id ? "opacity-100 text-sky-600" : "opacity-0"}`} />
                <div>
                  <div className="text-sm font-medium">{c.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {[c.customerType === "B" && "B端（批发）", c.phone, c.wechat && `微信: ${c.wechat}`, c.source].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CustomerSourceCombobox({
  value,
  onChange,
  onAdd,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  onAdd: (v: string) => void;
  options: string[];
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQ("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = useMemo(
    () => options.filter((option) => option.toLowerCase().includes(q.toLowerCase())),
    [options, q]
  );
  const canAdd = q.trim() && !options.some((option) => option === q.trim());

  const pick = (v: string, isNew = false) => {
    onChange(v);
    if (isNew) onAdd(v);
    setOpen(false);
    setQ("");
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        className={`w-full flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm bg-background hover:bg-accent/40 transition-colors ${
          !value ? "text-muted-foreground" : ""
        }`}
        onClick={() => {
          setOpen((current) => !current);
          setTimeout(() => inputRef.current?.focus(), 50);
        }}
      >
        <span>{value || "请选择来源"}</span>
        <ChevronDown className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-popover shadow-lg overflow-hidden">
          <div className="px-2 py-2 border-b">
            <Input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索或输入新来源..."
              className="h-8 text-sm"
              onKeyDown={(e) => {
                if (e.key === "Enter" && canAdd) pick(q.trim(), true);
                if (e.key === "Escape") {
                  setOpen(false);
                  setQ("");
                }
              }}
            />
          </div>
          <div className="max-h-48 overflow-y-auto">
            {filtered.length === 0 && !canAdd && (
              <div className="px-3 py-4 text-xs text-muted-foreground text-center">无匹配来源</div>
            )}
            {filtered.map((option) => (
              <button
                key={option}
                type="button"
                className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent text-left"
                onClick={() => pick(option)}
              >
                <Check className={`size-3.5 shrink-0 ${value === option ? "opacity-100 text-sky-600" : "opacity-0"}`} />
                {option}
              </button>
            ))}
            {canAdd && (
              <button
                type="button"
                className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-sky-50 text-sky-600 font-medium border-t"
                onClick={() => pick(q.trim(), true)}
              >
                <Plus className="size-3.5 shrink-0" />
                新增来源「{q.trim()}」
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CreateCustomerDialog({
  open,
  onOpenChange,
  sources,
  wholesaleSource,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sources: string[];
  wholesaleSource: boolean;
  onCreate: (customer: Customer) => boolean | Promise<boolean>;
}) {
  const today = todayDateString();
  const emptyCustomer = (): Customer => ({
    id: uid(),
    name: "",
    customerType: "C",
    addedDate: today,
    phone: "",
    wechat: "",
    douyin: "",
    source: "",
    address: "",
    notes: "",
  });
  const [form, setForm] = useState<Customer>(emptyCustomer);
  const [saving, setSaving] = useState(false);
  const membershipHint = wholesaleSource && form.customerType === "B"
    ? "B 端客户下批发单无需绑定小程序。"
    : "请先关联小程序会员，再继续建单。";

  useEffect(() => {
    if (open) setForm(emptyCustomer());
  }, [open, today]);

  const submit = async () => {
    if (saving) return;
    const name = form.name.trim();
    if (!name) return toast.error("请输入客户名称");
    if (form.addedDate && form.addedDate > today) return toast.error("客户添加时间不能晚于今天");
    const customer: Customer = {
      id: form.id,
      name,
      customerType: form.customerType ?? "",
      addedDate: form.addedDate,
      phone: form.phone.trim(),
      wechat: form.wechat.trim(),
      douyin: form.douyin.trim(),
      source: form.source.trim(),
      address: form.address.trim(),
      notes: form.notes.trim(),
    };
    if (!confirmWrite("新增", `将新增客户「${customer.name}」并选入当前订单。${membershipHint}`)) return;
    setSaving(true);
    try {
      if (await onCreate(customer)) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>新增客户</DialogTitle>
          <p className="text-sm text-muted-foreground">保存后，你将成为该客户的专属客服。即使未完成建单，归属也会保留。{membershipHint}</p>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="grid gap-2">
              <Label>客户名称<span className="text-red-500 ml-0.5">*</span></Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((current) => ({ ...current, name: e.target.value }))}
                placeholder="请输入客户名称"
              />
            </div>
            <div className="grid gap-2">
              <Label>类型</Label>
              <Select
                value={form.customerType || undefined}
                onValueChange={(value) => setForm((current) => ({ ...current, customerType: value as CustomerType }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="请选择类型" />
                </SelectTrigger>
                <SelectContent>
                  {CUSTOMER_TYPE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label>来源</Label>
              <CustomerSourceCombobox
                value={form.source}
                onChange={(value) => setForm((current) => ({ ...current, source: value }))}
                onAdd={(value) => setForm((current) => ({ ...current, source: value }))}
                options={sources}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label>手机号</Label>
              <Input
                value={form.phone}
                onChange={(e) => setForm((current) => ({ ...current, phone: e.target.value }))}
                placeholder="请输入手机号"
                type="tel"
              />
            </div>
            <div className="grid gap-2">
              <Label>添加时间</Label>
              <Input
                type="date"
                value={form.addedDate}
                max={today}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value && value > today) {
                    toast.error("客户添加时间不能晚于今天");
                    return;
                  }
                  setForm((current) => ({ ...current, addedDate: value }));
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label>微信号</Label>
              <Input
                value={form.wechat}
                onChange={(e) => setForm((current) => ({ ...current, wechat: e.target.value }))}
                placeholder="请输入微信号"
              />
            </div>
            <div className="grid gap-2">
              <Label>抖音号</Label>
              <Input
                value={form.douyin}
                onChange={(e) => setForm((current) => ({ ...current, douyin: e.target.value }))}
                placeholder="请输入抖音号"
              />
            </div>
          </div>

          <div className="grid gap-2">
            <Label>常用地址</Label>
            <Input
              value={form.address}
              onChange={(e) => setForm((current) => ({ ...current, address: e.target.value }))}
              placeholder="省市区 + 详细地址"
            />
          </div>

          <div className="grid gap-2">
            <Label>备注</Label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm((current) => ({ ...current, notes: e.target.value }))}
              placeholder="其他说明..."
              rows={3}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={saving} onClick={submit}>{saving ? "正在保存…" : "保存客户"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type OrderRefundDraft = {
  expectedVersion?: string;
  paymentMethodId?: string;
  id: string;
  amount: number;
  time: string;
  proof: string[];
  notes: string;
};

export function orderRefundPaymentContext(order: Order, settings: Store["systemSettings"], paymentMethodId = "") {
  const options = paymentMethodsForOrderSource(configuredPaymentMethods(settings), order.source);
  // Legacy submissions without a method id use the order's recorded channel on the server.
  const originalChannel = order.paymentChannel || "";
  const originalMethod = configuredPaymentMethod(settings, order.paymentMethodId || originalChannel);
  const originalAccount = String(order.paymentAccount || originalMethod?.account || "").trim();
  const selectMethod = order.orderFormSchemaVersion === 4 || !originalChannel || !originalAccount;
  const selectedMethod = options.find(method => method.id === paymentMethodId);
  const channel = (selectMethod ? selectedMethod?.channel || "" : originalChannel) as PaymentChannel | "";
  return {
    options, selectMethod, selectedMethod, channel,
    account: selectMethod ? selectedMethod?.account || "" : originalAccount,
    methodName: selectMethod ? selectedMethod?.name || "" : order.paymentMethodName || originalMethod?.name || (channel ? paymentChannelLabel(channel) : ""),
  };
}

export function buildOrderRefundSubmission(draft: OrderRefundDraft, selectMethod: boolean, expectedVersion?: string): OrderRefundDraft {
  const { paymentMethodId, ...fields } = draft;
  return {
    ...fields,
    ...(selectMethod ? { paymentMethodId } : {}),
    ...(expectedVersion ? { expectedVersion } : {}),
    notes: draft.notes.trim(),
  };
}

function OrderRefundDialog({
  order,
  open,
  saving,
  onOpenChange,
  onConfirm,
}: {
  order: Order | null;
  open: boolean;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (draft: OrderRefundDraft) => Promise<boolean>;
}) {
  const { state } = useStore();
  const [proofUploading, setProofUploading] = useState(false);
  const [error, setError] = useState("");
  const [refundSnapshot, setRefundSnapshot] = useState<{ context: string; version: string; registeredCash?: RegisteredOrderCashSummary } | null>(null);
  const [refundSnapshotError, setRefundSnapshotError] = useState("");
  const needsRefundSnapshot = !!order && getShippingSettlementSummary(order, state.shipments).enabled;
  const refundSnapshotContext = JSON.stringify([order?.id, state.user?.username, state.user?.role, state.user?.visibleSiteIds]);
  const currentRefundSnapshot = refundSnapshot?.context === refundSnapshotContext ? refundSnapshot : null;
  useEffect(() => {
    setRefundSnapshot(null); setRefundSnapshotError("");
    if (!open || !order || !needsRefundSnapshot) return;
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    const requestedOrderId = order.id;
    void fetch(`/api/orders/shipping-settlement?orderId=${encodeURIComponent(requestedOrderId)}`, { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (controller.signal.aborted || !isNewCustomerSessionCurrent(session)) return;
        if (!response.ok || !result.ok || result.orderId !== requestedOrderId || !result.shippingSettlement?.version)
          throw new Error(result.error || "退款余额加载失败，请关闭后重新打开。");
        setRefundSnapshot({ context: refundSnapshotContext, version: result.shippingSettlement.version,
          ...(Number.isFinite(result.registeredCash?.availableRefund) ? { registeredCash: result.registeredCash } : {}) });
      }).catch(cause => { if (!controller.signal.aborted && isNewCustomerSessionCurrent(session)) setRefundSnapshotError(cause instanceof Error ? cause.message : "退款余额加载失败，请关闭后重新打开。"); });
    return () => controller.abort();
  }, [open, refundSnapshotContext, needsRefundSnapshot]);
  const [draft, setDraft] = useState<OrderRefundDraft>({
    paymentMethodId: "",
    id: uid(),
    amount: 0,
    time: nowDatetimeLocal(),
    proof: [],
    notes: "",
  });

  useEffect(() => {
    if (!open || !order) return;
    setDraft({
      paymentMethodId: "",
      id: uid(),
      amount: 0,
      time: nowDatetimeLocal(),
      proof: [],
      notes: "",
    });
    setError("");
    setProofUploading(false);
  }, [open, order?.id]);

  if (!order) return null;
  const { options: refundOptions, selectMethod: selectRefundMethod, selectedMethod: selectedRefundMethod,
    channel: refundChannel, account: refundAccount, methodName: refundMethodName } = orderRefundPaymentContext(order, state.systemSettings, draft.paymentMethodId);
  const platformRefund = isPlatformPaymentChannel(refundChannel);
  const snapshotLoading = needsRefundSnapshot && !currentRefundSnapshot && !refundSnapshotError;
  const busy = saving || proofUploading;
  const registeredCash = currentRefundSnapshot?.registeredCash ?? getRegisteredOrderCashSummary(order);
  const refundableAmount = registeredCash.availableRefund;

  const submit = async () => {
    if (busy || (needsRefundSnapshot && !currentRefundSnapshot)) return;
    setError("");
    if (!Number.isFinite(draft.amount) || draft.amount <= 0) return setError("请输入有效退款金额");
    if (registeredCash.invalidRecordCount) return setError("收退款记录金额存在异常，请先核对记录后再登记退款。");
    if (draft.amount > refundableAmount + 0.005) return setError(`本单最多可登记退款 ¥${refundableAmount.toFixed(2)}，请核对已登记收款和退款。`);
    if (!draft.time) return setError("请选择退款时间");
    if (selectRefundMethod && !selectedRefundMethod) return setError("请选择本笔退款的出账方式和账户");
    if (!refundChannel || !refundAccount) return setError("该订单的付款方式尚未配置收款账户，请联系管理员处理");
    const confirmed = confirmWrite(
      "确认已完成实际退款并登记这笔出账？",
      platformRefund
        ? `登记订单「${order.orderNo}」的平台退款 ¥${draft.amount.toFixed(2)}，后续由财务结合平台账单核销。`
        : `登记订单「${order.orderNo}」的账户退款 ¥${draft.amount.toFixed(2)}，后续由财务核对独立出账。`
    );
    if (!confirmed) return;
    try {
      if (await onConfirm(buildOrderRefundSubmission(draft, selectRefundMethod, currentRefundSnapshot?.version))) onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "退款登记失败，请重试");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!busy) onOpenChange(nextOpen); }}>
      <DialogContent data-order-operation="" aria-describedby="order-refund-inventory-hint" aria-busy={busy} className="max-h-[92dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>登记退款 · {order.orderNo}</DialogTitle>
        </DialogHeader>
        <p id="order-refund-inventory-hint" className="text-sm leading-6 text-muted-foreground">仅登记实际退钱，不自动退鱼、不取消已售标记，不改变订单或发货状态。登记后由财务核验出账。</p>
        <OrderRefundBalanceNotice cash={registeredCash} />
        <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="order-refund-amount">退款金额（元）<span className="ml-0.5 text-red-500">*</span></Label>
            <Input
              id="order-refund-amount"
              type="number" amount
              min={0}
              max={refundableAmount}
              step={0.01}
              value={draft.amount || ""}
              onChange={(event) => setDraft((current) => ({ ...current, amount: Number(event.target.value) }))}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>退款时间<span className="ml-0.5 text-red-500">*</span></Label>
            <PreciseDateTimeInput
              value={draft.time}
              onChange={(time) => setDraft((current) => ({ ...current, time }))}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>退款渠道<span className="ml-0.5 text-red-500">*</span></Label>
            {selectRefundMethod ? <Select value={draft.paymentMethodId || ""} onValueChange={paymentMethodId => setDraft(current => ({ ...current, paymentMethodId }))}>
              <SelectTrigger aria-label="本笔退款方式"><SelectValue placeholder="选择本笔退款方式" /></SelectTrigger>
              <SelectContent>{refundOptions.map(method => <SelectItem key={method.id} value={method.id}>{paymentMethodDisplayLabel(method)} · {method.account}</SelectItem>)}</SelectContent>
            </Select> : <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm">{refundMethodName || "未配置"}</div>}
            {selectRefundMethod && order.orderFormSchemaVersion !== 4 && <p className="text-xs leading-5 text-muted-foreground">历史订单收款方式不完整，请选择本次退款账户；不会改写原收款记录。</p>}
          </div>
          <div className="grid gap-1.5">
            <Label>{platformRefund ? "平台账户" : "退款账户"}<span className="ml-0.5 text-red-500">*</span></Label>
            <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm">
              {refundAccount || "未配置"}
            </div>
          </div>
          <div className={`sm:col-span-2 rounded-md border px-3 py-2 text-sm ${platformRefund ? "border-rose-200 bg-rose-50 text-rose-800" : "border-sky-200 bg-sky-50 text-sky-800"}`}>
            {platformRefund
              ? "平台退款：冲减平台待结算资金，不登记为对公账户出账。"
              : "账户退款：保留原收款入账和本次退款出账两条独立核销记录。"}
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="order-refund-notes">备注</Label>
            <Textarea
              id="order-refund-notes"
              rows={3}
              value={draft.notes}
              onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
              placeholder="退款原因或客户说明"
            />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>退款凭证</Label>
            <ProofUploader key={`${order.id}:${draft.id}`} images={draft.proof} disabled={saving} onUploadingChange={setProofUploading} onChange={(proof) => setDraft((current) => ({ ...current, proof }))} />
          </div>
        </fieldset>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {refundSnapshotError && <p role="alert" className="text-sm text-destructive">{refundSnapshotError}</p>}
        {snapshotLoading && <p role="status" className="text-sm text-muted-foreground">正在核对最新收退款余额…</p>}
        {proofUploading && <p role="status" className="text-sm text-muted-foreground">凭证上传中，请等待上传完成后登记退款。</p>}
        <DialogFooter>
          <Button type="button" className="min-h-11" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>取消</Button>
          <Button type="button" className="min-h-11" onClick={() => void submit()} disabled={busy || (needsRefundSnapshot && !currentRefundSnapshot)}>{saving ? "保存中..." : "登记退款"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrderRefundBalanceNotice({ cash }: { cash: RegisteredOrderCashSummary }) {
  return <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
    <p>可登记退款余额 <strong>¥{cash.availableRefund.toFixed(2)}</strong></p>
    <p className="mt-1 text-xs text-muted-foreground">已登记有效收款减去全部已登记退款，包含待核验款项；财务事后核验，不影响退款登记。</p>
    {cash.invalidRecordCount > 0 && <p role="alert" className="mt-1 text-xs text-destructive">收退款记录金额存在异常，请先核对记录。</p>}
  </div>;
}

export function canRegisterOrderRefund(order: Pick<Order, "status"> | null, _hasActuallyShipped: boolean, canUpdate: boolean) {
  return Boolean(order && canUpdate && order.status !== "cancelled");
}

export function OrderRefundAction({ order, hasActuallyShipped, canUpdate, saving = false, onOpen }: {
  order: Pick<Order, "status"> | null; hasActuallyShipped: boolean; canUpdate: boolean; saving?: boolean; onOpen: () => void;
}) {
  if (!canRegisterOrderRefund(order, hasActuallyShipped, canUpdate)) return null;
  return <Button type="button" size="sm" variant="outline" className="min-h-11 border-rose-300 text-rose-700 hover:bg-rose-50" onClick={onOpen} disabled={saving}>
    <RotateCcw className="mr-1 size-3.5" aria-hidden="true" />登记退款
  </Button>;
}

// ─── Return Unshipped Item ────────────────────────────────────────────────────

function ReturnItemDialog({
  open,
  onOpenChange,
  order,
  item,
  product,
  stock,
  saving = false,
  hasActuallyShipped = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: Order | null;
  item: OrderItem | null;
  product?: Product;
  stock?: StockItem;
  saving?: boolean;
  hasActuallyShipped?: boolean;
  onConfirm: () => boolean | Promise<boolean>;
}) {
  if (!order || !item) return null;

  const submit = async () => {
    const ok = await onConfirm();
    if (ok !== false) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{stock?.lost ? "移除损耗商品" : "移除未发货商品"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 py-1">
          <div className="rounded-lg border bg-muted/30 p-3 text-sm">
            <div className="font-medium">{product?.name ?? item.productId}</div>
            <div className="text-xs text-muted-foreground mt-1">
              订单售价 ¥{item.price.toFixed(2)}
              {stock?.code ? ` · 鱼只编号 ${stock.code}` : ""}
            </div>
            {stock?.lost && (
              <div className="mt-2 rounded border border-red-100 bg-red-50 px-2 py-1.5 text-xs text-red-700">
                该商品已损耗，不能发货；确认后会从订单商品中移除。
              </div>
            )}
          </div>
          <div className="rounded-lg border border-sky-100 bg-sky-50 px-3 py-2 text-xs text-sky-800">
            {order.voucher ? (order.items.length === 1
              ? "移除最后一件商品后，抵扣券会退回客户券包，订单应收将重新计算。如需退款，请在收银台登记。"
              : "部分退货不退券。抵扣仅适用于剩余商品，订单应收将重新计算。如需退款，请在收银台登记。")
              : hasActuallyShipped
              ? `确认后会从订单中移除此未发货商品，订单应收自动减少 ¥${item.price.toFixed(2)}。如需退回资金，请在本订单的“收银台”登记实际退款。`
              : `确认后会从订单中移除此商品，订单应收自动减少 ¥${item.price.toFixed(2)}。如需退回资金，请在本订单的“收银台”登记实际退款。`}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>取消</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "保存中..." : "确认移除"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Shipment Status Actions ─────────────────────────────────────────────────

export function ShipmentActualShippingFeeFields({
  mode, pending, value, error, saving, disabled, saved, onChange, onSave, allowZero = false,
}: {
  mode: ShippingFeeMode;
  allowZero?: boolean;
  pending: boolean;
  value: number;
  error: string;
  saving: boolean;
  disabled: boolean;
  saved: boolean;
  onChange: (value: number) => void;
  onSave: () => void;
}) {
  const [zeroConfirmed, setZeroConfirmed] = useState(false);
  useEffect(() => setZeroConfirmed(false), [value, pending]);
  return (
    <div className={`grid gap-2 rounded-lg border p-3 ${pending ? "border-amber-200 bg-amber-50/70" : "bg-muted/20"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor="shipment-actual-shipping-fee">{shippingFeeModeLabel(mode)}实际运费（¥）</Label>
        {pending && <Badge variant="outline" className="border-amber-300 bg-white text-amber-700">待补运费</Badge>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="shipment-actual-shipping-fee"
          className="min-h-11 min-w-0"
          type="number" amount inputMode="decimal" min={allowZero ? 0 : 0.01} max={MAX_ACTUAL_SHIPPING_FEE} step={0.01}
          value={value === 0 && !pending && allowZero ? "0" : value || ""}
          placeholder="费用确定后填写"
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={`shipment-actual-shipping-fee-hint${error ? " shipment-actual-shipping-fee-error" : ""}`}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={onSave} disabled={disabled || (allowZero && value === 0 && !zeroConfirmed)}>
          {saving && <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          {saving ? "保存运费中…" : pending ? "保存实际运费" : "更新实际运费"}
        </Button>
      </div>
      {allowZero && value === 0 && <label className="flex items-center gap-2 text-xs"><Checkbox checked={zeroConfirmed} onCheckedChange={(checked) => setZeroConfirmed(checked === true)} disabled={disabled} />已确认实际运费为 0 元（免运费），不是尚未出账</label>}
      {error && <p id="shipment-actual-shipping-fee-error" role="alert" className="text-xs text-red-600">{error}</p>}
      {saved && <p role="status" className="text-xs text-emerald-700">实际运费已保存</p>}
      <p id="shipment-actual-shipping-fee-hint" className="text-xs leading-relaxed text-muted-foreground">
        费用确定后单独保存，与打包凭证、发货和签收互不影响；完成订单前必须补齐。
        {mode === "free" ? "包邮运费计入包邮折扣，不增加客户应收。" : "寄付运费会按实际金额调整订单应收。"}
      </p>
    </div>
  );
}

export function ShipmentActionDialog({
  shipment, order, open, saving = false, onOpenChange, onDelivered, onDamage, onCancelShipment, onConfirmShipment,
  onSaveActualShippingFee, onSavePackingProof, mode = "fulfillment",
}: {
  mode?: "fulfillment" | "fee";
  shipment: Shipment | null;
  order: Order | null;
  open: boolean;
  saving?: boolean;
  onOpenChange: (o: boolean) => void;
  onDelivered: (shipment: Shipment) => void;
  onDamage?: (shipment: Shipment) => void;
  onCancelShipment?: (shipment: Shipment) => void;
  onConfirmShipment: (shipment: Shipment, packingProof: string[], packingVideos: string[]) => void | Promise<void>;
  onSavePackingProof: (shipment: Shipment, photos: string[], videos: string[], expectedPhotos: string[], expectedVideos: string[]) => Promise<Shipment>;
  onSaveActualShippingFee: (shipment: Shipment, actualShippingFee: number) => boolean | Promise<boolean>;
}) {
  const { state, activeSiteId } = useStore();
  const packingContext = JSON.stringify([shipment?.id, order?.id, activeSiteId, captureNewCustomerSession()?.key, state.user?.username, open]);
  const packingContextRef = useRef(packingContext); packingContextRef.current = packingContext;
  const [packingMedia, setPackingMedia] = useState(() => ({
    photos: [...(shipment?.packingProof ?? [])],
    videos: [...(shipment?.packingVideos ?? [])],
  }));
  const [savedPackingMedia, setSavedPackingMedia] = useState(packingMedia);
  const [savingPackingProof, setSavingPackingProof] = useState(false);
  const [packingError, setPackingError] = useState("");
  const [packingSaved, setPackingSaved] = useState(false);
  const packingSaveLock = useRef(false);
  useEffect(() => { setPackingError(""); setPackingSaved(false); }, [packingMedia]);
  const packingProof = packingMedia.photos;
  const packingVideos = packingMedia.videos;
  const setPackingProof = (photos: string[]) => { setPackingSaved(false); setPackingMedia(draft => ({ ...draft, photos })); };
  const packingVideoRef = useRef<HTMLInputElement>(null);
  const captureVideoRef = useRef<HTMLInputElement>(null);
  const { uploadVideos, isUploading: videoUploading, uploadStatus: videoUploadStatus } = useRecordMediaUpload(
    setPackingMedia, open && !!shipment && shipment.status === "outbound" && !saving && !savingPackingProof, packingContext,
  );
  const [proofUploading, setProofUploading] = useState(false);
  const [actualShippingFee, setActualShippingFee] = useState(0);
  const [savingShippingFee, setSavingShippingFee] = useState(false);
  const [actualShippingFeeError, setActualShippingFeeError] = useState("");
  const [actualShippingFeeSaved, setActualShippingFeeSaved] = useState(false);
  const shippingFeeSaveLock = useRef(false);

  useEffect(() => {
    if (open && shipment) {
      setPackingMedia({ photos: [...(shipment.packingProof ?? [])], videos: [...(shipment.packingVideos ?? [])] });
      setSavedPackingMedia({ photos: [...(shipment.packingProof ?? [])], videos: [...(shipment.packingVideos ?? [])] });
      setPackingError(""); setPackingSaved(false); setSavingPackingProof(false); packingSaveLock.current = false;
      setActualShippingFee(Number(shipment.actualShippingFee ?? 0));
      setSavingShippingFee(false);
      setActualShippingFeeError("");
      setActualShippingFeeSaved(false);
    }
  }, [packingContext, mode]);

  if (!shipment) return null;
  const method = shipment.shipMethod === "pickup" ? "上门自提" : (shipment.carrier || "快递");
  const shippingFeeMode = orderShippingFeeMode(order);
  const shippingFeePending = !!order && shipmentHasPendingActualShippingFee(order, shipment);
  const actionLocked = saving || savingShippingFee || proofUploading || videoUploading || savingPackingProof;
  const editableOrder = !!order && !["completed", "cancelled"].includes(order.status);

  const saveActualShippingFee = async () => {
    if (shippingFeeSaveLock.current || saving || !editableOrder) return false;
    setActualShippingFeeSaved(false);
    const normalizedFee = normalizedRecordedShippingFee(actualShippingFee, !!(order?.shippingSettlementTiming || order?.shippingSettlementVersion === 1));
    if (normalizedFee === null) {
      const message = `实际运费必须在 ${(order?.shippingSettlementTiming || order?.shippingSettlementVersion === 1) ? "0" : "0.01"} 至 100000 元之间，且最多保留两位小数`;
      setActualShippingFeeError(message);
      toast.error(message);
      return false;
    }
    setActualShippingFee(normalizedFee);
    setActualShippingFeeError("");
    shippingFeeSaveLock.current = true;
    setSavingShippingFee(true);
    try {
      const ok = await onSaveActualShippingFee(shipment, normalizedFee);
      if (ok) {
        setActualShippingFeeError("");
        setActualShippingFeeSaved(true);
      }
      return ok;
    } catch (error) {
      const message = error instanceof OrderApiError && error.status === 401
        ? "登录状态已失效，请重新登录后再保存"
        : error instanceof OrderApiError && error.status === 409
        ? "运费或发货记录已被其他人修改，请关闭窗口并刷新后核对再保存"
        : error instanceof Error && error.message
        ? error.message
        : "运费保存失败，请重试";
      setActualShippingFeeError(message);
      toast.error(message);
      return false;
    } finally {
      shippingFeeSaveLock.current = false;
      setSavingShippingFee(false);
    }
  };

  const actualShippingFeeFields = canEditShipmentActualShippingFee(shipment, shippingFeeMode, order?.status) ? (
    <ShipmentActualShippingFeeFields
      mode={shippingFeeMode} pending={shippingFeePending} value={actualShippingFee} allowZero={!!(order?.shippingSettlementTiming || order?.shippingSettlementVersion === 1)}
      error={actualShippingFeeError} saving={savingShippingFee} disabled={actionLocked}
      saved={actualShippingFeeSaved}
      onChange={(value) => { setActualShippingFee(value); setActualShippingFeeError(""); setActualShippingFeeSaved(false); }}
      onSave={saveActualShippingFee}
    />
  ) : null;

  if (mode === "fee") return <Dialog open={open} onOpenChange={(nextOpen) => { if (!actionLocked) onOpenChange(nextOpen); }}>
    <DialogContent data-order-operation="" aria-describedby={undefined} aria-busy={actionLocked}
      onEscapeKeyDown={(event) => { if (actionLocked) event.preventDefault(); }}
      onPointerDownOutside={(event) => { if (actionLocked) event.preventDefault(); }}
      className={`max-w-lg max-h-[90dvh] overflow-y-auto ${actionLocked ? "[&_[data-slot=dialog-close]]:pointer-events-none [&_[data-slot=dialog-close]]:opacity-30" : ""}`}>
      <DialogHeader><DialogTitle>{shippingFeePending ? "补录实际运费" : "修改实际运费"}</DialogTitle></DialogHeader>
      <p className="text-sm text-muted-foreground">{order?.orderNo} · {method}{shipment.trackingNo ? ` · ${shipment.trackingNo}` : ""}</p>
      {actualShippingFeeFields || <p className="text-sm text-muted-foreground">当前订单不允许修改实际运费。</p>}
      <p className="text-sm leading-6 text-muted-foreground">这里只登记承运方收取的实际费用。客户补款或退款，请到本订单的「收银台」办理。</p>
    </DialogContent>
  </Dialog>;

  if (shipment.status === "outbound") {
    const isPickup = shipment.shipMethod === "pickup";
    const missingMedia = isPickup ? packingVideos.length < 1 : packingProof.length < 2;
    const savePackingProof = async (confirmAfterSave = false) => {
      if (actionLocked || packingSaveLock.current || !editableOrder) return;
      if (confirmAfterSave && shipmentFulfillmentState(shipment)?.shippingTimePending) return toast.error("实际发货时间尚未核实，请管理员先在“更正履约记录”中核对。");
      if (confirmAfterSave && missingMedia) {
        setPackingError(shipment.shipMethod === "pickup" ? "请至少上传 1 段打包前鱼只视频" : "请至少上传 2 张打包凭证：捞鱼照片和封箱前照片");
        return;
      }
      const requestContext = packingContext;
      packingSaveLock.current = true; setSavingPackingProof(true); setPackingError(""); setPackingSaved(false);
      try {
        const updated = await onSavePackingProof(shipment, packingProof, packingVideos, savedPackingMedia.photos, savedPackingMedia.videos);
        if (packingContextRef.current !== requestContext) return;
        const nextSaved = { photos: [...(updated.packingProof ?? [])], videos: [...(updated.packingVideos ?? [])] };
        setSavedPackingMedia(nextSaved); setPackingSaved(true);
        if (confirmAfterSave) await onConfirmShipment(updated, nextSaved.photos, nextSaved.videos);
      } catch (cause) {
        if (packingContextRef.current === requestContext) setPackingError(cause instanceof Error ? cause.message : "凭证保存失败，请重试");
      } finally {
        if (packingContextRef.current === requestContext) { packingSaveLock.current = false; setSavingPackingProof(false); }
      }
    };

    return (
      <Dialog open={open} onOpenChange={(nextOpen) => { if (!actionLocked) onOpenChange(nextOpen); }}>
        <DialogContent data-order-operation=""
          aria-describedby={undefined}
          aria-busy={actionLocked}
          onEscapeKeyDown={(event) => { if (actionLocked) event.preventDefault(); }}
          onPointerDownOutside={(event) => { if (actionLocked) event.preventDefault(); }}
          className={`max-w-2xl max-h-[90dvh] overflow-y-auto ${actionLocked ? "[&_[data-slot=dialog-close]]:pointer-events-none [&_[data-slot=dialog-close]]:opacity-30" : ""}`}
        >
          <DialogHeader>
            <DialogTitle>{shipment.shipMethod === "pickup" ? "上传视频并确认自提" : "上传打包照片并确认发货"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm flex flex-col gap-1">
              <div><span className="text-muted-foreground">订单：</span>{order?.orderNo ?? "—"}</div>
              <div><span className="text-muted-foreground">方式：</span>{method}</div>
              <div><span className="text-muted-foreground">出库操作时间：</span>{formatShipmentCreatedAt(shipment.createdAt)}</div>
              <div><span className="text-muted-foreground">出库日期：</span>{shipment.outboundDate || shipment.shipDate}</div>
              <div><span className="text-muted-foreground">商品数：</span>{(shipment.itemStockIds ?? []).length} 条</div>
            </div>
            {shipment.fulfillmentCorrection && <><ShipmentFulfillmentRecord shipment={shipment} /><p className="text-xs leading-5 text-muted-foreground">如需更正核对内容，请由管理员使用“更正发货与签收时间”；已核实发货时间后可继续确认发货。</p></>}

            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{isPickup ? "打包前鱼只视频" : "打包照片"}<span className="text-red-500 ml-0.5">*</span></Label>
                <span role="status" className={missingMedia ? "text-xs text-amber-800" : "text-xs text-primary"}>
                  {isPickup ? (packingVideos.length ? "已上传 " + packingVideos.length + " 段" : "还需 1 段")
                    : (missingMedia ? "还需 " + (2 - packingProof.length) + " 张" : "已上传 " + packingProof.length + " 张")}
                </span>
              </div>
              {shipment.shipMethod === "pickup" ? <>
                <input ref={captureVideoRef} type="file" accept="video/*" capture="environment" className="hidden" disabled={actionLocked}
                  onChange={event => { void uploadVideos(event.target.files); event.target.value = ""; }} />
                <input ref={packingVideoRef} type="file" accept={ORIGINAL_VIDEO_ACCEPT} multiple className="hidden" disabled={actionLocked} onChange={event => { void uploadVideos(event.target.files); event.target.value = ""; }} />
                <div className="flex flex-wrap gap-2">{packingVideos.map((src, index) => <div key={`${src}:${index}`} className="flex items-center gap-1 rounded-md border p-1">
                  <MediaPreviewTrigger src={src} mediaType="video" title={`打包前鱼只视频 ${index + 1}`} className="flex min-h-11 items-center gap-2 px-3 text-sm"><Video className="size-4" />视频 {index + 1}</MediaPreviewTrigger>
                  <Button type="button" variant="ghost" className="min-h-11" disabled={actionLocked} aria-label={`删除打包视频 ${index + 1}`} onClick={() => setPackingMedia(draft => ({ ...draft, videos: draft.videos.filter((_, i) => i !== index) }))}>删除</Button>
                </div>)}</div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" className="mo-capture" disabled={actionLocked} onClick={() => captureVideoRef.current?.click()}>
                    <Camera className="size-4" />录视频
                  </Button>
                  <Button type="button" variant="outline" className="min-h-11 w-fit" disabled={actionLocked} onClick={() => packingVideoRef.current?.click()}><Video className="size-4" />{videoUploading ? videoUploadStatus || "视频上传中…" : "上传打包前视频"}</Button>
                </div>
              </> : <ProofUploader key={shipment.id} images={packingProof} disabled={actionLocked} onUploadingChange={setProofUploading} onChange={setPackingProof} />}
              <p className="text-xs text-muted-foreground">{shipment.shipMethod === "pickup" ? "至少上传 1 段打包前鱼只视频，确认实物后点击「确认自提」。" : "至少上传 2 张：鱼捞出后的照片、封箱前照片。点击「确认发货」后进入运输中。"}</p>
            </div>

            {packingError && <p role="alert" className="text-sm text-destructive">{packingError}</p>}
            {packingSaved && JSON.stringify(packingMedia) === JSON.stringify(savedPackingMedia) && <p role="status" className="text-sm text-emerald-700">凭证已保存，可稍后继续确认{shipment.shipMethod === "pickup" ? "自提" : "发货"}。</p>}
            <div className="rounded-lg border border-sky-100 bg-sky-50 px-3 py-2 text-xs text-sky-800">
              已出库的鱼不再显示在原缸位。出库有误时，{onCancelShipment
                ? isPickup ? "可在客户取走前取消出库。" : "可在实际发货前取消出库。"
                : "请联系订单负责人或管理员取消出库。"}
              {shipment.transferDispatch && " 在途直接出库的鱼取消后恢复移缸在途，不会自动回到原缸。"}
            </div>
          </div>
          <DialogFooter className="mo-packing-actions gap-2">
            {onCancelShipment && <Button
              variant="outline"
              className="text-amber-700 border-amber-200 hover:bg-amber-50"
              onClick={() => onCancelShipment(shipment)}
              disabled={actionLocked || !editableOrder}
            >
              <RotateCcw className="size-4 mr-1" />
              取消出库
            </Button>}
            <Button type="button" variant="outline" className="min-h-11" disabled={actionLocked || !editableOrder} onClick={() => void savePackingProof(false)}>保存凭证</Button>
            <Button className="min-h-11" onClick={() => void savePackingProof(true)} disabled={actionLocked || missingMedia || !editableOrder || Boolean(shipmentFulfillmentState(shipment)?.shippingTimePending)}>
              <Truck className="size-4 mr-1" />
              {saving ? "保存中..." : shipment.shipMethod === "pickup" ? "确认自提" : "确认发货"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!actionLocked) onOpenChange(nextOpen); }}>
      <DialogContent data-order-operation=""
        aria-describedby={undefined}
        aria-busy={actionLocked}
        onEscapeKeyDown={(event) => { if (actionLocked) event.preventDefault(); }}
        onPointerDownOutside={(event) => { if (actionLocked) event.preventDefault(); }}
        className={`max-w-lg max-h-[90dvh] overflow-y-auto ${actionLocked ? "[&_[data-slot=dialog-close]]:pointer-events-none [&_[data-slot=dialog-close]]:opacity-30" : ""}`}
      >
        <DialogHeader>
          <DialogTitle>登记收货结果</DialogTitle>
        </DialogHeader>
        <div className="rounded-lg border bg-muted/30 p-3 text-sm flex flex-col gap-1">
          <div><span className="text-muted-foreground">订单：</span>{order?.orderNo ?? "—"}</div>
          <div><span className="text-muted-foreground">方式：</span>{method}</div>
          {shipment.trackingNo && (
            <div><span className="text-muted-foreground">运单号：</span>{shipment.trackingNo}</div>
          )}
          <div><span className="text-muted-foreground">出库操作时间：</span>{formatShipmentCreatedAt(shipment.createdAt)}</div>
          <div><span className="text-muted-foreground">原登记发货时间：</span>{formatShipmentCreatedAt(shipment.shippedAt)}</div>
          <div><span className="text-muted-foreground">原登记发货日期：</span>{shipment.shipDate}</div>
        </div>
        {shipment.fulfillmentCorrection && <><ShipmentFulfillmentRecord shipment={shipment} /><p className="text-xs leading-5 text-muted-foreground">如需更正核对内容，请由管理员使用订单详情中的“更正发货与签收时间”；实际履约信息全部核实后可继续确认收货。</p></>}
        {shipment.status === "shipped" && editableOrder && <div className="grid gap-3">
          <p className="text-sm leading-6 text-muted-foreground">客户收货后，按实际情况选择；仍在运输途中时无需操作。</p>
          <Button type="button" className="h-auto min-h-14 justify-start gap-3 whitespace-normal px-4 py-3 text-left"
            onClick={() => onDelivered(shipment)} disabled={actionLocked || Boolean(shipmentFulfillmentState(shipment)?.pending)}>
            <CheckCircle className="size-5 shrink-0" aria-hidden="true" /><span><span className="block font-medium">客户已正常收货</span><span className="mt-1 block text-xs font-normal opacity-90">{saving ? "正在确认签收…" : "确认后，将这批鱼标记为已签收"}</span></span>
          </Button>
          {onDamage && <Button type="button" variant="outline" className="h-auto min-h-14 justify-start gap-3 whitespace-normal px-4 py-3 text-left"
            onClick={() => onDamage(shipment)} disabled={actionLocked}>
            <AlertTriangle className="size-5 shrink-0 text-destructive" aria-hidden="true" /><span><span className="block font-medium">收到的鱼有损耗</span><span className="mt-1 block text-xs font-normal text-muted-foreground">选择受损鱼只，减免货款或安排补发；实际退款在收银台登记</span></span>
          </Button>}
          {!onDamage && <p className="text-xs leading-5 text-muted-foreground">如需取消出库或处理损耗，请联系订单负责人或管理员。</p>}
        </div>}

      </DialogContent>
    </Dialog>
  );
}

function ReportDamageDialog({
  shipment, order, open, onOpenChange, onSubmit,
}: {
  shipment: Shipment | null;
  order: Order | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSubmit: (shipment: Shipment, result: DamageResult) => boolean | Promise<boolean>;
}) {
  const { state } = useStore();
  const [resolution, setResolution] = useState<"refund" | "reship" | null>(null);
  const [damagedItemIds, setDamagedItemIds] = useState<string[]>([]);
  const [refundAmountByStockId, setRefundAmountByStockId] = useState<Record<string, number>>({});
  const [refundNotes, setRefundNotes] = useState("物流报损，待退款");
  const [reshipNotes, setReshipNotes] = useState("物流报损，安排补发");
  const [proof, setProof] = useState<string[]>([]);
  const [proofUploading, setProofUploading] = useState(false);
  const [replacementByOriginal, setReplacementByOriginal] = useState<Record<string, { id: string; location: StockLocationSnapshot }>>({});
  const [replacementGroupByOriginal, setReplacementGroupByOriginal] = useState<Record<string, string>>({});
  const [replacementSubTankByOriginal, setReplacementSubTankByOriginal] = useState<Record<string, string>>({});
  const saveLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);

  useEffect(() => {
    if (open) {
      setNeedsRefresh(false);
      setSubmitError("");
      const shippedIds = new Set(shipment?.itemStockIds ?? []);
      const shipmentItems = (order?.items ?? []).filter((item) => shippedIds.has(item.stockItemId));
      setResolution(null);
      setDamagedItemIds([]);
      setRefundAmountByStockId(Object.fromEntries(
        shipmentItems.map((item) => [item.stockItemId, Number(item.price.toFixed(2))])
      ));
      setRefundNotes("物流报损，待退款");
      setReshipNotes("物流报损，安排补发");
      setProof([]);
      setReplacementByOriginal({});
      setReplacementGroupByOriginal({});
      setReplacementSubTankByOriginal({});
    }
  }, [open, shipment?.id, order?.id]);

  const replacementPhotos = useMemo(() => latestOrderStockPhotos(open ? state.bioRecords : []), [open, state.bioRecords]);
  const selectedReplacementIds = useMemo(() => new Set(Object.values(replacementByOriginal).map(row => row.id)), [replacementByOriginal]);
  const replacementTanks = useMemo(() => indexOrderTanks(state), [state.tankGroups, state.sites]);
  const productIndex = useMemo(() => new Map((open ? state.products : []).map(item => [item.id, item])), [open, state.products]);
  const stockIndex = useMemo(() => new Map((open ? state.stock : []).map(item => [item.id, item])), [open, state.stock]);
  const shippedOutStockIds = useMemo(() => open ? getInventoryOutStockIds(state) : new Set<string>(),
    [open, state.shipments, state.orders, state.inventoryProjection]);
  const candidates = useMemo(() => replacementInventory(open && resolution === "reship" ? state.stock : [],
    replacementTanks, shippedOutStockIds, selectedReplacementIds),
    [open, resolution, state.stock, replacementTanks, shippedOutStockIds, selectedReplacementIds]);
  if (!shipment || !order) return null;

  const shipmentIds = new Set(shipment.itemStockIds ?? []);
  const damagedItems = order.items.filter((item) => !item.inventoryRemovedAt && shipmentIds.has(item.stockItemId));
  const damagedItemIdSet = new Set(damagedItemIds);
  const selectedDamagedItems = damagedItems.filter((item) => damagedItemIdSet.has(item.stockItemId));
  const selectedRefundSubtotal = selectedDamagedItems.reduce((sum, item) => sum + item.price, 0);
  const selectedRefundAmount = selectedDamagedItems.reduce(
    (sum, item) => sum + (refundAmountByStockId[item.stockItemId] ?? 0),
    0
  );
  const maxRefundForSelection = selectedRefundSubtotal;
  const ordinal = new Map(damagedItems.map((item, index) => [item.stockItemId, index + 1]));
  const missingReplacement = selectedDamagedItems.find(item => !replacementByOriginal[item.stockItemId]);
  const invalidRefund = selectedDamagedItems.find(item => {
    const value = refundAmountByStockId[item.stockItemId] ?? 0;
    return !Number.isFinite(value) || value < 0 || value > item.price + 0.005 || value !== Number(value.toFixed(2));
  });
  const emptyRefund = !invalidRefund && selectedRefundAmount <= 0;
  const refundIssue = invalidRefund ?? (emptyRefund ? selectedDamagedItems.find(item => item.price > 0) ?? selectedDamagedItems[0] : undefined);
  const issue = resolution === "reship" ? missingReplacement : resolution === "refund" ? refundIssue : undefined;
  const issueIndex = issue && ordinal.get(issue.stockItemId);
  const locateIssue = () => {
    const target = document.getElementById(`damage-detail-${issueIndex}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  };

  const getProduct = (id: string) => productIndex.get(id);
  const getStockItem = (id: string) => stockIndex.get(id);
  const productSummary = (product?: Product) =>
    [
      product?.size ? `规格 ${product.size}` : "",
      product?.origin ? `产地 ${product.origin}` : "",
      product?.defaultPrice != null ? `默认售价 ¥${Number(product.defaultPrice).toFixed(2)}` : "",
      product?.notes ? `备注 ${product.notes}` : "",
    ].filter(Boolean).join(" · ");
  const tankContext = (subTankId: string) => replacementTanks.get(subTankId);
  const tankName = (subTankId?: string) => subTankId ? tankContext(subTankId)?.name ?? "—" : "—";
  const replacementOptionLabel = (stock: StockItem) => {
    const product = getProduct(stock.productId);
    return [
      product?.name ?? "未知商品",
      product?.size ? `规格 ${product.size}` : "",
      product?.origin ? `产地 ${product.origin}` : "",
      product?.defaultPrice != null ? `默认售价 ¥${Number(product.defaultPrice).toFixed(2)}` : "",
      stock.code ? `鱼编号 ${stock.code}` : "",
      `缸位 ${tankName(stock.subTankId)}`,
      stock.basePrice != null ? `入库售价 ¥${Number(stock.basePrice).toFixed(2)}` : "",
      stock.notes ? `库存备注 ${stock.notes}` : "",
    ].filter(Boolean).join(" · ");
  };
  const getReplacementIcon = (stock: StockItem) =>
    replacementPhotos.get(stock.id)?.url ?? getProduct(stock.productId)?.imageUrl ?? "";

  const setDamagedItemChecked = (stockItemId: string, checked: boolean) => {
    const targetItem = damagedItems.find((item) => item.stockItemId === stockItemId);
    setDamagedItemIds((current) => {
      const next = checked
        ? Array.from(new Set([...current, stockItemId]))
        : current.filter((id) => id !== stockItemId);
      return next;
    });
    setRefundAmountByStockId((current) => {
      const next = { ...current };
      if (checked) next[stockItemId] = next[stockItemId] ?? Number((targetItem?.price ?? 0).toFixed(2));
      else delete next[stockItemId];
      return next;
    });
    if (!checked) {
      setReplacementByOriginal((current) => {
        const next = { ...current };
        delete next[stockItemId];
        return next;
      });
      setReplacementGroupByOriginal((current) => {
        const next = { ...current };
        delete next[stockItemId];
        return next;
      });
      setReplacementSubTankByOriginal((current) => {
        const next = { ...current };
        delete next[stockItemId];
        return next;
      });
    }
  };

  const setRefundItemAmount = (stockItemId: string, value: string) => {
    setRefundAmountByStockId((current) => ({
      ...current,
      [stockItemId]: value === "" ? 0 : Number(value),
    }));
  };

  const submit = async () => {
    if (saveLock.current || needsRefresh || proofUploading) return;
    if (selectedDamagedItems.length === 0) return toast.error("请先选择本次报损的鱼");
    if (!resolution) return toast.error("请选择退款或补发处理方式");
    if (issue) return locateIssue();
    let result: DamageResult;
    if (resolution === "refund") {
      if (!selectedRefundAmount || selectedRefundAmount <= 0) return toast.error("请输入有效待退款金额");
      if (selectedRefundAmount > maxRefundForSelection + 0.005)
        return toast.error(`退款金额不能超过已选商品可退金额 ¥${maxRefundForSelection.toFixed(2)}`);
      const refundItemText = selectedDamagedItems.map((item) => {
        const product = getProduct(item.productId);
        const stock = getStockItem(item.stockItemId);
        const itemRefundAmount = refundAmountByStockId[item.stockItemId] ?? 0;
        return `${product?.name ?? item.productId}${stock?.code ? `(${stock.code})` : ""}（售价¥${item.price.toFixed(2)}，退款¥${itemRefundAmount.toFixed(2)}）`;
      }).join("、");
      result = {
        resolution: "refund",
        damagedItemStockIds: selectedDamagedItems.map((item) => item.stockItemId),
        refundAmount: Number(selectedRefundAmount.toFixed(2)),
        proof,
        notes: `${refundNotes.trim() || "物流报损，待退款"}；退款商品：${refundItemText}`,
      };
    } else {
      const replacements = selectedDamagedItems.map((item) => ({
        originalStockItemId: item.stockItemId,
        replacementStockItemId: replacementByOriginal[item.stockItemId]?.id ?? "",
      }));
      if (replacements.some((item) => !item.replacementStockItemId))
        return toast.error("请选择补发库存鱼");
      if (new Set(replacements.map((item) => item.replacementStockItemId)).size !== replacements.length)
        return toast.error("同一条库存鱼不能重复补发");
      if (replacements.some(({ replacementStockItemId }) => {
        const stock = getStockItem(replacementStockItemId);
        return !stock || stock.sold || !isPhysicallyInTank(stock, shippedOutStockIds);
      })) return toast.error("所选补发鱼已售、移缸在途或库存状态有变化，请重新选择");
      result = {
        resolution: "reship",
        notes: reshipNotes.trim() || "物流报损，安排补发",
        replacements,
        expectedStockLocations: Object.fromEntries(replacements.map(({ originalStockItemId, replacementStockItemId }) =>
          [replacementStockItemId, replacementByOriginal[originalStockItemId].location])),
      };
    }
    saveLock.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      const ok = await onSubmit(shipment, result);
      if (ok) onOpenChange(false);
    } catch (error) {
      if (error instanceof ShipmentResultUnknown || (error instanceof OrderApiError && error.status === 409)) setNeedsRefresh(true);
      setSubmitError(error instanceof TypeError ? "连接中断，请刷新订单核对处理记录，勿重复提交。"
        : error instanceof Error ? error.message : "请刷新订单核对处理记录。");
    } finally {
      saveLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!saveLock.current && !proofUploading) onOpenChange(next); }}>
      <DialogContent data-order-operation=""
        aria-describedby={undefined}
        aria-busy={submitting || proofUploading}
        onPointerDownOutside={event => { if (selectedDamagedItems.length || saveLock.current || proofUploading) event.preventDefault(); }}
        className="order-damage-dialog max-w-none sm:max-w-none max-h-[90vh] flex flex-col"
        style={{ width: "min(94vw, 1180px)", maxWidth: "min(94vw, 1180px)" }}
      >
        <DialogHeader>
          <DialogTitle>物流报损处理</DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto py-1 pr-1">
        <fieldset disabled={submitting || needsRefresh} className="min-w-0 flex flex-col gap-4">
          <div className="rounded-lg border border-red-100 bg-red-50/60 p-3 text-sm text-red-800">
            先选择本次实际报损的鱼，再选择退款或补发。未勾选的鱼保持原发货记录，不受本次操作影响。
          </div>
          <div className="order-damage-selection grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="flex items-center gap-2 text-sm font-semibold">
                <span className="flex size-6 items-center justify-center rounded-full bg-foreground text-xs text-background">1</span>
                选择本次报损的鱼<span className="text-red-500">*</span>
              </Label>
              <span className={`rounded-full px-2 py-1 text-xs font-medium ${
                selectedDamagedItems.length > 0 ? "bg-red-100 text-red-700" : "bg-muted text-muted-foreground"
              }`}>
                已选 {selectedDamagedItems.length} / {damagedItems.length} 条
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto rounded-lg border p-2">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {damagedItems.map((item) => {
                  const product = getProduct(item.productId);
                  const stock = getStockItem(item.stockItemId);
                  const checked = damagedItemIdSet.has(item.stockItemId);
                  const iconUrl = stock ? getReplacementIcon(stock) : product?.imageUrl ?? "";
                  return (
                    <label
                      key={item.stockItemId}
                      htmlFor={`damage-item-${item.stockItemId}`}
                      className={`grid min-h-[68px] cursor-pointer grid-cols-[auto_44px_minmax(0,1fr)] items-center gap-2 rounded-md border p-2 transition-colors ${
                        checked ? "border-red-400 bg-red-50 ring-1 ring-red-200" : "bg-background hover:bg-muted/50"
                      }`}
                    >
                      <Checkbox
                        id={`damage-item-${item.stockItemId}`}
                        checked={checked}
                        onCheckedChange={(value) => setDamagedItemChecked(item.stockItemId, value === true)}
                      />
                      <div className="size-11 overflow-hidden rounded border bg-muted">
                        {iconUrl
                          ? <ImageWithFallback src={iconUrl} alt="" className="size-full object-cover" />
                          : <div className="flex size-full items-center justify-center"><Fish className="size-4 text-muted-foreground" /></div>}
                      </div>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold">{product?.name ?? item.productId}</span>
                          <span className="shrink-0 text-xs font-medium">¥{item.price.toFixed(2)}</span>
                        </div>
                        <div className="mt-0.5 truncate text-xs font-medium text-foreground">
                          第 {ordinal.get(item.stockItemId)} 条 · {stock?.code ? `鱼号 ${stock.code}` : `库存尾号 ${item.stockItemId.slice(-8)}`}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {tankName(stock?.subTankId)}{productSummary(product) ? ` · ${productSummary(product)}` : ""}
                        </div>
                      </div>
                    </label>
                  );
                })}
                {damagedItems.length === 0 && (
                  <div className="p-4 text-center text-sm text-muted-foreground sm:col-span-2 lg:col-span-3 xl:col-span-4">该发货单没有可报损的鱼</div>
                )}
              </div>
            </div>
          </div>
          <div className="grid gap-2">
            <Label className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex size-6 items-center justify-center rounded-full bg-foreground text-xs text-background">2</span>
              选择处理方式<span className="text-red-500">*</span>
            </Label>
            <Tabs
              value={resolution ?? ""}
              onValueChange={(value) => setResolution(value as "refund" | "reship")}
              className="gap-0"
            >
              <TabsList className="grid h-11 w-full grid-cols-2 rounded-none bg-transparent p-0">
                <TabsTrigger
                  value="refund"
                  disabled={selectedDamagedItems.length === 0}
                  className="h-11 rounded-b-none rounded-t-md border-[3px] border-transparent border-b-neutral-600 border-l-neutral-600 bg-background text-foreground data-[state=active]:relative data-[state=active]:z-10 data-[state=active]:-mb-[3px] data-[state=active]:border-neutral-600 data-[state=active]:border-b-background data-[state=active]:bg-background data-[state=active]:font-semibold data-[state=active]:shadow-none"
                >
                  <CircleDollarSign className="size-4" />
                  退款处理
                </TabsTrigger>
                <TabsTrigger
                  value="reship"
                  disabled={selectedDamagedItems.length === 0}
                  className="h-11 rounded-b-none rounded-t-md border-[3px] border-transparent border-b-neutral-600 border-r-neutral-600 bg-background text-foreground data-[state=active]:relative data-[state=active]:z-10 data-[state=active]:-mb-[3px] data-[state=active]:border-neutral-600 data-[state=active]:border-b-background data-[state=active]:bg-background data-[state=active]:font-semibold data-[state=active]:shadow-none"
                >
                  <ArrowRightLeft className="size-4" />
                  补发处理
                </TabsTrigger>
              </TabsList>
              <TabsContent value="refund" className="mt-0 grid gap-4 rounded-b-md border-[3px] border-t-0 border-neutral-600 bg-background p-3 sm:p-4">
                <div className="grid gap-3">
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-3">
                  <Label>填写已选报损鱼的退款金额</Label>
                  <span className="text-xs text-muted-foreground">
                    {selectedDamagedItems.length} 条 / 售价 ¥{selectedRefundSubtotal.toFixed(2)} / 退款 ¥{selectedRefundAmount.toFixed(2)}
                  </span>
                </div>
                <div className="max-h-56 overflow-y-auto rounded-lg border divide-y">
                  {selectedDamagedItems.map((item) => {
                    const product = getProduct(item.productId);
                    const stock = getStockItem(item.stockItemId);
                    const itemRefundAmount = refundAmountByStockId[item.stockItemId] ?? 0;
                    return (
                      <div key={item.stockItemId} className="grid gap-2 px-3 py-2.5 hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_88px_132px] sm:items-start sm:gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-sm font-medium">第 {ordinal.get(item.stockItemId)} 条 · {product?.name ?? item.productId} · {stock?.code || item.stockItemId.slice(-8)}</div>
                          <div className="text-xs text-muted-foreground">
                            {tankName(stock?.subTankId)}
                            {product?.size ? ` · ${product.size}` : ""}
                            {product?.origin ? ` · ${product.origin}` : ""}
                          </div>
                        </div>
                        <div className="text-right text-sm font-medium">
                          <div>售价</div>
                          <div>¥{item.price.toFixed(2)}</div>
                        </div>
                        <div className="grid gap-1">
                          <div className="text-right text-xs text-muted-foreground">本次退款</div>
                          <Input
                            type="number" amount
                            id={`damage-detail-${ordinal.get(item.stockItemId)}`}
                            aria-label={`第 ${ordinal.get(item.stockItemId)} 条退款金额`}
                            aria-invalid={refundIssue === item}
                            min={0}
                            max={item.price}
                            step={0.01}
                            value={itemRefundAmount || ""}
                            onChange={(event) => setRefundItemAmount(item.stockItemId, event.target.value)}
                            className="h-8 text-right"
                            placeholder="0.00"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  每条鱼的应收调减金额可按协商结果修改，但不能超过该鱼售价和已选商品总售价。
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label>退款金额合计</Label>
                  <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-base font-semibold text-red-600">
                    ¥{selectedRefundAmount.toFixed(2)}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    当前最多可调减订单应收 ¥{maxRefundForSelection.toFixed(2)}
                  </p>
                </div>
                <div className="rounded-lg border border-orange-100 bg-orange-50 px-3 py-2 text-xs text-orange-800">
                  确认后仅记录报损并调减订单应收。实际退钱后，请到本订单的“收银台”登记退款，由财务核验出账。
                </div>
              </div>
                </div>
                <div className="grid gap-2">
                  <Label>报损 / 待退款备注</Label>
                  <textarea
                    value={refundNotes}
                    onChange={(event) => setRefundNotes(event.target.value)}
                    rows={3}
                    className="w-full resize-none rounded-md border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="填写报损原因、应退金额说明或沟通记录…"
                  />
                </div>
                <div className="grid gap-2">
                  <Label>报损凭证</Label>
                  <ProofUploader key={shipment.id} images={proof} onChange={setProof} onUploadingChange={setProofUploading} />
                  <p className="text-xs text-muted-foreground">可上传物流异常截图、沟通记录或退款凭证，记录会随报损退款保留。</p>
                </div>
              </TabsContent>
              <TabsContent value="reship" className="mt-0 grid gap-4 rounded-b-md border-[3px] border-t-0 border-neutral-600 bg-background p-3 sm:p-4">
                <div className="grid gap-2">
              <Label>为已选报损鱼指定补发鱼<span className="text-red-500 ml-0.5">*</span></Label>
              <div className="rounded-lg border divide-y">
                {selectedDamagedItems.map((item) => {
                  const product = getProduct(item.productId);
                  const originalStock = getStockItem(item.stockItemId);
                  const selected = replacementByOriginal[item.stockItemId]?.id ?? "";
                  const groupOptions = candidates.groups(selected);
                  const selectedGroupId = replacementGroupByOriginal[item.stockItemId] ?? "";
                  const tankOptions = selectedGroupId ? candidates.tanks(selectedGroupId, selected) : [];
                  const selectedTankId = replacementSubTankByOriginal[item.stockItemId] ?? "";
                  const options = selectedTankId ? candidates.fish(selectedTankId, selected) : [];
                  return (
                    <div key={item.stockItemId} id={`damage-detail-${ordinal.get(item.stockItemId)}`} tabIndex={-1}
                      className="grid gap-3 p-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                      <div className="sticky top-0 z-10 rounded-lg border border-red-200 bg-red-50 p-3 shadow-sm">
                        <div className="mb-1 text-[11px] font-semibold text-red-700">当前补发对应的报损鱼</div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="break-words text-sm font-semibold text-red-800">
                              第 {ordinal.get(item.stockItemId)} 条 · {product?.name ?? item.productId} · {originalStock?.code || item.stockItemId.slice(-8)}
                            </div>
                            <div className="break-words text-xs text-muted-foreground">
                              {tankName(originalStock?.subTankId)}
                              {productSummary(product) ? ` · ${productSummary(product)}` : ""}
                              {originalStock?.notes ? ` · 库存备注 ${originalStock.notes}` : ""}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-medium text-red-700">原售价 ¥{item.price.toFixed(2)}</span>
                        </div>
                      </div>
                      <div className="grid gap-3 rounded-lg border bg-muted/10 p-3">
                        <div className="grid gap-2">
                          <div className="text-xs font-medium text-muted-foreground">A. 选择补发鱼所在缸组</div>
                          {groupOptions.length === 0 ? (
                            <div className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                              暂无可补发库存
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {groupOptions.map((group) => (
                                <button
                                  key={group.id}
                                  type="button"
                                  onClick={() => {
                                    setReplacementGroupByOriginal((current) => ({ ...current, [item.stockItemId]: group.id }));
                                    setReplacementSubTankByOriginal((current) => {
                                      const next = { ...current };
                                      delete next[item.stockItemId];
                                      return next;
                                    });
                                    setReplacementByOriginal((current) => {
                                      const next = { ...current };
                                      delete next[item.stockItemId];
                                      return next;
                                    });
                                  }}
                                  className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
                                    selectedGroupId === group.id
                                      ? "border-sky-600 bg-sky-600 text-white"
                                      : "border-border bg-background hover:bg-muted"
                                  }`}
                                >
                                  {group.name}
                                  <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                    selectedGroupId === group.id ? "bg-white/25 text-white" : "bg-sky-100 text-sky-700"
                                  }`}>
                                    {group.count}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {selectedGroupId && (
                          <div className="grid gap-2">
                            <div className="text-xs font-medium text-muted-foreground">B. 选择子缸</div>
                            <div className="flex flex-wrap gap-2">
                              {tankOptions.map((tank) => (
                                <button
                                  key={tank.id}
                                  type="button"
                                  onClick={() => {
                                    setReplacementSubTankByOriginal((current) => ({ ...current, [item.stockItemId]: tank.id }));
                                    setReplacementByOriginal((current) => {
                                      const next = { ...current };
                                      delete next[item.stockItemId];
                                      return next;
                                    });
                                  }}
                                  className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
                                    selectedTankId === tank.id
                                      ? "border-sky-500 bg-sky-500 text-white"
                                      : "border-border bg-background hover:bg-muted"
                                  }`}
                                >
                                  {tank.name}
                                  <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                    selectedTankId === tank.id ? "bg-white/25 text-white" : "bg-sky-100 text-sky-700"
                                  }`}>
                                    {tank.count}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {selectedTankId && (
                          <div className="grid gap-2">
                            <div className="flex items-center justify-between">
                              <div className="text-xs font-medium text-muted-foreground">C. 选择具体补发鱼</div>
                              {selected && <span className="text-xs font-medium text-emerald-600">已选择</span>}
                            </div>
                            {options.length === 0 ? (
                              <div className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                                该子缸暂无可补发库存
                              </div>
                            ) : (
                              <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-2">
                                {options.map((stock) => {
                                  const optionProduct = getProduct(stock.productId);
                                  const iconUrl = getReplacementIcon(stock);
                                  const isSelected = selected === stock.id;
                                  return (
                                    <button
                                      key={stock.id}
                                      type="button"
                                      onClick={() => {
                                        const location = stockLocationSnapshot(stock, state.tankGroups);
                                        if (!location) return;
                                        setReplacementByOriginal(current => ({ ...current, [item.stockItemId]: { id:stock.id, location } }));
                                      }}
                                      title={replacementOptionLabel(stock)}
                                      className={`flex min-w-0 items-center gap-2 rounded-lg border p-2 text-left transition-colors ${
                                        isSelected
                                          ? "border-emerald-500 bg-emerald-50 ring-1 ring-emerald-400"
                                          : "border-border bg-background hover:bg-muted/70"
                                      }`}
                                    >
                                      <div className="relative size-12 shrink-0 overflow-hidden rounded border bg-muted">
                                        {iconUrl
                                          ? <ImageWithFallback src={iconUrl} alt="" className="size-full object-cover" />
                                          : <div className="flex size-full items-center justify-center"><Fish className="size-4 text-muted-foreground" /></div>}
                                        {stock.code && (
                                          <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-0.5 text-center text-[9px] font-semibold leading-3 text-white">
                                            {stock.code}
                                          </span>
                                        )}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="truncate text-sm font-medium">
                                          {optionProduct?.name ?? "未知商品"}
                                          {stock.code ? ` · ${stock.code}` : ` · 库存尾号 ${stock.id.slice(-8)}`}
                                        </div>
                                        <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                                          {[
                                            optionProduct?.size ? `规格 ${optionProduct.size}` : "",
                                            optionProduct?.origin ? `产地 ${optionProduct.origin}` : "",
                                            stock.basePrice != null ? `入库售价 ¥${Number(stock.basePrice).toFixed(2)}` : "",
                                            stock.notes ? `备注 ${stock.notes}` : "",
                                          ].filter(Boolean).join(" · ")}
                                        </div>
                                      </div>
                                      {isSelected && <Check className="size-4 shrink-0 text-emerald-600" />}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                {selectedDamagedItems.length === 0 && (
                  <div className="p-4 text-sm text-center text-muted-foreground">请先选择本次报损的鱼</div>
                )}
              </div>
              {Object.values(replacementByOriginal).some(Boolean) && (
                <div className="grid gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
                  <div className="text-xs font-semibold text-emerald-800">本次补发关系</div>
                  {selectedDamagedItems.map((item) => {
                    const replacementStockItemId = replacementByOriginal[item.stockItemId]?.id;
                    if (!replacementStockItemId) return null;
                    const originalStock = getStockItem(item.stockItemId);
                    const originalProduct = getProduct(item.productId);
                    const replacementStock = getStockItem(replacementStockItemId);
                    const replacementProduct = replacementStock ? getProduct(replacementStock.productId) : undefined;
                    return (
                      <div key={item.stockItemId} className="grid items-center gap-2 rounded-md border border-emerald-100 bg-white px-3 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                        <div className="min-w-0">
                          <div className="break-words font-medium text-red-700">原报损：{originalProduct?.name ?? "未知商品"} · {originalStock?.code || "无编号"}</div>
                          <div className="break-words text-xs text-muted-foreground">{tankName(originalStock?.subTankId)}</div>
                        </div>
                        <ArrowRightLeft className="size-4 shrink-0 text-emerald-600" />
                        <div className="min-w-0">
                          <div className="break-words font-medium text-emerald-700">补发：{replacementProduct?.name ?? "未知商品"} · {replacementStock?.code || "无编号"}</div>
                          <div className="break-words text-xs text-muted-foreground">{tankName(replacementStock?.subTankId)}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                补发可以跨场地选鱼。请核对场地、缸组和子缸后，再选择补发鱼。
              </p>
                </div>
                <div className="grid gap-2">
                  <Label>报损 / 补发备注</Label>
                  <textarea
                    value={reshipNotes}
                    onChange={(event) => setReshipNotes(event.target.value)}
                    rows={3}
                    className="w-full resize-none rounded-md border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="填写报损原因、补发说明或沟通记录…"
                  />
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </fieldset>
        </div>
        {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
        <DialogFooter className="shrink-0 items-center">
          {resolution && selectedDamagedItems.length > 0 && <div className="order-damage-progress mr-auto text-sm" aria-live="polite">
            {issue ? <button type="button" onClick={locateIssue} disabled={submitting}
              className="min-h-11 text-left font-medium text-destructive underline underline-offset-4">
              {resolution === "reship" ? `已配 ${selectedReplacementIds.size}/${selectedDamagedItems.length} 条，去选第 ${issueIndex} 条补发鱼`
                : emptyRefund ? (maxRefundForSelection > 0 ? `退款合计须大于 0，去改第 ${issueIndex} 条` : "所选鱼售价为 0，请核对商品")
                : `去改第 ${issueIndex} 条退款金额（0 至 ¥${issue.price.toFixed(2)}，最多两位小数）`}
            </button> : resolution === "reship" ? `已配齐 ${selectedDamagedItems.length} 条补发鱼`
              : `已选 ${selectedDamagedItems.length} 条 · 应收调减 ¥${selectedRefundAmount.toFixed(2)}`}
          </div>}
          <Button variant="outline" disabled={submitting || proofUploading} onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            variant="destructive"
            onClick={submit}
            disabled={submitting || needsRefresh || proofUploading || !resolution || selectedDamagedItems.length === 0 || !!issue}
          >
            <XCircle className="size-4 mr-1" />
            {submitting ? "正在提交…" : proofUploading ? "正在上传凭证…" : !resolution ? "请先选择处理方式" : resolution === "refund" ? "确认报损退款" : "确认报损补发"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── StockItemDetailDialog ────────────────────────────────────────────────────

function StockItemDetailDialog({
  stockItemId, stockItem, currentTankName, open, onOpenChange,
}: {
  stockItemId: string | null;
  stockItem: StockItem | undefined;
  currentTankName: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { state, setState } = useStore();
  const [loadedRecords, setLoadedRecords] = useState<{ stockItemId: string; records: BioRecord[] } | null>(null);
  const setStateRef = useRef(setState);
  useEffect(() => { setStateRef.current = setState; }, [setState]);
  const viewerKey = `${state.user?.username ?? ""}:${state.user?.role ?? ""}`;
  useEffect(() => {
    setLoadedRecords(null);
    if (!open || !stockItemId || stockItem?.id !== stockItemId) return;
    let cancelled = false;
    fetch(`/api/bio-records?stockItemId=${encodeURIComponent(stockItemId)}`, { headers: authJsonHeaders() })
      .then((response) => response.json().then((result) => ({ response, result })))
      .then(({ response, result }) => {
        if (cancelled) return;
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        const records = Array.isArray(result.bioRecords) ? result.bioRecords : [];
        setLoadedRecords({ stockItemId, records });
        setStateRef.current((current) => ({
          ...current,
          stock: result.stockItem
            ? current.stock.map((stock) => stock.id === stockItemId ? { ...stock, ...result.stockItem } : stock)
            : current.stock,
          bioRecords: [
            ...current.bioRecords.filter((record) => record.stockItemId !== stockItemId),
            ...records,
          ],
        }));
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Failed to load bio records:", error);
          toast.error("养殖记录加载失败，请刷新后重试");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, stockItemId, stockItem?.id, viewerKey]);
  if (!stockItemId) return null;
  const s = stockItem?.id === stockItemId ? stockItem : undefined;
  if (!s) return null;
  const p = state.products.find((x) => x.id === s.productId);
  const batch = state.batches.find((x) => x.id === s.batchId);
  const bioRecs = (loadedRecords?.stockItemId === stockItemId ? loadedRecords.records : state.bioRecords)
    .filter((r) => r.stockItemId === stockItemId)
    .sort((a, b) => b.date.localeCompare(a.date));

  const tankName = s.tankTransfer?.status === "in_transit" ? "移缸在途" : s.tankTransfer?.status === "dispatched"
    ? `在途直接出库 · ${s.tankTransfer.dispatchSiteName || s.tankTransfer.dispatchSiteId || "—"}` : currentTankName;

  const statusLabel: Record<string, string> = { healthy: "正常", sick: "病弱", feeding: "开口", sold: "已售", lost: "已损耗" };
  const statusColor: Record<string, string> = {
    healthy: "bg-white text-slate-700 border border-slate-200",
    sick: "bg-red-100 text-red-700",
    feeding: "bg-amber-100 text-amber-700",
    sold: "bg-gray-100 text-gray-500",
    lost: "bg-red-100 text-red-700",
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="max-w-md max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Fish className="size-4 text-sky-600" />
            {p?.name ?? "商品详情"}
          </DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1">
          {/* Product info */}
          <div className="flex gap-3">
            <div className="relative size-16 rounded-lg overflow-hidden border bg-muted shrink-0">
	              {p?.imageUrl
	                ? <MediaPreviewTrigger src={p.imageUrl} mediaType="image" title={`${p.name}商品照片`} className="size-full">
	                    <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
	                  </MediaPreviewTrigger>
	                : <div className="size-full flex items-center justify-center"><Fish className="size-5 text-muted-foreground" /></div>}
	              {s.code && (
	                <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-0.5 text-center text-[10px] font-semibold leading-4 text-white">
	                  {s.code}
	                </span>
	              )}
	              {s.lost && <LostItemOverlay />}
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <div className="font-semibold text-base">{p?.name ?? "—"}</div>
              {(p?.size || p?.origin) && (
                <div className="text-muted-foreground">{[p?.size, p?.origin].filter(Boolean).join(" · ")}</div>
              )}
              <div className="flex flex-wrap gap-1.5">
                {s.sold && <Badge variant="outline">已售</Badge>}
                {s.lost && <Badge variant="outline" className="border-rose-200 text-rose-800">已报损</Badge>}
                {!s.lost && <span className={`self-start px-1.5 py-0.5 rounded text-xs font-medium ${statusColor[s.status] ?? "bg-gray-100 text-gray-500"}`}>{statusLabel[s.status] ?? s.status}</span>}
              </div>
            </div>
          </div>

          {/* Stock details */}
	          <div className="rounded-lg border p-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
	            {s.code && <div><span className="text-muted-foreground">显示编号：</span>{s.code}</div>}
	            <div><span className="text-muted-foreground">库存编号：</span><span className="font-mono text-xs">{s.id}</span></div>
            <div><span className="text-muted-foreground">入库日期：</span>{s.inDate}</div>
            <div><span className="text-muted-foreground">所在缸位：</span>{tankName}</div>
            <div><span className="text-muted-foreground">销售默认价：</span>¥{s.basePrice.toFixed(2)}</div>
            {batch && <div className="col-span-2"><span className="text-muted-foreground">批次：</span>{batch.batchNo} · {batch.supplier}</div>}
            {s.notes && <div className="col-span-2"><span className="text-muted-foreground">备注：</span>{s.notes}</div>}
          </div>

          {/* Bio records */}
          <div>
            <div className="text-xs font-medium text-muted-foreground mb-2">养殖记录（{bioRecs.length}）</div>
            {bioRecs.length === 0
              ? <p className="text-sm text-muted-foreground text-center py-4 border border-dashed rounded-lg">暂无养殖记录</p>
              : (
                <div className="flex flex-col gap-2">
                  {bioRecs.map((r) => (
                    <div key={r.id} className="rounded-lg border p-3 text-sm">
                      <div className="text-xs text-muted-foreground mb-1">{stockTransferRecordLabel(r.sourceType)} {formatBioRecordTime(r.date)}</div>
                      <p>{r.text}</p>
                      {Array.isArray(r.photos) && r.photos.length > 0 && (
                        <div className="flex gap-2 mt-2 flex-wrap">
                          {r.photos.map((img, i) => (
                            <MediaPreviewTrigger key={i} src={img} mediaType="image" title={`养殖记录照片 ${i + 1}`} ariaLabel={`预览养殖记录照片 ${i + 1}`}
                              className="size-14 overflow-hidden rounded border hover:opacity-80">
                              <ImageWithFallback src={img} alt={`养殖记录照片 ${i + 1}`} className="size-full object-cover" />
                            </MediaPreviewTrigger>
                          ))}
                        </div>
                      )}
                      {!!r.videos?.length && <div className="mt-2 flex flex-wrap gap-2">
                        {r.videos.map((src, i) => <MediaPreviewTrigger key={i} src={src} mediaType="video" title={`养殖记录视频 ${i + 1}`} stockItemId={s.id} recordId={r.id}
                          className="inline-flex min-h-11 items-center gap-2 rounded border px-3 text-xs font-medium hover:bg-muted">
                          <Video className="size-4" />预览视频 {i + 1}
                        </MediaPreviewTrigger>)}
                      </div>}
                    </div>
                  ))}
                </div>
              )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Editable Stock Bio Dialog for Order Picker ─────────────────────────────

function StockPickerBioDialog({
  setIssuedSlipNo,
  stockItemId,
  open,
  onOpenChange,
}: {
  stockItemId: string | null;
  setIssuedSlipNo: (no:string) => void;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { state, setState, saveBioRecordChange, saveMaintenanceAction } = useStore();
  const permission = usePermission("daily");
  const lossPermission = usePermission("lossRecords");
  const today = todayDateString();
  const nowForRecord = nowDatetimeLocal();
  const photoRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const lossPhotoRef = useRef<HTMLInputElement>(null);
  const [actionMode, setActionMode] = useState<"detail" | "move" | "loss">("detail");
  const [bioStatus, setBioStatus] = useState<StockItem["status"]>("healthy");
  const [bioCode, setBioCode] = useState("");
  const [bioNotes, setBioNotes] = useState("");
  const [newRecord, setNewRecord] = useState<{ date: string; text: string; photos: string[]; videos: string[] }>({
    date: nowDatetimeLocal(),
    text: "",
    photos: [],
    videos: [],
  });
  const {
    dropZoneProps: recordMediaDropZoneProps,
    isDragging: recordMediaDragging,
    isUploading: recordMediaUploading,
    uploadStatus: recordMediaUploadStatus,
    pasteFiles: pasteRecordMedia,
    uploadImages: uploadRecordPhotos,
    uploadVideos: uploadRecordVideos,
  } = useRecordMediaUpload(setNewRecord, permission.canCreate);
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [editingRecordTime, setEditingRecordTime] = useState("");
  const [bioSaving, setBioSaving] = useState(false);
  const [downloadingMediaKey, setDownloadingMediaKey] = useState("");
  const newRecordIdRef = useRef(uid());
  const [moveNotes, setMoveNotes] = useState("");
  const [moveSaving, setMoveSaving] = useState(false);
  const [lossDate, setLossDate] = useState(today);
  const [lossReason, setLossReason] = useState("");
  const [lossProof, setLossProof] = useState<string[]>([]);
  const [lossSaving, setLossSaving] = useState(false);
  const maintenanceTicketRef = useRef<MaintenanceMutationTicket | null>(null);
  const maintenanceRequestInFlightRef = useRef(false);

  const item = stockItemId ? state.stock.find((stock) => stock.id === stockItemId) : null;
  const moveIssue = useTransferIssue(open && actionMode === "move", item ? [item] : []);
  const canRegisterLoss = canRegisterMaintenanceLoss(permission.canDelete, lossPermission.canCreate);
  const requireLossPermissions = () => requireMaintenanceLossPermissions(
    () => permission.requirePermission("delete"),
    () => lossPermission.requirePermission("create"),
  );
  const product = item ? state.products.find((entry) => entry.id === item.productId) : undefined;
  const batch = item ? state.batches.find((entry) => entry.id === item.batchId) : undefined;
  const order = item
    ? state.orders.find((entry) =>
        entry.status !== "cancelled" &&
        entry.items.some((orderItem) =>
          orderItem.stockItemId === item.id && !orderItem.inventoryRemovedAt
        )
      )
    : undefined;

  useEffect(() => {
    if (!open || !item) return;
    setBioStatus(item.status);
    setBioCode(item.code ?? "");
    setBioNotes(item.notes ?? "");
    setNewRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
    newRecordIdRef.current = uid();
    setEditingRecordId(null);
    setEditingRecordTime("");
    setActionMode("detail");
    setMoveNotes("");
    setLossDate(today);
    setLossReason("");
    setLossProof([]);
    maintenanceTicketRef.current = null;
  }, [open, item?.id, item?.status, item?.notes, today]);

  useEffect(() => {
    if (!open || !stockItemId) return;
    let cancelled = false;
    fetch(`/api/bio-records?stockItemId=${encodeURIComponent(stockItemId)}`, { headers: authJsonHeaders() })
      .then((response) => response.json().then((result) => ({ response, result })))
      .then(({ response, result }) => {
        if (cancelled) return;
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        const records = Array.isArray(result.bioRecords) ? result.bioRecords : [];
        setState((current) => ({
          ...current,
          stock: result.stockItem
            ? current.stock.map((stock) => stock.id === stockItemId ? { ...stock, ...result.stockItem } : stock)
            : current.stock,
          bioRecords: [
            ...current.bioRecords.filter((record) => record.stockItemId !== stockItemId),
            ...records,
          ],
        }));
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Failed to load bio records:", error);
          toast.error("养殖记录加载失败，请刷新后重试");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, stockItemId, setState]);

  const orderReleaseHistory = useStockOrderReleaseHistory(stockItemId, open);
  if (!open || !stockItemId) return null;

  const subTankName = (id?: string) => subTankNameFromState(state, id);
  const tankName = subTankName(item?.subTankId);
  const shippedOutStockIds = getInventoryOutStockIds(state);

  const timeline = item
    ? [
        { type: "stock_in" as const, date: item.inDate, batchNo: batch?.batchNo ?? "—" },
        ...stockOrderReleaseTimelineEvents(orderReleaseHistory.records),
        ...state.bioRecords
          .filter((record) => record.stockItemId === item.id)
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((record) => ({
            type: "record" as const,
            id: record.id,
            date: record.date,
            text: record.text,
            photos: record.photos ?? [],
            videos: record.videos ?? [],
            sourceType: record.sourceType,
          })),
        ...(order ? [{ type: "sold" as const, date: order.date, orderNo: order.orderNo }] : []),
      ].sort((a, b) => a.date.localeCompare(b.date))
    : [];

  const changeBioRecordDate = (value: string) => {
    const normalized = normalizeBioRecordTime(value);
    if (normalized && normalized > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const minTime = minDatetimeForDate(item?.inDate);
    if (item && normalized && minTime && normalized < minTime) return toast.error("记录时间不能早于入库日期");
    setNewRecord((prev) => ({ ...prev, date: normalized }));
  };

  const saveBio = async () => {
    if (!item) return;
    if (!permission.requirePermission("update")) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    const savePendingRecord = hasBioRecordDraftContent(newRecord);
    let pendingRecordTime = "";
    if (savePendingRecord) {
      if (!permission.requirePermission("create")) return;
      if (!newRecord.date) return toast.error("请选择记录时间");
      pendingRecordTime = normalizeBioRecordTime(newRecord.date);
      if (pendingRecordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
      const minTime = minDatetimeForDate(item.inDate);
      if (minTime && pendingRecordTime < minTime) return toast.error("记录时间不能早于入库日期");
    }
    if (!confirmWrite(
      "修改",
      savePendingRecord
        ? "将保存鱼的信息，并新增当前填写的观察记录及媒体。"
        : "将保存鱼的状态、编号和备注。",
    )) return;
    const pendingRecord = savePendingRecord
      ? bioRecordFromDraft(newRecord, { id: newRecordIdRef.current, stockItemId: item.id, date: pendingRecordTime })
      : null;
    setBioSaving(true);
    const result = await saveBioRecordChange({
      action: "saveDetails",
      stockItemId: item.id,
      details: { status: bioStatus, code: bioCode.trim(), notes: bioNotes },
      expectedDetails: { status: item.status, code: item.code ?? "", notes: item.notes ?? "" },
      ...(pendingRecord ? { record: expectedBioRecord(pendingRecord) } : {}),
    });
    setBioSaving(false);
    if (!result.ok) return toast.error(result.error || "保存失败，请重试");
    if (pendingRecord) {
      setNewRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
      newRecordIdRef.current = uid();
    }
    toast.success(pendingRecord ? "状态和观察记录已更新" : "状态已更新");
  };

  const addBioRecord = async () => {
    if (!item) return;
    if (!permission.requirePermission("create")) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    if (!newRecord.date) return toast.error("请选择记录时间");
    const recordTime = normalizeBioRecordTime(newRecord.date);
    if (recordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const minTime = minDatetimeForDate(item.inDate);
    if (minTime && recordTime < minTime) return toast.error("记录时间不能早于入库日期");
    if (!newRecord.text.trim() && newRecord.photos.length === 0 && newRecord.videos.length === 0) {
      return toast.error("请填写记录内容或上传照片/视频");
    }
    if (!confirmWrite("新增", "将新增一条观察记录。")) return;
    const pendingRecord = bioRecordFromDraft(newRecord, {
      id: newRecordIdRef.current,
      stockItemId: item.id,
      date: recordTime,
    });
    setBioSaving(true);
    const result = await saveBioRecordChange({
      action: "create",
      stockItemId: item.id,
      record: expectedBioRecord(pendingRecord),
    });
    setBioSaving(false);
    if (!result.ok) return toast.error(result.error || "保存失败，请重试");
    setNewRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
    newRecordIdRef.current = uid();
    toast.success("记录已添加");
  };

  const startEditBioRecordTime = (recordId: string, date: string) => {
    if (!permission.requirePermission("update")) return;
    setEditingRecordId(recordId);
    setEditingRecordTime(normalizeBioRecordTime(date));
  };

  const saveBioRecordTime = async () => {
    if (!item || !editingRecordId) return;
    if (!permission.requirePermission("update")) return;
    const recordTime = normalizeBioRecordTime(editingRecordTime);
    if (!recordTime) return toast.error("请选择记录时间");
    if (recordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const minTime = minDatetimeForDate(item.inDate);
    if (minTime && recordTime < minTime) return toast.error("记录时间不能早于入库日期");
    if (!confirmWrite("修改", "将修改这条观察记录的记录时间。")) return;
    const currentRecord = state.bioRecords.find((record) => record.id === editingRecordId);
    if (!currentRecord) return toast.error("记录不存在，请刷新后重试");
    setBioSaving(true);
    const result = await saveBioRecordChange({
      action: "updateTime",
      stockItemId: item.id,
      recordId: editingRecordId,
      record: { date: recordTime },
      expectedRecord: expectedBioRecord(currentRecord),
    });
    setBioSaving(false);
    if (!result.ok) return toast.error(result.error || "保存失败，请重试");
    setEditingRecordId(null);
    setEditingRecordTime("");
    toast.success("记录时间已更新");
  };

  const deleteBioRecord = async (recordId: string) => {
    if (!permission.requirePermission("delete")) return;
    if (!confirmWrite("删除", "将删除这条观察记录。")) return;
    if (!item) return toast.error("生物不存在，请刷新后重试");
    const currentRecord = state.bioRecords.find((record) => record.id === recordId);
    if (!currentRecord) return toast.error("记录不存在，请刷新后重试");
    setBioSaving(true);
    const result = await saveBioRecordChange({
      action: "delete",
      stockItemId: item.id,
      recordId,
      expectedRecord: expectedBioRecord(currentRecord),
    });
    setBioSaving(false);
    if (!result.ok) return toast.error(result.error || "删除失败，请重试");
    toast.success("记录已删除");
  };

  const openMoveDialog = () => {
    if (!item) return;
    if (!permission.requirePermission("update")) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    if (!isPhysicallyInTank(item, shippedOutStockIds)) return toast.error("该鱼已不在当前库存中，不能移缸");
    setMoveNotes("");
    maintenanceTicketRef.current = null;
    setActionMode("move");
  };

  const submitMove = async () => {
    if (!item) return;
    if (!permission.requirePermission("update")) return;
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (!isPhysicallyInTank(item, shippedOutStockIds)) return toast.error("库存状态已变化，请刷新后重新选择");
    if (moveIssue.issueError) return toast.error(moveIssue.issueError);
    const change = {
      mode: "transferIssue" as const,
      ...moveIssue.payload,
      itemIds: [item.id],
      expectedItems: [maintenanceStockExpectedSnapshot(item)],
      moveNotes: moveNotes.trim(),
    };
    const ticket = maintenanceMutationTicket(maintenanceTicketRef.current, change, createMaintenanceClientMutationId);
    maintenanceTicketRef.current = ticket;
    if (!beginMaintenanceRequest(maintenanceRequestInFlightRef)) return;
    setMoveSaving(true);
    let saveResult: MaintenanceSaveResult = { ok: false };
    try {
      saveResult = await saveMaintenanceAction({ ...change, clientMutationId: ticket.clientMutationId });
    } finally {
      finishMaintenanceRequest(maintenanceRequestInFlightRef);
      setMoveSaving(false);
    }
    if (!saveResult.ok) return toast.error(saveResult.error || "签发失败，请刷新后重试");
    if (saveResult.transferSlipNo) {
      moveIssue.draft.forgetSaved();
      setIssuedSlipNo(saveResult.transferSlipNo);
    }
    maintenanceTicketRef.current = null;
    notifyStockTransfersChanged();
    toast.success("已签发，等待目标缸签收");
    onOpenChange(false);
  };

  const openLossDialog = () => {
    if (!item) return;
    if (!requireLossPermissions()) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    if (!isPhysicallyInTank(item, shippedOutStockIds)) return toast.error("该鱼已不在当前库存中，不能登记损耗");
    setLossDate(today);
    setLossReason("");
    setLossProof([]);
    maintenanceTicketRef.current = null;
    setActionMode("loss");
  };

  const changeLossDate = (value: string) => {
    if (value && value > today) return toast.error("损耗日期不能晚于今天");
    if (item && value && value < item.inDate) return toast.error("损耗日期不能早于入库日期");
    setLossDate(value);
  };

  const handleLossProofUpload = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach(async (file) => {
      if (!file.type.startsWith("image/")) return toast.error("请选择图片文件");
      try {
        toast.info("损耗凭证原图上传中…");
        const url = await uploadOriginalMedia(file);
        setLossProof((prev) => [...prev, url]);
        toast.success("损耗凭证已上传");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "损耗凭证上传失败，请重试");
      }
    });
  };

  const submitLoss = async () => {
    if (!item) return;
    if (!requireLossPermissions()) return;
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (!lossDate) return toast.error("请选择损耗日期");
    if (lossDate > today) return toast.error("损耗日期不能晚于今天");
    if (lossDate < item.inDate) return toast.error("损耗日期不能早于入库日期");
    if (lossProof.length === 0) return toast.error("请上传损耗照片凭证");
    if (!confirmWrite("登记损耗", "损耗后该鱼会从缸位视图和可售库存中移除，并生成损耗记录。")) return;
    const change = {
      mode: "loss" as const,
      itemIds: [item.id],
      expectedItems: [maintenanceStockExpectedSnapshot(item)],
      lossDate,
      lossReason: lossReason.trim(),
      lossProof,
    };
    const ticket = maintenanceMutationTicket(maintenanceTicketRef.current, change, createMaintenanceClientMutationId);
    maintenanceTicketRef.current = ticket;
    if (!beginMaintenanceRequest(maintenanceRequestInFlightRef)) return;
    setLossSaving(true);
    let saveResult: MaintenanceSaveResult = { ok: false };
    try {
      saveResult = await saveMaintenanceAction({ ...change, clientMutationId: ticket.clientMutationId });
    } finally {
      finishMaintenanceRequest(maintenanceRequestInFlightRef);
      setLossSaving(false);
    }
    if (!saveResult.ok) return toast.error(saveResult.error || "损耗保存失败，请刷新后重试");
    maintenanceTicketRef.current = null;
    if (order) {
      toast.success(`已登记损耗；请到订单 ${order.orderNo} 中移除该商品，需要退款时在订单详情登记`);
    } else {
      toast.success("已登记损耗");
    }
    onOpenChange(false);
  };

  return (
    <>
    <Dialog
      open={open && actionMode === "detail"}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && (recordMediaUploading || bioSaving)) return toast.info("请等待当前保存完成");
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent data-order-operation=""
        aria-describedby={undefined}
        className="max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
        {...recordMediaDropZoneProps}
        onPaste={permission.canCreate ? pasteRecordMedia : undefined}
      >
        {recordMediaDragging && (
          <div className="pointer-events-none absolute inset-2 z-[60] flex items-center justify-center rounded-lg border-2 border-dashed border-sky-600 bg-background/95">
            <div className="flex items-center gap-2 text-base font-semibold text-sky-700">
              <UploadCloud className="size-6" />
              松开即可上传照片或视频
            </div>
          </div>
        )}
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {product?.imageUrl && (
              <MediaPreviewTrigger src={product.imageUrl} mediaType="image" title={`${product.name}商品照片`} className="size-11 overflow-hidden rounded border">
                <ImageWithFallback src={product.imageUrl} alt="" className="size-full object-cover" />
              </MediaPreviewTrigger>
            )}
            <span>生物详情</span>
            {product && (
              <span className="text-muted-foreground flex items-center gap-1.5">
                — {product.name}
                {product.size && <span className="text-[11px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded">{product.size}</span>}
                {product.origin && <span className="text-[11px] text-muted-foreground">{product.origin}</span>}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        {item ? (
          <div className="overflow-y-auto flex-1 min-h-0 flex flex-col gap-5 pr-1">
            <div className="grid gap-3 rounded-lg border bg-muted/30 p-4 md:grid-cols-3">
              <div className="grid gap-2">
                <Label>当前状态</Label>
                <Select value={bioStatus} onValueChange={(value: StockItem["status"]) => setBioStatus(value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="healthy">正常</SelectItem>
                    <SelectItem value="feeding">已开口</SelectItem>
                    <SelectItem value="sick">疾病</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>编号</Label>
                <Input value={bioCode} onChange={(event) => setBioCode(event.target.value)} placeholder="可填写编号..." />
              </div>
              <div className="grid gap-2">
                <Label>备注</Label>
                <Input value={bioNotes} onChange={(event) => setBioNotes(event.target.value)} placeholder="可填写备注..." />
              </div>
              <div className="text-xs text-muted-foreground md:col-span-2">
                入库：{item.inDate} · 批次：{batch?.batchNo ?? "—"} · 缸位：{tankName} · 销售默认价：¥{Number(item.basePrice ?? 0).toFixed(2)}
              </div>
            </div>

            <StockStatusHistoryPanel key={item.id} stockItemId={item.id} />
            <div>
              <div className="mb-3 flex items-center gap-2">
                <Clock className="size-4 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">生物时间轴</span>
              </div>
              <StockOrderReleaseLoadState {...orderReleaseHistory} />
              <div className="relative flex flex-col gap-0 pl-6">
                <div className="absolute bottom-2 left-2 top-2 w-px bg-border" />
                {timeline.map((event, index) => (
                  <div key={`${event.type}-${index}`} className="relative mb-4">
                    <div
                      className={`absolute -left-[18px] size-3 rounded-full border-2 border-white ring-2 ${
                        event.type === "stock_in" ? "bg-sky-500 ring-sky-300" :
                        event.type === "sold" ? "bg-yellow-500 ring-yellow-300" :
                        "bg-emerald-500 ring-emerald-300"
                      }`}
                      style={{ top: "4px" }}
                    />
                    <div
                      className={`rounded-lg border p-3 text-sm ${
                        event.type === "sold" ? "border-yellow-200 bg-yellow-50" :
                        event.type === "stock_in" ? "border-sky-200 bg-sky-50" :
                        "border-border bg-card"
                      }`}
                    >
                      {event.type === "order_release" ? <StockOrderReleaseDetails record={event.record} /> : <div className="mb-1 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          {event.type === "stock_in" && <PackageCheck className="size-3.5 text-sky-600" />}
                          {event.type === "record" && (stockTransferRecordLabel(event.sourceType) ? <ArrowRightLeft className="size-3.5 text-emerald-600" /> : <Camera className="size-3.5 text-emerald-600" />)}
                          {event.type === "sold" && <ShoppingCart className="size-3.5 text-yellow-600" />}
                          <span className="text-xs">
                            {event.type === "stock_in" ? "入库" : event.type === "sold" ? "销售" : stockTransferRecordLabel(event.sourceType) || "观察记录"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {event.type === "record" && event.sourceType !== "dailyLog" && !stockTransferRecordLabel(event.sourceType) && editingRecordId === event.id ? (
                            <div className="flex items-center gap-1">
                              <PreciseDateTimeInput
                                min={minDatetimeForDate(item.inDate)}
                                max={nowForRecord}
                                value={editingRecordTime}
                                onChange={setEditingRecordTime}
                                className="w-full sm:w-72 [&_input]:h-7 [&_input]:text-xs"
                              />
                              <button type="button" disabled={bioSaving} onClick={saveBioRecordTime} className="text-xs text-emerald-600 hover:underline disabled:opacity-50">{bioSaving ? "保存中…" : "保存"}</button>
                              <button type="button" disabled={bioSaving} onClick={() => { setEditingRecordId(null); setEditingRecordTime(""); }} className="text-xs text-muted-foreground hover:underline disabled:opacity-50">取消</button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">{formatBioRecordTime(event.date)}</span>
                          )}
                          {event.type === "record" && event.sourceType !== "dailyLog" && !stockTransferRecordLabel(event.sourceType) && permission.canUpdate && editingRecordId !== event.id && (
                            <button
                              type="button"
                              onClick={() => startEditBioRecordTime(event.id, event.date)}
                              className="text-xs text-sky-500 hover:text-sky-700"
                              title="修改记录时间"
                            >
                              改时间
                            </button>
                          )}
                          {event.type === "record" && event.sourceType !== "dailyLog" && !stockTransferRecordLabel(event.sourceType) && permission.canDelete && (
                            <button type="button" disabled={bioSaving} onClick={() => deleteBioRecord(event.id)} className="text-xs text-red-400 hover:text-red-600 disabled:opacity-50" title="删除记录">
                              <X className="size-3" />
                            </button>
                          )}
                        </div>
                      </div>}
                      {event.type === "stock_in" && <p className="text-xs text-muted-foreground">批次：{event.batchNo}</p>}
                      {event.type === "sold" && <p className="text-xs text-yellow-700">订单：{event.orderNo}</p>}
                      {event.type === "record" && (
                        <>
                          {event.text && <p className="text-foreground">{event.text}</p>}
                          {stockTransferRecordLabel(event.sourceType) && <p className="mt-1 text-xs text-muted-foreground">系统留存记录，不可修改或删除</p>}
                          {event.photos.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {event.photos.map((src, photoIndex) => (
                                <MediaPreviewTrigger key={photoIndex} src={src} mediaType="image" title={`养护照片 ${photoIndex + 1}`} filename={`photo-${photoIndex + 1}.jpg`}
                                  ariaLabel={`预览养护照片 ${photoIndex + 1}`} className="size-16 overflow-hidden rounded border">
                                  <ImageWithFallback src={src} alt={`照片${photoIndex + 1}`} className="size-full object-cover" />
                                </MediaPreviewTrigger>
                              ))}
                            </div>
                          )}
                          {event.videos.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {event.videos.map((src, videoIndex) => (
                                <div key={videoIndex} className="w-36 overflow-hidden rounded border bg-card">
                                  <MediaVideo src={src} className="w-full" controls />
                                  <MediaPreviewTrigger src={src} mediaType="video" title={`养护视频 ${videoIndex + 1}`} filename={`video-${videoIndex + 1}.mp4`}
                                    stockItemId={item.id} recordId={event.id}
                                    className="flex min-h-11 w-full items-center justify-center border-t px-2 text-xs font-medium hover:bg-muted">
                                    放大预览视频
                                  </MediaPreviewTrigger>
                                  <button
                                    type="button"
                                    disabled={Boolean(downloadingMediaKey)}
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      const mediaKey = `${event.id}:video:${videoIndex}`;
                                      if (downloadingMediaKey) return;
                                      setDownloadingMediaKey(mediaKey);
                                      try {
                                        const result = await downloadMedia(src, `video-${videoIndex + 1}.mp4`, {
                                          mediaType: "video",
                                          stockItemId: item.id,
                                          recordId: event.id,
                                        });
                                        toast.info(result.mode === "mobile-open"
                                          ? "已打开下载页；如微信未开始下载，请点右上角在默认浏览器中打开"
                                          : "视频下载已开始");
                                      } catch (error) {
                                        toast.error(error instanceof Error ? error.message : "视频下载失败，请刷新后重试");
                                      } finally {
                                        setDownloadingMediaKey("");
                                      }
                                    }}
                                    className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 border-t bg-muted/40 px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-wait disabled:opacity-60"
                                    title="保存视频"
                                    aria-label={`保存第 ${videoIndex + 1} 个视频`}
                                  >
                                    {downloadingMediaKey === `${event.id}:video:${videoIndex}`
                                      ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                                      : <Download className="size-4" aria-hidden="true" />}
                                    {downloadingMediaKey === `${event.id}:video:${videoIndex}` ? "准备中…" : "保存视频"}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {permission.canCreate && (
              <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <Plus className="size-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">添加观察记录</span>
                </div>
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="grid gap-2">
                    <Label className="text-xs">记录时间</Label>
                    <PreciseDateTimeInput
                      min={minDatetimeForDate(item.inDate)}
                      max={nowForRecord}
                      value={newRecord.date}
                      onChange={changeBioRecordDate}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label className="text-xs">照片</Label>
                    <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => { void uploadRecordPhotos(event.target.files); event.target.value = ""; }} />
                    <Button type="button" variant="outline" size="sm" disabled={recordMediaUploading || bioSaving} title="也可直接粘贴剪贴板中的图片" onClick={() => photoRef.current?.click()}>
                      <Camera className="size-4" /> 上传照片
                    </Button>
	                  </div>
	                  <div className="grid gap-2">
	                    <Label className="text-xs">视频</Label>
	                    <div className="flex items-center gap-2">
	                      <input ref={videoRef} type="file" accept={ORIGINAL_VIDEO_ACCEPT} multiple className="hidden" onChange={(event) => { void uploadRecordVideos(event.target.files); event.target.value = ""; }} />
	                      <Button type="button" variant="outline" size="sm" className="flex-1" disabled={recordMediaUploading || bioSaving} title="也可直接粘贴剪贴板中的视频" onClick={() => videoRef.current?.click()}>
	                        <Video className="size-4" /> 上传视频
	                      </Button>
	                    </div>
	                    {recordMediaUploading && <p className="text-xs text-muted-foreground">{recordMediaUploadStatus || "媒体上传中…"}</p>}
	                  </div>
	                </div>
                {newRecord.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {newRecord.photos.map((src, index) => (
                      <div key={index} className="relative size-14 overflow-hidden rounded border">
                        <MediaPreviewTrigger src={src} mediaType="image" title={`待保存照片 ${index + 1}`} className="size-full">
                          <ImageWithFallback src={src} alt={`待保存照片 ${index + 1}`} className="size-full object-cover" />
                        </MediaPreviewTrigger>
                        <button type="button" onClick={() => setNewRecord((prev) => ({ ...prev, photos: prev.photos.filter((_, idx) => idx !== index) }))} className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-red-500 text-[10px] text-white">×</button>
                      </div>
                    ))}
                  </div>
                )}
                {newRecord.videos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {newRecord.videos.map((src, index) => (
                      <div key={index} className="relative size-14 overflow-hidden rounded border">
                        <MediaPreviewTrigger src={src} mediaType="video" title={`待保存视频 ${index + 1}`} className="flex size-full items-center justify-center bg-muted" allowDownload={false}>
                          <Video className="size-6 text-muted-foreground" aria-hidden="true" />
                        </MediaPreviewTrigger>
                        <button type="button" onClick={() => setNewRecord((prev) => ({ ...prev, videos: prev.videos.filter((_, idx) => idx !== index) }))} className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-red-500 text-[10px] text-white">×</button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="grid gap-2">
                  <Label className="text-xs">记录内容</Label>
                  <Textarea rows={2} placeholder="填写观察内容、用药记录等..." value={newRecord.text} onChange={(event) => setNewRecord((prev) => ({ ...prev, text: event.target.value }))} />
                </div>
                <Button type="button" variant="outline" size="sm" onClick={addBioRecord} disabled={recordMediaUploading || bioSaving} className="self-end">
                  {recordMediaUploading || bioSaving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                  {recordMediaUploading ? (recordMediaUploadStatus || "媒体上传中…") : bioSaving ? "保存中…" : "添加此记录"}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="py-8 text-center text-sm text-muted-foreground">未找到该库存记录</div>
        )}

        <DialogFooter className="shrink-0 border-t pt-2">
          <div className="mr-auto flex items-center gap-2">
            {permission.canUpdate && item && (
              <Button variant="outline" disabled={recordMediaUploading || bioSaving} onClick={openMoveDialog}>
                <ArrowRightLeft className="mr-1 size-4" />
                签发移缸
              </Button>
            )}
            {canRegisterLoss && item && (
              <Button
                variant="outline"
                className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                disabled={recordMediaUploading || bioSaving}
                onClick={openLossDialog}
              >
                <AlertTriangle className="mr-1 size-4" />
                损耗
              </Button>
            )}
          </div>
          <Button variant="outline" disabled={recordMediaUploading || bioSaving} onClick={() => onOpenChange(false)}>关闭</Button>
          {permission.canUpdate && item && (
            <Button disabled={recordMediaUploading || bioSaving} onClick={saveBio}>
              {bioSaving ? "保存中…" : hasBioRecordDraftContent(newRecord) ? "保存状态和记录" : "保存状态"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={open && actionMode === "move"} onOpenChange={(nextOpen) => !nextOpen && !moveSaving && setActionMode("detail")}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="flex min-w-0 max-h-[90dvh] flex-col gap-3 overflow-hidden sm:max-w-[36rem]">
        <DialogHeader className="shrink-0">
          <DialogTitle>签发移缸</DialogTitle>
        </DialogHeader>
        {item && (
          <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto overscroll-contain px-1 py-1">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="font-medium">{product?.name ?? item.productId}</div>
              <div className="mt-1 text-xs text-muted-foreground">当前缸位：{subTankName(item.subTankId)}</div>
            </div>
            <TransferIssueFields issue={moveIssue} disabled={moveSaving} />
            <p className="text-xs leading-relaxed text-muted-foreground">签发后鱼只进入在途，暂停对外展示和新订单选鱼。到达后在目标缸签收，已有订单可直接出库。误签可签回原缸。</p>
            <div className="grid gap-2">
              <Label>移缸备注</Label>
              <Textarea
                rows={2}
                value={moveNotes}
                disabled={moveSaving}
                onChange={(event) => setMoveNotes(event.target.value)}
                placeholder="选填，如隔离、配对、调整密度等"
              />
              <p className="text-xs text-muted-foreground">备注会显示在全场地在途列表，请勿填写客户、订单或金额等敏感信息。</p>
            </div>
          </div>
        )}
        <DialogFooter className="shrink-0 border-t pt-3">
          <Button variant="outline" onClick={() => setActionMode("detail")} disabled={moveSaving}>取消</Button>
          <Button onClick={submitMove} disabled={moveSaving || !!moveIssue.issueError}>{moveSaving ? "签发中…" : moveIssue.cross && moveIssue.draft.busy ? "照片上传中…" : moveIssue.cross ? "确认签发并出单" : "确认签发"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={open && actionMode === "loss"} onOpenChange={(nextOpen) => !nextOpen && setActionMode("detail")}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>登记损耗</DialogTitle>
        </DialogHeader>
        {item && (
          <div className="grid gap-4 py-2">
            <div className="rounded-lg border border-red-100 bg-red-50/70 p-3 text-sm text-red-800">
              损耗后该鱼会从缸位视图和可售库存中移除，但原始库存记录、损耗凭证和时间轴记录会保留。
            </div>
            {order && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                这条鱼已关联销售订单「{order.orderNo}」。确认损耗后会在订单商品上标记「损耗」，该商品不可发货；请到订单详情中移除该商品，需要退款时在订单详情登记。
              </div>
            )}
            <div className="rounded-lg border p-3 text-sm">
              <div className="font-medium">{product?.name ?? item.productId}</div>
              <div className="mt-1 text-xs text-muted-foreground">当前缸位：{subTankName(item.subTankId)}</div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>损耗日期<span className="ml-0.5 text-red-500">*</span></Label>
                <Input
                  type="date"
                  min={item.inDate}
                  max={today}
                  value={lossDate}
                  onChange={(event) => changeLossDate(event.target.value)}
                />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>损耗原因</Label>
              <Textarea
                rows={3}
                value={lossReason}
                onChange={(event) => setLossReason(event.target.value)}
                placeholder="选填，如死亡原因、发现时间、处理方式等"
              />
            </div>
            <div className="grid gap-2">
              <Label>照片凭证<span className="ml-0.5 text-red-500">*</span></Label>
              <input
                ref={lossPhotoRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                  handleLossProofUpload(event.target.files);
                  event.target.value = "";
                }}
              />
              <div className="flex flex-wrap gap-2">
                {lossProof.map((src, index) => (
                  <div key={index} className="relative size-16 overflow-hidden rounded border">
                    <MediaPreviewTrigger src={src} mediaType="image" title={`损耗凭证 ${index + 1}`} className="size-full">
                      <ImageWithFallback src={src} alt={`损耗凭证 ${index + 1}`} className="size-full object-cover" />
                    </MediaPreviewTrigger>
                    <button
                      type="button"
                      onClick={() => setLossProof((prev) => prev.filter((_, idx) => idx !== index))}
                      className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-red-500 text-[10px] text-white"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => lossPhotoRef.current?.click()}
                  className="flex size-16 items-center justify-center rounded border border-dashed text-muted-foreground hover:bg-muted"
                >
                  <Camera className="size-5" />
                </button>
              </div>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setActionMode("detail")} disabled={lossSaving}>取消</Button>
          <Button variant="destructive" onClick={submitLoss} disabled={lossSaving}>{lossSaving ? "保存中…" : "确认损耗"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

// ─── ItemsWithShipments ───────────────────────────────────────────────────────

function ItemsWithShipments({
  order, orderShipments, shippedItemIds, getProduct, getStockItem, subTankName, onShipmentAction, onEditShipmentFee, onCancelShipment, onCorrectFulfillment, onViewPickingSlip, pendingPicks, onReturnItem, canReturnItem, flat = false,
}: {
  order: Order;
  orderShipments: Shipment[];
  shippedItemIds: Set<string>;
  getProduct: (id: string) => Product | undefined;
  getStockItem: (id: string) => StockItem | undefined;
  subTankName: (id: string) => string;
  onShipmentAction?: (shipment: Shipment) => void;
  onEditShipmentFee?: (shipment: Shipment) => void;
  onCancelShipment?: (shipment: Shipment) => void;
  onCorrectFulfillment?: (shipment: Shipment) => void;
  onViewPickingSlip?: (shipment: Shipment) => void;
  pendingPicks?: Shipment[];
  onReturnItem?: (item: OrderItem) => void;
  canReturnItem?: boolean;
  flat?: boolean;
}) {
  const { state } = useStore();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [proofShipment, setProofShipment] = useState<{ shipment: Shipment; number: number } | null>(null);

  const replacementSide = (replacement: ShipmentDamageReplacement, side: "original" | "replacement") => {
    const stockItemId = side === "original" ? replacement.originalStockItemId : replacement.replacementStockItemId;
    const stock = getStockItem(stockItemId);
    const snapshotProductId = side === "original" ? replacement.originalProductId : replacement.replacementProductId;
    const product = getProduct(stock?.productId || snapshotProductId || "");
    const productName = side === "original" ? replacement.originalProductName : replacement.replacementProductName;
    const fishCode = side === "original" ? replacement.originalFishCode : replacement.replacementFishCode;
    const tankName = side === "original" ? replacement.originalTankName : replacement.replacementTankName;
    return {
      stockItemId,
      productName: productName || product?.name || "未知商品",
      fishCode: fishCode || stock?.code || "无编号",
      tankName: tankName || (stock ? subTankName(stock.subTankId) : "未知缸位"),
    };
  };

  const renderItemRow = (item: OrderItem, idx: number, options?: { shipment: Shipment }) => {
    const p = getProduct(item.productId);
    const s = getStockItem(item.stockItemId);
    const isLost = !!s?.lost;
    const inventoryRemoved = Boolean(item.inventoryRemovedAt);
    const isUnshipped = !inventoryRemoved && !shippedItemIds.has(item.stockItemId);
    const damageLabel = itemDamageLabel(item.stockItemId, options?.shipment ? [options.shipment] : orderShipments);
    const minReturnPrice = orderItemMinReturnPrice(item, p);
    const minReturnPriceExempt = isMinimumReturnPriceExempt(item, s);
    return (
      <tr
        key={item.stockItemId ?? idx}
        className={`group border-t transition-colors ${inventoryRemoved ? "bg-slate-50/70" : "cursor-pointer hover:bg-muted/20"} ${isLost ? "bg-red-50/40" : ""}`}
        onClick={() => {
          if (!inventoryRemoved) setDetailId(item.stockItemId);
        }}
      >
        <td className="px-4 py-2.5">
          <div className="flex items-center gap-2">
            <div className="relative size-8 rounded overflow-hidden border bg-muted shrink-0">
              {p?.imageUrl
                ? <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
                : <div className="size-full flex items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
              {isLost && <LostItemOverlay compact />}
            </div>
            <div>
              <div className="text-sm">
                {p?.name ?? "—"}
                {(s?.code || item.fishCode) && <span className="order-mobile-only ml-2 text-muted-foreground">#{s?.code || item.fishCode}</span>}
                {isLost && <span className="ml-2 text-xs text-red-700 bg-red-100 px-1 py-0.5 rounded">已损耗，需退商品</span>}
                {damageLabel && <span className="ml-2 text-xs text-amber-800 bg-amber-50 px-1 py-0.5 rounded">{damageLabel}</span>}
                {inventoryRemoved && <span className="ml-2 rounded bg-slate-200 px-1 py-0.5 text-xs text-slate-700">库存记录已删除</span>}
              </div>
              {p?.size && <div className="text-xs text-muted-foreground">{p.size}{p.origin ? ` · ${p.origin}` : ""}</div>}
            </div>
          </div>
        </td>
        <td className="px-4 py-2.5 text-sm text-muted-foreground">
          {inventoryRemoved ? "已从库存移除" : s?.tankTransfer?.status === "in_transit" ? "移缸在途" : s?.tankTransfer?.status === "dispatched"
            ? `在途直接出库 · ${s.tankTransfer.dispatchSiteName || s.tankTransfer.dispatchSiteId || "—"}` : s ? subTankName(s.subTankId) : "—"}
          {item.saleSiteId && item.saleSiteId !== stockLocationSnapshot(s, state.tankGroups)?.siteId && (
            <div className="text-xs">成交场地 {siteName(state, item.saleSiteId)}</div>
          )}
        </td>
        <td className="px-4 py-2.5 text-sm text-right">¥{item.price.toFixed(2)}</td>
        <td className="px-4 py-2.5 text-sm text-right">
          {minReturnPriceExempt ? (
            <div>
              <div className="font-medium text-rose-700">疾病价豁免</div>
              <div className="text-xs text-muted-foreground">原 ¥{minReturnPrice.toFixed(2)}</div>
            </div>
          ) : `¥${minReturnPrice.toFixed(2)}`}
        </td>
        <td className="px-3 py-2.5 text-right">
          {!inventoryRemoved && <button type="button" className="order-mobile-only mo-fish-link"
            onClick={event => { event.stopPropagation(); setDetailId(item.stockItemId); }}>
            查看鱼只<ChevronRight aria-hidden="true" className="size-4" />
          </button>}
          {isUnshipped && canReturnItem ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={isLost ? "h-7 px-2 text-xs text-red-600 border-red-200 hover:bg-red-50" : "h-7 px-2 text-xs"}
              onClick={(event) => {
                event.stopPropagation();
                onReturnItem?.(item);
              }}
            >
              <span className="order-hover-detail">退</span><span className="order-mobile-only">退商品</span>
            </Button>
          ) : !inventoryRemoved ? (
            <span className="order-hover-detail text-xs text-sky-600 opacity-0 group-hover:opacity-100 transition-opacity">详情 ›</span>
          ) : (
            <span className="text-xs text-muted-foreground">历史保留</span>
          )}
        </td>
      </tr>
    );
  };

  const unshippedOrderItems = order.items.filter((i) =>
    !i.inventoryRemovedAt && !shippedItemIds.has(i.stockItemId)
  );
  const inventoryRemovedItems = order.items.filter((i) => Boolean(i.inventoryRemovedAt));

  const colHeader = (
    <thead>
      <tr className="border-t bg-muted/10">
        <th className="text-left px-4 py-2 text-xs text-muted-foreground font-medium">商品</th>
        <th className="text-left px-4 py-2 text-xs text-muted-foreground font-medium">缸位</th>
        <th className="text-right px-4 py-2 text-xs text-muted-foreground font-medium">售价</th>
        <th className="text-right px-4 py-2 text-xs text-muted-foreground font-medium">最低回厂价</th>
        <th className="w-12 px-3 py-2" />
      </tr>
    </thead>
  );

  return (
    <>
      {flat ? <table className="order-item-table w-full">{colHeader}<tbody>{order.items.map((item, index) => renderItemRow(item, index))}</tbody></table> : <>
      {orderShipments.map((sh, si) => {
        const shItems = order.items.filter((i) => (sh.itemStockIds ?? []).includes(i.stockItemId));
        const packingProofs = shipmentPackingProofs(sh);
        const damageReplacements = sh.damageResolution === "reship" ? (sh.damageReplacements ?? []) : [];
        return (
          <div key={sh.id}>
            <ShipmentWorkflowHeader order={order} shipment={sh} number={si + 1} itemCount={sh.itemStockIds?.length ?? shItems.length}
              statusBadge={<ShipmentStatusBadge shipment={sh} />}
              onProgress={onShipmentAction ? () => onShipmentAction(sh) : undefined}
              onEditFee={onEditShipmentFee && canEditShipmentActualShippingFee(sh, orderShippingFeeMode(order), order.status) ? () => onEditShipmentFee(sh) : undefined}
              onViewProof={packingProofs.length || sh.packingVideos?.length ? () => setProofShipment({ shipment: sh, number: si + 1 }) : undefined}
              onViewPickingSlip={onViewPickingSlip && !(pendingPicks?.length === 1 && pendingPicks[0].id === sh.id)
                ? () => onViewPickingSlip(sh) : undefined}
              pickingLabel={sh.status === "outbound" ? "本批出库单" : "历史出库单"}
              onCorrect={onCorrectFulfillment && sh.status !== "preparing" ? () => onCorrectFulfillment(sh) : undefined}
              onCancel={onCancelShipment && ["outbound", "shipped"].includes(sh.status) ? () => onCancelShipment(sh) : undefined}
            />
            <ShipmentFulfillmentRecord shipment={sh} />
            {damageReplacements.length > 0 && (
              <div className="border-t border-sky-100 bg-sky-50/40 px-4 py-3">
                <div className="mb-2 text-xs font-semibold text-sky-800">补发对应关系（{damageReplacements.length} 条）</div>
                <div className="grid gap-2">
                  {damageReplacements.map((replacement) => {
                    const original = replacementSide(replacement, "original");
                    const reship = replacementSide(replacement, "replacement");
                    return (
                      <div key={`${original.stockItemId}-${reship.stockItemId}`} className="grid items-center gap-2 rounded-md border border-sky-100 bg-white px-3 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-red-700">原报损：{original.productName} · {original.fishCode}</div>
                          <div className="truncate text-xs text-muted-foreground">{original.tankName}</div>
                        </div>
                        <ArrowRightLeft className="size-4 shrink-0 text-sky-600" />
                        <button
                          type="button"
                          className="min-w-0 text-left hover:text-sky-700"
                          onClick={() => setDetailId(reship.stockItemId)}
                        >
                          <div className="truncate font-medium text-emerald-700">补发：{reship.productName} · {reship.fishCode}</div>
                          <div className="truncate text-xs text-muted-foreground">{reship.tankName} · 点击查看详情</div>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {(shItems.length > 0 || damageReplacements.length === 0) && (
              <table className="order-item-table w-full">
                {colHeader}
                <tbody>
                  {shItems.map((item, idx) => renderItemRow(item, idx, { shipment: sh }))}
                  {shItems.length === 0 && (
                    <tr className="border-t"><td colSpan={6} className="px-4 py-3 text-center text-xs text-muted-foreground">—</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        );
      })}

      {/* Unshipped items */}
      {unshippedOrderItems.length > 0 && (
        <div>
          <div className="px-4 py-2 flex items-center gap-2 text-xs font-medium border-t bg-amber-50/50 text-amber-800">
            {isPickupOrderSource(order.source)
              ? <MapPin className="size-3.5 shrink-0 opacity-60" />
              : <Plus className="size-3.5 shrink-0 opacity-60" />}
            {isPickupOrderSource(order.source) ? "待自提" : "待发货"}（{unshippedOrderItems.length} 件）
          </div>
          <table className="order-item-table w-full">
            {colHeader}
            <tbody>
              {unshippedOrderItems.map((item, idx) => renderItemRow(item, idx))}
            </tbody>
          </table>
        </div>
      )}

      {inventoryRemovedItems.length > 0 && (
        <div>
          <div className="flex items-center gap-2 border-t bg-slate-100/70 px-4 py-2 text-xs font-medium text-slate-700">
            库存记录已删除（{inventoryRemovedItems.length} 件，订单历史保留）
          </div>
          <table className="order-item-table w-full">
            {colHeader}
            <tbody>
              {inventoryRemovedItems.map((item, idx) => renderItemRow(item, idx))}
            </tbody>
          </table>
        </div>
      )}

      {order.items.length === 0 && (
        <div className="px-4 py-6 text-center text-sm text-muted-foreground">暂无商品</div>
      )}

      </>}
      <StockItemDetailDialog
        stockItemId={detailId}
        stockItem={detailId ? getStockItem(detailId) : undefined}
        currentTankName={detailId && getStockItem(detailId) ? subTankName(getStockItem(detailId)!.subTankId) : "缸位暂不可见"}
        open={!!detailId}
        onOpenChange={(o) => { if (!o) setDetailId(null); }}
      />
      <ShipmentProofDialog
        shipment={proofShipment?.shipment ?? null}
        orderNo={order.orderNo}
        shipmentNumber={proofShipment?.number}
        open={!!proofShipment}
        onOpenChange={(nextOpen) => { if (!nextOpen) setProofShipment(null); }}
      />
    </>
  );
}

// ─── OrderDetailDialog ────────────────────────────────────────────────────────

type EditForm = {
  customerId: string; date: string; source: string; platformOrderNo: string; paymentMethodId: string; paymentChannel: PaymentChannel | ""; shippingAddress: string; plannedShipDate: string; contactPersonnelId: string; contactPerson: string; notes: string;
  shippingFeeMode: ShippingFeeMode; shippingSettlementTiming?: ShippingSettlementTiming; shippingFee: number; packagingFee: number; discount: number;
  items: OrderPickerItem[];
  expectedSource: string;
  expectedIsWholesaleOrder: boolean;
  expectedWholesaleOrderUpdatedAt: string;
  expectedContactPersonnelId: string;
  expectedOwnerAssignmentRequestId: string;
  ownerSelectionChanged: boolean;
};

type ReshipReplacement = {
  originalStockItemId: string;
  replacementStockItemId: string;
};

type DamageResult =
  | { resolution: "refund"; refundAmount: number; damagedItemStockIds: string[]; notes: string; proof: string[] }
  | { resolution: "reship"; notes: string; replacements: ReshipReplacement[]; expectedStockLocations: ExpectedStockLocations };

function OrderDetailDialog({
  order, open, onOpenChange, allStock, allTankGroups, initialTab = "info", showCompletionChecks, onFollowupSaved,
}: {
  order: Order | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  allStock?: StockItem[];
  allTankGroups?: TankGroup[];
  initialTab?: OrderDetailTab;
  showCompletionChecks?: boolean;
  onFollowupSaved?: () => void;
}) {
  const { state, setState, saveStateTransform } = useStore();
  const permission = usePermission("orders");
  const businessOwner = canManageOrderBusiness(state.user, state.personnel ?? [], order);
  const canUpdateBusiness = permission.canUpdate && businessOwner;
  const requireBusinessUpdate = () => {
    if (!permission.requirePermission("update")) return false;
    if (businessOwner) return true;
    toast.error("只有当前订单负责人或管理员可以修改此订单");
    return false;
  };
  const businessContextKey = orderBusinessContext(state.user, order, canUpdateBusiness, captureNewCustomerSession()?.key);
  const businessContextRef = useRef(businessContextKey); businessContextRef.current = businessContextKey;
  const today = todayDateString();
  const accessibleStock = allStock ?? state.stock;
  const accessibleTankGroups = allTankGroups ?? state.tankGroups;
  const getAccessibleStockItem = (id: string) => accessibleStock.find((item) => item.id === id);

  const [editMode, setEditMode] = useState(false);
  const [detailTab, setDetailTab] = useState("info");
  // Load payment details only on the first visit. Once opened, keep the
  // cashier mounted so changing tabs does not erase an unfinished receipt.
  const [cashierContext, setCashierContext] = useState("");
  useEffect(() => {
    if (!open) setCashierContext("");
    else if (detailTab === "cashier") setCashierContext(businessContextKey);
  }, [open, detailTab, businessContextKey]);
  const mobileLayout = useIsMobile();
  const detailScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && detailScroll.current) detailScroll.current.scrollTop = 0;
  }, [open, order?.id, detailTab, editMode]);
  const [careSummary, setCareSummary] = useState<{ context: string; ids: Set<string> } | null>(null);
  useEffect(() => { setDetailTab(initialTab); }, [order?.id, open, initialTab]);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const editSaveLock = useRef(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shipDialogOpen, setShipDialogOpen] = useState(false);
  const [pickingTarget, setPickingTarget] = useState<{ orderId: string; shipmentId?: string } | null>(null);
  useEffect(() => { setPickingTarget(null); }, [businessContextKey, open]);
  const [orderTransferSnapshot, setOrderTransferSnapshot] = useState<{ orderId: string; viewerKey: string; items: StockTransferListItem[] } | null>(null);
  const [orderTransfersLoading, setOrderTransfersLoading] = useState(false);
  const [orderTransfersError, setOrderTransfersError] = useState("");
  const [orderTransfersRevision, setOrderTransfersRevision] = useState(0);
  const orderTransferViewerKey = JSON.stringify([state.user?.username, state.user?.role, state.user?.visibleSiteIds]);
  const orderTransferItems = orderTransferSnapshot?.orderId === order?.id && orderTransferSnapshot?.viewerKey === orderTransferViewerKey
    ? orderTransferSnapshot.items : [];
  const getOrderStockTransfer = (stockItemId: string): StockTankTransfer | undefined => {
    const stock = getAccessibleStockItem(stockItemId);
    if (stock) return stock.tankTransfer;
    const transfer = orderTransferItems.find((item) => item.stockItemId === stockItemId);
    return transfer ? {
      id: transfer.transferId, status: "in_transit", issuedAt: transfer.issuedAt, issuedBy: transfer.issuedBy,
      plannedSiteId: transfer.plannedSiteId, plannedSiteName: transfer.plannedSiteName, slipNo: transfer.slipNo,
      fromSiteId: transfer.fromSiteId, fromSubTankId: transfer.fromSubTankId, fromTankName: transfer.fromTankName, notes: transfer.notes,
    } : undefined;
  };
  useEffect(() => {
    if (!open || !order?.id || !permission.canUpdate) return;
    const controller = new AbortController();
    setOrderTransfersLoading(true);
    setOrderTransfersError("");
    const requestedOrderId = order.id;
    void fetch(`/api/orders/transfer-items?orderId=${encodeURIComponent(requestedOrderId)}`, {
      headers: authJsonHeaders(), signal: controller.signal, cache: "no-store",
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || data.ok !== true || !Array.isArray(data.items)) throw new Error(data.error || "订单在途鱼加载失败");
      if (!controller.signal.aborted) setOrderTransferSnapshot({ orderId: requestedOrderId, viewerKey: orderTransferViewerKey, items: data.items });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setOrderTransferSnapshot(null);
        setOrderTransfersError(error instanceof Error ? error.message : "订单在途鱼加载失败");
      }
    }).finally(() => { if (!controller.signal.aborted) setOrderTransfersLoading(false); });
    return () => controller.abort();
  }, [open, order?.id, orderTransferViewerKey, permission.canUpdate, orderTransfersRevision]);
  useEffect(() => {
    if (!open) return;
    const refresh = () => setOrderTransfersRevision((value) => value + 1);
    window.addEventListener("fishroom-stock-transfers-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("fishroom-stock-transfers-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open]);
  const [shipmentAction, setShipmentAction] = useState<Shipment | null>(null);
  const [shipmentActionMode, setShipmentActionMode] = useState<"fulfillment" | "fee">("fulfillment");
  const openShipmentProgress = (shipment: Shipment) => { setShipmentActionMode("fulfillment"); setShipmentAction(shipment); };
  const openShipmentFee = (shipment: Shipment) => { setShipmentActionMode("fee"); setShipmentAction(shipment); };
  const [cancelShipmentTarget, setCancelShipmentTarget] = useState<Shipment | null>(null);
  const [fulfillmentCorrectionTarget, setFulfillmentCorrectionTarget] = useState<Shipment | null>(null);
  const cancelShipmentContextKey = businessContextKey;
  useEffect(() => { setCancelShipmentTarget(null); }, [cancelShipmentContextKey]);
  useEffect(() => { setFulfillmentCorrectionTarget(null); }, [cancelShipmentContextKey, open]);
  const [shipmentConfirmSaving, setShipmentConfirmSaving] = useState(false);
  const deliveryLock = useRef(false);
  const shipmentFeeRequestSequence = useRef(0);
  const shipmentListRef = useRef(state.shipments);
  const [damageShipment, setDamageShipment] = useState<Shipment | null>(null);
  const [returnItem, setReturnItem] = useState<OrderItem | null>(null);
  const [returnSaving, setReturnSaving] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundSaving, setRefundSaving] = useState(false);
  const refundSaveLock = useRef(false);
  const [completionSaving, setCompletionSaving] = useState(false);
  const completionSaveLock = useRef(false);
  const refundContextKey = businessContextKey;
  const refundContextRef = useRef(refundContextKey);
  refundContextRef.current = refundContextKey;
  useEffect(() => { setRefundOpen(false); setRefundSaving(false); setCompletionSaving(false); }, [refundContextKey]);
  useEffect(() => {
    setEditMode(false); setEditForm(null); setPickerOpen(false); setEditSaving(false);
    setReturnItem(null); setReturnSaving(false); setDamageShipment(null);
    setRefundOpen(false); setCancelShipmentTarget(null);
  }, [businessContextKey]);
  const personnel = state.personnel ?? [];
  const defaultContactPersonnel = getDefaultContactPersonnel(personnel, state.user?.username);
  const editingCustomerId = editForm && isPlatformOrderSource(editForm.source)
    ? order?.customerId || editForm.customerId : editForm?.customerId || "";
  const ownerLocked = Boolean(order?.customerId || editingCustomerId);
  const changingCustomer = Boolean(editMode && editingCustomerId && editingCustomerId !== order?.customerId);
  const originalOwner = resolveOrderContactPersonnel(personnel, order || {});
  const originalOwnerId = order?.contactPersonnelId || originalOwner?.id;
  const checkEditMembership = Boolean(editMode && editingCustomerId && editForm && (
    (order?.source === "批发") !== (editForm.source === "批发") || (changingCustomer && editForm.source === "批发")
  ));
  const editService = useOrderCustomerService(open && (changingCustomer || checkEditMembership) ? editingCustomerId : "", businessContextKey, {
    orderSource: editForm?.source,
    customerType: editingCustomerId ? state.customers?.find(row => row.id === editingCustomerId)?.customerType : undefined,
  });
  const editOwnerBlock = changingCustomer ? customerServiceBlock(editService, "link", originalOwnerId) : "";
  const editBlock = editOwnerBlock || (checkEditMembership ? orderMembershipBlock(editService, editForm?.source === "批发") : "");
  const ownerCandidates = useOrderOwnerCandidates(order?.siteId, state.user, open && editMode && !ownerLocked, personnel, originalOwnerId);
  const editContactOptions = ownerCandidates.options;
  const availablePaymentMethods = configuredPaymentMethods(state.systemSettings);
  const editPaymentOptions = useMemo(() => {
    if (!editForm) return [];
    const options = paymentMethodsForOrderSource(availablePaymentMethods, editForm.source);
    if (!order || editForm.source !== order.source || !order.paymentChannel || !String(order.paymentAccount ?? "").trim()) {
      return options;
    }
    const snapshotId = order.paymentMethodId || historicalOrderPaymentMethodId(order.id);
    const snapshot: PaymentMethodSetting = {
      id: snapshotId,
      name: order.paymentMethodName || paymentChannelLabel(order.paymentChannel),
      channel: order.paymentChannel,
      account: String(order.paymentAccount).trim(),
      enabled: options.some((method) => method.id === snapshotId),
    };
    const existingIndex = options.findIndex((method) => method.id === snapshotId);
    if (existingIndex < 0) return [snapshot, ...options];
    return options.map((method, index) => index === existingIndex ? snapshot : method);
  }, [availablePaymentMethods, editForm, order]);
  const editPaymentMethod = editPaymentOptions.find((method) => method.id === editForm?.paymentMethodId);
  const editPaymentAccount = editPaymentMethod?.account ?? "";

  useEffect(() => {
    shipmentListRef.current = state.shipments;
  }, [state.shipments]);

  useEffect(() => {
    if (!open) {
      shipmentFeeRequestSequence.current += 1;
      setEditMode(false);
      setEditForm(null);
      setShipDialogOpen(false);
      setShipmentAction(null);
      setCancelShipmentTarget(null);
      setShipmentConfirmSaving(false);
      setDamageShipment(null);
      setReturnItem(null);
      setReturnSaving(false);
      setRefundOpen(false);
      setRefundSaving(false);
    }
  }, [open]);

  const enterEdit = () => {
    if (!order || !requireBusinessUpdate()) return;
    if (order.status === "completed") return toast.error("已完成订单不能再编辑");
    const sourceMethods = paymentMethodsForOrderSource(availablePaymentMethods, order.source);
    const configuredOrderMethod = order.paymentMethodId
      ? sourceMethods.find((method) => method.id === order.paymentMethodId)
      : sourceMethods.find((method) => method.channel === order.paymentChannel);
    const paymentMethodId = String(order.paymentAccount ?? "").trim() && order.paymentChannel
      ? order.paymentMethodId || historicalOrderPaymentMethodId(order.id)
      : configuredOrderMethod?.id ?? (sourceMethods.length === 1 ? sourceMethods[0].id : "");
    const paymentChannel = order.paymentChannel ?? configuredOrderMethod?.channel ?? "";
    const resolvedContactPersonnel = resolveOrderContactPersonnel(personnel, order)
      ?? (!normalizedContactReference(order.contactPersonnelId) && !normalizedContactReference(order.contactPerson)
        ? defaultContactPersonnel
        : undefined);
    setEditForm({
      customerId: order.customerId, date: order.date, plannedShipDate: order.plannedShipDate ?? "",
      source: order.source ?? "",
      expectedSource: order.source ?? "",
      expectedIsWholesaleOrder: order.isWholesaleOrder === true,
      expectedWholesaleOrderUpdatedAt: order.wholesaleOrderUpdatedAt ?? "",
      platformOrderNo: platformOrderNoForOrder(order),
      paymentMethodId,
      paymentChannel,
      shippingAddress: order.shippingAddress ?? "",
      contactPersonnelId: resolvedContactPersonnel?.id ?? "",
      contactPerson: resolvedContactPersonnel?.name ?? order.contactPerson ?? "",
      expectedContactPersonnelId: String(order.contactPersonnelId || ""),
      expectedOwnerAssignmentRequestId: String(order.ownerAssignment?.requestId || ""),
      ownerSelectionChanged: false,
      notes: order.notes ?? "",
      shippingFeeMode: orderShippingFeeMode(order), shippingSettlementTiming: order.shippingSettlementTiming || (order.shippingSettlementVersion === 1 ? "after_shipping" : undefined), shippingFee: order.shippingFee ?? 0, packagingFee: order.packagingFee ?? 0, discount: Number(((order.discount ?? 0) - (order.voucher?.amount ?? 0)).toFixed(2)),
      items: order.items.map((i) => ({
        stockItemId: i.stockItemId,
        productId: i.productId,
        price: i.price,
        minReturnPrice: orderItemMinReturnPrice(
          i,
          state.products.find((product) => product.id === i.productId)
        ),
        ...(isMinimumReturnPriceExempt(
          i,
          getAccessibleStockItem(i.stockItemId)
        ) ? {
          minReturnPriceExempt: true,
          minReturnPriceExemptReason: "sick" as const,
        } : {}),
        commissionRate: 0,
      })),
    });
    setDetailTab("info");
    setEditMode(true);
  };

  const cancelEdit = () => { setEditMode(false); setEditForm(null); };

  const saveEdit = async () => {
    if (!order || !editForm || editSaveLock.current) return;
    if (!requireBusinessUpdate()) return;
    if (order.status === "completed") return toast.error("已完成订单不能再编辑");
    if (editForm.date > today) return toast.error("下单日期不能晚于今天");
    if (!editForm.source.trim()) return toast.error("请选择订单来源");
    if (!isPlatformOrderSource(editForm.source) && !editForm.customerId) return toast.error("请选择客户");
    if (isPlatformOrderSource(editForm.source) && !editForm.platformOrderNo.trim()) {
      return toast.error(`请填写${platformOrderNoLabel(editForm.source)}`);
    }
    if (order.orderFormSchemaVersion !== 4 && (!editForm.paymentMethodId || !editPaymentMethod)) return toast.error("请选择付款方式");
    if (order.orderFormSchemaVersion !== 4 && !editPaymentAccount) return toast.error("该付款方式未配置收款账户，请联系管理员处理");
    if (editBlock) return toast.error(editBlock);
    const selectedContactPersonnel = ownerLocked ? undefined : editContactOptions.find((person) => person.id === editForm.contactPersonnelId);
    if (!ownerLocked && editForm.ownerSelectionChanged && !selectedContactPersonnel) return toast.error("请选择订单负责人");
    if (editForm.discount < 0 || !Number.isFinite(editForm.discount)) return toast.error("请填写有效的折扣金额");
    if (displayAmountDue < 0) return toast.error("折扣过大，订单应收不能为负数");
    if (displayGoodsNetTotal <= displayMinimumReturnTotal)
      return toast.error(`商品折后金额必须高于最低回厂价合计 ¥${displayMinimumReturnTotal.toFixed(2)}`);
    if (!isPickupOrderSource(editForm.source) && !editForm.plannedShipDate) return toast.error("请选择预计发货日期");
    if (editForm.plannedShipDate && editForm.plannedShipDate < editForm.date)
      return toast.error("预计发货日期不能早于下单日期");
    const ownerChanged = !ownerLocked && editForm.ownerSelectionChanged && selectedContactPersonnel?.id !== editForm.expectedContactPersonnelId;
    const ownerHint = ownerChanged ? `负责人转交给${selectedContactPersonnel!.name}需要对方确认，确认前仍由${order.contactPerson || "当前负责人"}负责。` : "";
    if (!confirmWrite("修改", `将保存订单「${order.orderNo}」的修改。${ownerHint}`)) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, state.user)) return toast.error("登录状态已变化，请重新登录。");
    editSaveLock.current = true; setEditSaving(true);
    const requestContext = businessContextKey;
    let pendingOwner = "";
    try {
      const result = await postOrderApi("orders/update", {
        orderFormSchemaVersion: order.orderFormSchemaVersion === 4 ? 4 : 3,
        orderId: order.id,
        customerId: isPlatformOrderSource(editForm.source) ? (order.customerId || editForm.customerId) : editForm.customerId,
        ...(changingCustomer ? { expectedServiceOwnerId: editService.owner?.ownerId ?? "" } : {}),
        date: editForm.date,
        source: editForm.source.trim(),
        expectedSource: editForm.expectedSource,
        expectedIsWholesaleOrder: editForm.expectedIsWholesaleOrder,
        expectedWholesaleOrderUpdatedAt: editForm.expectedWholesaleOrderUpdatedAt,
        platformOrderNo: isPlatformOrderSource(editForm.source) ? editForm.platformOrderNo.trim() : "",
        douyinOrderNo: editForm.source === "平台下单" ? editForm.platformOrderNo.trim() : "",
        ...(order.orderFormSchemaVersion === 4 ? {} : {
          paymentMethodId: editForm.paymentMethodId === historicalOrderPaymentMethodId(order.id) ? "" : editForm.paymentMethodId,
          paymentChannel: editPaymentMethod?.channel,
        }),
        shippingAddress: isAddressOrderSource(editForm.source) ? editForm.shippingAddress.trim() : "",
        plannedShipDate: isPickupOrderSource(editForm.source) ? "" : editForm.plannedShipDate,
        ...(editForm.ownerSelectionChanged && selectedContactPersonnel ? {
          contactPersonnelId: selectedContactPersonnel.id,
          contactPerson: selectedContactPersonnel.name.trim(),
        } : {}),
        expectedContactPersonnelId: editForm.expectedContactPersonnelId,
        expectedOwnerAssignmentRequestId: editForm.expectedOwnerAssignmentRequestId,
        notes: editForm.notes,
        shippingFeeMode: isPickupOrderSource(editForm.source) ? "collect" : editForm.shippingFeeMode,
        shippingFee: isPickupOrderSource(editForm.source) || (editForm.shippingFeeMode === "prepaid" && editForm.shippingSettlementTiming === "after_shipping") ? 0 : editForm.shippingFee,
        ...(!isPickupOrderSource(editForm.source) && editForm.shippingFeeMode === "prepaid" && editForm.shippingSettlementTiming ? { shippingSettlementTiming: editForm.shippingSettlementTiming } : {}),
        discount: displayDiscount,
        items: editForm.items.map((item) => ({
          ...item,
          minReturnPrice: normalizeMinReturnPrice(item.minReturnPrice),
          commissionRate: 0,
        })),
        operator: state.user?.username ?? "system",
      }, state);
      if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) return;
      applyOrderApiResult(setState, result, { session: session!, shouldApply: () => businessContextRef.current === requestContext });
      pendingOwner = !ownerLocked && result.order?.ownerAssignment?.status === "pending" ? result.order.ownerAssignment.toName : "";
    } catch (error) {
      if ((changingCustomer || checkEditMembership) && error instanceof OrderApiError && [403, 409].includes(error.status)) editService.retry();
      if (isNewCustomerSessionCurrent(session)) toast.error(error instanceof Error ? error.message : "保存失败，请重试");
      return;
    } finally {
      editSaveLock.current = false; setEditSaving(false);
    }
    setEditMode(false); setEditForm(null);
    toast.success(pendingOwner ? `订单已保存，等待${pendingOwner}确认接手；当前负责人不变` : "订单已更新");
  };

  const addPickerItems = (items: OrderPickerItem[]) => {
    if (!editForm) return;
    const existingIds = new Set(editForm.items.map((i) => i.stockItemId));
    setEditForm((f) => f ? {
      ...f,
      items: [
        ...f.items,
        ...items
          .filter((i) => !existingIds.has(i.stockItemId))
          .map((i) => ({ ...i })),
      ],
    } : f);
  };
  const changeEditOrderDate = (newDate: string) => {
    if (newDate && newDate > today) {
      toast.error("下单日期不能晚于今天");
      return;
    }
    setEditForm((f) => {
      if (!f) return f;
      return {
        ...f,
        date: newDate,
        plannedShipDate: f.plannedShipDate && f.plannedShipDate < newDate ? "" : f.plannedShipDate,
        items: f.items,
      };
    });
  };
  const changeEditPlannedShipDate = (newDate: string) => {
    if (editForm?.date && newDate && newDate < editForm.date) {
      toast.error("预计发货日期不能早于下单日期");
      return;
    }
    setEditForm((f) => f ? { ...f, plannedShipDate: newDate } : f);
  };
  const changeEditSource = (nextSource: string) => {
    setEditForm((form) => {
      if (!form) return form;
      const nextPaymentMethods = paymentMethodsForOrderSource(availablePaymentMethods, nextSource);
      const selectedPaymentMethod = nextPaymentMethods.find((method) => method.id === form.paymentMethodId) ??
        (nextPaymentMethods.length === 1 ? nextPaymentMethods[0] : undefined);
      return {
        ...form,
        source: nextSource,
        customerId: form.customerId || (isPlatformOrderSource(nextSource) ? order?.customerId || "" : ""),
        platformOrderNo: isPlatformOrderSource(nextSource) ? form.platformOrderNo : "",
        paymentMethodId: selectedPaymentMethod?.id ?? "",
        paymentChannel: selectedPaymentMethod?.channel ?? "",
        shippingAddress: isAddressOrderSource(nextSource) ? form.shippingAddress : "",
        plannedShipDate: isPickupOrderSource(nextSource) ? "" : form.plannedShipDate,
        shippingFeeMode: isPickupOrderSource(nextSource) ? "collect" : form.shippingFeeMode,
        shippingFee: isPickupOrderSource(nextSource) ? 0 : form.shippingFee,
      };
    });
  };
  const removeEditItem = (id: string) => {
    if (shippedItemIds.has(id)) return toast.error("该商品已在出库/发货单中，无法从订单移除");
    const existingOrderItem = order?.items.find((item) => item.stockItemId === id);
    if (existingOrderItem) {
      setEditMode(false);
      setEditForm(null);
      setReturnItem(existingOrderItem);
      return;
    }
    setEditForm((f) => f ? { ...f, items: f.items.filter((i) => i.stockItemId !== id) } : f);
  };
  const setEditItemPrice = (id: string, price: number) =>
    setEditForm((f) => f ? { ...f, items: f.items.map((i) => i.stockItemId === id ? { ...i, price } : i) } : f);

  const excludePickerIds = useMemo(() => new Set((editForm?.items ?? []).map((i) => i.stockItemId)), [editForm]);

  const getProduct = (id: string) => state.products.find((p) => p.id === id);
  const subTankName = (id: string) => {
    return currentTankLocationLabel(id, accessibleTankGroups, state.sites);
  };

  const customer = (state.customers ?? []).find(
    (c) => c.id === (editMode && editForm ? editForm.customerId : order?.customerId)
  );
  const displayAddress = effectiveOrderAddress(order, customer);
  const hasOrderAddressOverride = Boolean(String(order?.shippingAddress ?? "").trim());
  const editDefaultAddress = String(customer?.address ?? "").trim();

  // Later Care notes live separately. Do not infer a current count from the original order.
  const displayCareCount = careSummary?.context === businessContextKey
    ? order?.items.filter(item => careSummary.ids.has(item.saleStockItemId || item.stockItemId)).length
    : undefined;
  const displayItems = editMode && editForm ? editForm.items : (order?.items ?? []);
  const displayItemsWithMinimumReturn = displayItems.map((item) => ({
    ...item,
    minReturnPrice: orderItemMinReturnPrice(item, getProduct(item.productId)),
    ...(isMinimumReturnPriceExempt(
      item,
      getAccessibleStockItem(item.stockItemId)
    ) ? {
      minReturnPriceExempt: true,
      minReturnPriceExemptReason: "sick" as const,
    } : {}),
  }));
  const displayItemsTotal = displayItemsWithMinimumReturn.reduce((s, i) => s + i.price, 0);
  const displayShippingMode = editMode && editForm ? editForm.shippingFeeMode : orderShippingFeeMode(order);
  const displayTiming = editMode && editForm ? editForm.shippingSettlementTiming : order?.shippingSettlementTiming;
  const displayDeferred = displayShippingMode === "prepaid" && displayTiming === "after_shipping";
  const displayShipping = displayShippingMode === "collect" || displayDeferred ? 0 : (editMode && editForm ? editForm.shippingFee : order?.shippingFee) ?? 0;
  const displayPackaging = (editMode && editForm ? editForm.packagingFee : order?.packagingFee) ?? 0;
  const displayDiscount = editMode && editForm
    ? Number((editForm.discount + (order?.voucher?.amount ?? 0)).toFixed(2)) : order?.discount ?? 0;
  const displayGoodsNetTotal = orderGoodsNetTotal(displayItemsTotal, displayDiscount);
  const displayMinimumReturnTotal = orderMinimumReturnTotal(displayItemsWithMinimumReturn);
  const displayBelowMinimumReturn = displayItemsWithMinimumReturn.length > 0 && displayGoodsNetTotal <= displayMinimumReturnTotal;
  const draftFreightSummary = order && displayTiming ? getShippingSettlementSummary({
    ...order, items: displayItems, discount: displayDiscount, packagingFee: displayPackaging,
    shippingFeeMode: displayShippingMode, shippingSettlementTiming: displayTiming,
    shippingFee: editMode && editForm ? editForm.shippingFee : order.shippingFee,
  }, state.shipments) : null;
  const draftCustomerShipping = displayShippingMode === "prepaid" ? (draftFreightSummary?.shippingDue ?? displayShipping) : 0;
  const draftShippingDiscount = displayShippingMode === "free" ? displayShipping : 0;
  // Keep the raw draft for the validation errors on invalid edits.
  const draftAmountDue = displayItemsTotal + draftCustomerShipping + displayPackaging - displayDiscount;

  const orderShipments = state.shipments.filter((s) => s.orderId === order?.id);
  const shippingTermsHaveReceipts = !!(order?.shippingSettlementTiming || order?.shippingSettlementVersion === 1) && ((order.payments ?? []).length > 0 || (order.paymentClaims ?? []).some((claim) => claim.status !== "rejected"));
  const shippingModeLocked = orderShipments.some(countsAsBillableShipment) || shippingTermsHaveReceipts;
  const damageRefundOrder = !!order && isDamageRefundOrder(order, state.shipments);
  const fees = order ? getOrderReceivable(order, orderShipments) : null;
  const amountDue = fees?.calculatedReceivable ?? 0;
  const damageRefundAdjustment = fees?.damageRefundAdjustment ?? 0;
  const afterSalesAdjustment = fees?.afterSalesRefundAdjustment ?? 0;
  const billableShipping = order ? getBillableShippingFee(order, state.shipments) : displayShipping;
  const shippingDiscount = order && orderShippingFeeMode(order) === "free" ? billableShipping : draftShippingDiscount;
  const hasActualShipping = order ? hasActualShippingFee(order, state.shipments) : false;
  const shippingAdjustment = order ? shippingFeeAdjustmentForOrder(order, state.shipments) : 0;
  const displayAmountDue = editMode && editForm ? draftAmountDue : amountDue;

  const activeOrderShipments = orderShipments.filter(countsAsFulfillmentShipment);
  const pendingPicks = editMode || !permission.canUpdate || !order || ["completed", "cancelled"].includes(order.status)
    ? [] : activeOrderShipments.filter(shipment =>
      shipment.status === "outbound" && !shipmentHasActuallyShipped(shipment) && !shipment.deliveredAt);
  const pendingActualShippingFee = order ? orderHasPendingActualShippingFee(order, activeOrderShipments) : false;
  const pendingActualShippingFeeCount = order
    ? activeOrderShipments.filter((shipment) => shipmentHasPendingActualShippingFee(order, shipment)).length
    : 0;
  const hasActuallyShipped = orderShipments.some(shipmentHasActuallyShipped);
  const { shippedItemIds, inventoryActiveItems, unshippedItems, lostUnshippedItems,
    transferUnshippedItems, unavailableUnshippedItems, shippableUnshippedItems } = orderOutboundItems(order?.items ?? [], orderShipments, accessibleStock, orderTransferItems);
  const allItemsShipped = inventoryActiveItems.length > 0 && unshippedItems.length === 0;
  const allShipmentsResolved = activeOrderShipments.length > 0 && activeOrderShipments.every((s) =>
    s.status === "delivered" || s.status === "damaged"
  );
  const pendingFulfillmentCorrection = orderShipments.some((shipment) => shipmentFulfillmentState(shipment)?.pending);
  const completionFinancial = orderCompletionFinancialCheck(order ?? {}, amountDue);
  const completionChecks: OrderCompletionCheck[] = [
    {
      id: "items", label: "商品已全部发货或自提", complete: allItemsShipped, target: "logistics",
      detail: allItemsShipped ? undefined : inventoryActiveItems.length === 0
        ? "没有可完成履约的商品，请先核对订单商品。"
        : `还有 ${unshippedItems.length} 件商品未${order && isPickupOrderSource(order.source) ? "自提" : "发货"}。`,
    },
    {
      id: "delivery", label: order && isPickupOrderSource(order.source) ? "客户已自提" : "签收与报损已处理", complete: allShipmentsResolved, target: "logistics",
      detail: allShipmentsResolved ? undefined : order && isPickupOrderSource(order.source)
        ? "请逐批上传打包前视频，并在客户取走后确认自提。" : "所有发货需已签收，或已完成报损处理。",
    },
    {
      id: "fulfillment", label: "实际履约信息已核实", complete: !pendingFulfillmentCorrection, target: "logistics",
      detail: pendingFulfillmentCorrection ? "存在待核实的实际发货或签收时间，请先更正发货与签收时间。" : undefined,
    },
    {
      id: "freight", label: "运费信息齐全", complete: !pendingActualShippingFee, target: "logistics",
      detail: pendingActualShippingFee ? `还有 ${pendingActualShippingFeeCount} 笔实际运费未补录。`
        : order && orderShippingFeeMode(order) === "collect" ? "自提或到付无需补录实际运费。" : undefined,
    },
    {
      id: "finance", label: "收款凭证齐全、收退款已核验并结清", complete: completionFinancial.canComplete, target: "cashier",
      detail: completionFinancial.canComplete ? "付款凭证齐全，财务已核验净收款与最终应收一致。" : completionFinancial.reasons.map((reason) => reason.message).join("；"),
    },
  ];
  const canShip = !!order && shippableUnshippedItems.length > 0
    && order.status !== "cancelled" && order.status !== "completed";
  const canReturnOrderItem = !!order && order.status !== "cancelled" && order.status !== "completed" && canUpdateBusiness;
  const returnStock = returnItem ? getAccessibleStockItem(returnItem.stockItemId) : undefined;
  const returnProduct = returnItem ? getProduct(returnItem.productId) : undefined;

  const openReturnItem = (item: OrderItem) => {
    if (!order) return;
    if (!requireBusinessUpdate()) return;
    if (item.inventoryRemovedAt) return toast.error("该商品的库存记录已删除，订单历史仅供查看");
    if (order.status === "completed") return toast.error("已完成订单不能退商品");
    if (order.status === "cancelled") return toast.error("已取消订单不能退商品");
    if (shippedItemIds.has(item.stockItemId)) return toast.error("该商品已出库或已发货，不能从订单中移除");
    setReturnItem(item);
  };

  const submitReturnItem = async () => {
    if (!order || !returnItem) return false;
    if (!requireBusinessUpdate()) return false;
    if (returnSaving) return false;
    if (order.status === "completed") { toast.error("已完成订单不能退商品"); return false; }
    if (order.status === "cancelled") { toast.error("已取消订单不能退商品"); return false; }
    if (shippedItemIds.has(returnItem.stockItemId)) { toast.error("该商品已出库或已发货，不能从订单中移除"); return false; }
    if (!confirmWrite("确认退回这件商品？", "将从订单中移除该商品，并同步调整订单应收。")) return false;
    setReturnSaving(true);
    try {
      const result = await postOrderApi("orders/return-item", {
        orderId: order.id,
        stockItemId: returnItem.stockItemId,
      }, state);
      applyOrderApiResult(setState, result);
      setReturnItem(null);
      toast.success("商品已移除，订单应收已更新");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败，请重试");
      return false;
    } finally {
      setReturnSaving(false);
    }
  };

  const submitOrderRefund = async (draft: OrderRefundDraft) => {
    if (!order || refundSaveLock.current || !requireBusinessUpdate()) return false;
    if (!canRegisterOrderRefund(order, hasActuallyShipped, canUpdateBusiness)) throw new Error("当前订单不可登记退款，请检查订单状态和修改权限");
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, state.user)) throw new Error("登录状态已变化，请重新登录后操作");
    const requestContext = refundContextKey;
    refundSaveLock.current = true;
    setRefundSaving(true);
    try {
      const result = await postOrderApi("orders/refund", {
        orderId: order.id,
        ...draft,
      }, state);
      if (!isNewCustomerSessionCurrent(session) || refundContextRef.current !== requestContext) return false;
      applyOrderApiResult(setState, result, { session: session!, shouldApply: () => refundContextRef.current === requestContext });
      toast.success(isPlatformOrderSource(order.source) || isPlatformPaymentChannel(order.paymentChannel)
        ? "平台退款已登记，待财务按平台账单核销"
        : "账户退款已登记，待财务核对出账");
      return true;
    } catch (error) {
      if (!isNewCustomerSessionCurrent(session) || refundContextRef.current !== requestContext) return false;
      throw error;
    } finally {
      refundSaveLock.current = false;
      if (refundContextRef.current === requestContext) setRefundSaving(false);
    }
  };

  const completeOrder = async (): Promise<boolean> => {
    if (!order || completionSaveLock.current || !requireBusinessUpdate()) return false;
    const unmetCheck = completionChecks.find((check) => !check.complete);
    if (unmetCheck) { toast.error(unmetCheck.detail || unmetCheck.label); return false; }
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, state.user)) { toast.error("登录状态已变化，请重新登录后操作"); return false; }
    const requestContext = refundContextKey;
    completionSaveLock.current = true;
    setCompletionSaving(true);
    try {
      const result = await postOrderApi("orders/complete", { orderId: order.id }, state);
      if (!isNewCustomerSessionCurrent(session) || refundContextRef.current !== requestContext) return false;
      applyOrderApiResult(setState, result, { session: session!, shouldApply: () => refundContextRef.current === requestContext });
      toast.success("订单已完成");
      return true;
    } catch (error) {
      if (isNewCustomerSessionCurrent(session) && refundContextRef.current === requestContext)
        toast.error(error instanceof Error ? error.message : "保存失败，请重试");
      return false;
    } finally {
      completionSaveLock.current = false;
      if (refundContextRef.current === requestContext) setCompletionSaving(false);
    }
  };

  const markShipmentDelivered = async (shipment: Shipment) => {
    if (!order || deliveryLock.current || shipmentConfirmSaving) return;
    if (!permission.requirePermission("update")) return;
    const session = captureNewCustomerSession();
    const requestContext = businessContextKey;
    if (!session) return void toast.error("登录已过期，请重新登录后操作");
    if (["completed", "cancelled"].includes(order.status)) return toast.error("已完成或已取消订单不能修改签收状态");
    if (shipmentFulfillmentState(shipment)?.pending) return toast.error("此单实际履约信息尚未核实，请由管理员在“更正发货与签收时间”中核对后再确认收货。");
    if (!confirmWrite("确认客户已正常收到这批鱼？", "将本次发货标记为已签收。")) return;
    shipmentFeeRequestSequence.current += 1;
    deliveryLock.current = true;
    setShipmentConfirmSaving(true);
    try {
      const result = await postOrderApi("shipments/deliver", { shipmentId: shipment.id }, state);
      if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) return;
      applyOrderApiResult(setState, result, { session, shouldApply: () => businessContextRef.current === requestContext });
      setShipmentAction(current => current?.id === shipment.id ? null : current);
      toast.success("已确认收货");
    } catch (error) {
      if (isNewCustomerSessionCurrent(session) && businessContextRef.current === requestContext) {
        if (error instanceof ShipmentResultUnknown || (error instanceof OrderApiError && error.status === 409)) {
          setShipmentAction(current => current?.id === shipment.id ? null : current);
        }
        toast.error(error instanceof TypeError ? "连接中断，请刷新核对签收结果。" : error instanceof Error ? error.message : "请刷新核对签收结果。");
      }
    } finally {
      deliveryLock.current = false;
      if (businessContextRef.current === requestContext) setShipmentConfirmSaving(false);
    }
  };

  const saveShipmentActualShippingFee = async (shipment: Shipment, actualShippingFee: number) => {
    if (!order) throw new Error("订单不存在或已关闭，请刷新后重试");
    if (!permission.canUpdate) throw new Error("当前账号没有修改订单的权限");
    if (!canEditShipmentActualShippingFee(shipment, orderShippingFeeMode(order), order.status)) {
      throw new Error("当前订单或发货状态不允许修改实际运费");
    }
    const payload = actualShippingFeePayload(shipment, actualShippingFee, !!(order.shippingSettlementTiming || order.shippingSettlementVersion === 1));
    if (!payload) throw new Error(`实际运费必须在 ${(order.shippingSettlementTiming || order.shippingSettlementVersion === 1) ? "0" : "0.01"} 至 100000 元之间，且最多保留两位小数`);
    if (!confirmWrite("确认保存实际运费？", `将发货单实际运费更新为 ¥${payload.actualShippingFee.toFixed(2)}。`)) return false;

    const requestSequence = ++shipmentFeeRequestSequence.current;
    const result = await postOrderApi("shipments/actual-shipping-fee", payload);
    if (!result.shipment) throw new Error("服务端未返回更新后的发货记录，请刷新后重试");
    if (!canApplyActualShippingFeeResponse(
      shipmentListRef.current,
      shipment.id,
      requestSequence,
      shipmentFeeRequestSequence.current
    )) {
      setShipmentAction((current) => current?.id === shipment.id ? null : current);
      return false;
    }
    applyOrderApiResult(setState, result, {
      requireExistingShipmentId: shipment.id,
      shouldApply: () => requestSequence === shipmentFeeRequestSequence.current,
    });
    setShipmentAction((current) => current?.id === shipment.id ? result.shipment : current);
    toast.success("实际运费已保存");
    return true;
  };

  const saveShipmentPackingProof = async (shipment: Shipment, photos: string[], videos: string[], expectedPhotos: string[], expectedVideos: string[]): Promise<Shipment> => {
    if (!order || !permission.requirePermission("update")) throw new Error("当前账号没有发货操作权限");
    if (shipment.orderId !== order.id || shipment.status !== "outbound" || ["completed", "cancelled"].includes(order.status)) throw new Error("当前订单或出库单状态已变化，请重新打开核对");
    const session = captureNewCustomerSession();
    const requestContext = businessContextKey;
    if (!session) throw new Error("登录已过期，请重新登录后操作");
    const result = await postOrderApi("shipments/packing-proof", {
      shipmentId: shipment.id, packingProof: photos, packingVideos: videos,
      expectedPackingProof: expectedPhotos, expectedPackingVideos: expectedVideos,
    });
    if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) throw new Error("页面已切换，请重新打开出库单查看保存结果");
    if (!result.shipment || result.shipment.id !== shipment.id || result.shipment.orderId !== order.id) throw new Error("未返回有效出库单，请刷新后重试");
    applyOrderApiResult(setState, result, { session, requireExistingShipmentId: shipment.id, shouldApply: () => businessContextRef.current === requestContext });
    setShipmentAction(current => current?.id === shipment.id ? result.shipment : current);
    return result.shipment;
  };

  const confirmOutboundShipment = async (shipment: Shipment, packingProof: string[], packingVideos: string[]) => {
    if (!order) return;
    if (!permission.requirePermission("update")) return;
    if (deliveryLock.current || shipmentConfirmSaving) return;
    const session = captureNewCustomerSession();
    const requestContext = businessContextKey;
    if (!session) return void toast.error("登录已过期，请重新登录后操作");
    if (["completed", "cancelled"].includes(order.status)) return void toast.error("已完成或已取消订单不能再确认发货");
    if (shipment.status !== "outbound") return void toast.error("只有已出库的商品可以确认发货");
    if (shipmentFulfillmentState(shipment)?.shippingTimePending) return void toast.error("实际发货时间尚未核实，请管理员先在“更正发货与签收时间”中核对。");
    if (shipment.shipMethod === "pickup" ? packingVideos.length < 1 : packingProof.length < 2) return void toast.error(shipment.shipMethod === "pickup" ? "请至少上传 1 段打包前鱼只视频" : "请至少上传 2 张打包凭证");
    const pickup = shipment.shipMethod === "pickup";
    if (!confirmWrite(
      pickup ? "确认客户已取走这批鱼？" : "确认这批鱼已交给承运方？",
      pickup ? "将保存打包前视频，并将本次出库记为已自提。" : "将保存打包照片，并将本次出库记为已发货。"
    )) return;
    shipmentFeeRequestSequence.current += 1;
    deliveryLock.current = true;
    setShipmentConfirmSaving(true);
    try {
      const result = await postOrderApi("shipments/confirm", {
        shipmentId: shipment.id,
        expectedPackingProof: packingProof,
        expectedPackingVideos: packingVideos,
      }, state);
      if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) return;
      applyOrderApiResult(setState, result, { session, shouldApply: () => businessContextRef.current === requestContext });
      setShipmentAction(null);
      toast.success(shipment.shipMethod === "pickup" ? "已上传凭证并确认自提完成" : "已上传凭证并确认发货");
    } catch (error) {
      if (isNewCustomerSessionCurrent(session) && businessContextRef.current === requestContext) {
        if (error instanceof ShipmentResultUnknown) setShipmentAction(null);
        toast.error(error instanceof Error ? error.message : "保存失败，请重试");
      }
    } finally {
      deliveryLock.current = false;
      if (businessContextRef.current === requestContext) setShipmentConfirmSaving(false);
    }
  };

  const cancelShipment = (shipment: Shipment) => {
    if (!order) return;
    if (!requireBusinessUpdate()) return;
    if (shipmentConfirmSaving) return;
    if (["completed", "cancelled"].includes(order.status)) return toast.error("已完成或已取消订单不能取消发货");
    if (shipment.status !== "outbound" && shipment.status !== "shipped") return toast.error("只有已出库或运输中的发货单可以取消");
    shipmentFeeRequestSequence.current += 1;
    setShipmentAction(null);
    setCancelShipmentTarget(shipment);
  };

  const reportShipmentDamage = async (shipment: Shipment, result: DamageResult) => {
    if (!order) return false;
    if (!requireBusinessUpdate()) return false;
    const session = captureNewCustomerSession();
    const requestContext = businessContextKey;
    if (!session) throw new Error("登录已过期，请重新登录后操作");
    if (shipment.shipMethod === "pickup") { toast.error("上门自取订单不可报损"); return false; }
    if (!confirmWrite("确认提交本次报损处理？", result.resolution === "refund" ? "将记录发货报损并调减应收。实际退钱需在收银台另行登记。" : "将发货单报损并选择库存鱼补发。")) return false;
    const response = await postOrderApi("shipments/damage", {
      shipmentId: shipment.id,
      expectedShipmentStatus: shipment.status,
      ...result,
    }, state);
    if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) return false;
    applyOrderApiResult(setState, response, { session, shouldApply: () => businessContextRef.current === requestContext });
    toast.success(result.resolution === "refund" ? "报损及应收调整已登记，实际退钱请到收银台登记" : "已报损，已选择库存鱼进入待发货");
    return true;
  };

  const handleShipFromDetail = async (data: ShipFormData) => {
    if (!order) return false;
    if (!permission.requirePermission("update")) return false;
    const session = captureNewCustomerSession();
    const requestContext = businessContextKey;
    if (!session) { toast.error("登录已过期，请重新登录后操作"); return false; }
    const lostSelected = data.selectedItemIds.filter((id) => getAccessibleStockItem(id)?.lost);
    if (lostSelected.length > 0) { toast.error("已损耗商品不能出库，请先从订单中删除"); return false; }
    const selectedTransfers = data.selectedItemIds.flatMap((stockItemId) => {
      const transfer = getOrderStockTransfer(stockItemId);
      return transfer?.status === "in_transit" ? [{ stockItemId, transferId: transfer.id }] : [];
    });
    const transferDispatch = data.transferDispatch;
    if (selectedTransfers.length > 0 || transferDispatch) {
      if (!transferDispatch || selectedTransfers.length !== transferDispatch.items.length ||
        !selectedTransfers.every((item) => transferDispatch.items.some((entry) => entry.stockItemId === item.stockItemId && entry.transferId === item.transferId)) ||
        !state.user || !visibleSitesForUser(state.user, state).some((site) => site.id === transferDispatch.siteId)) {
        toast.error("在途状态或发货场地权限已变化，请重新打开出库窗口确认"); return false;
      }
    }
    const standardConfirmDetail = data.shipMethod === "pickup"
      ? `将出库 ${data.selectedItemIds.length} 条商品并生成出库单，上传至少 1 段打包前鱼只视频后再确认自提。`
      : `将出库 ${data.selectedItemIds.length} 条商品并生成出库单，上传至少 2 张打包照片后再确认发货。`;
    const dispatchSiteName = state.sites.find((site) => site.id === transferDispatch?.siteId)?.name ?? transferDispatch?.siteId;
    const proofSummary = orderPaymentProofSummary(order, calcAmountDue(order, state.shipments));
    const proofNotice = proofSummary.creditAmount > 0
      ? `未被到账或付款凭证覆盖的 ¥${proofSummary.creditAmount.toFixed(2)} 将自动记录为赊销，无需赊销审批。`
      : proofSummary.pendingProofAmount > 0 ? "付款凭证尚待财务核验，允许发货；核验通过后才确认到账。" : "收款已核销。";
    const confirmDetail = standardConfirmDetail + proofNotice + (transferDispatch
      ? `其中 ${transferDispatch.items.length} 条移缸在途鱼将从${dispatchSiteName}直接出库，结束在途，不登记签收入缸。` : "");
    if (!confirmWrite("确认生成本次出库单？", confirmDetail)) return false;
    try {
      const result = await postOrderApi("shipments/outbound", {
        orderId: order.id,
        shipDate: data.shipDate,
        shipMethod: data.shipMethod,
        carrier: data.carrier,
        actualShippingFee: 0,
        notes: data.notes,
        selectedItemIds: data.selectedItemIds,
        expectedStockLocations: data.expectedStockLocations,
        ...(transferDispatch ? { transferDispatch } : {}),
        operator: state.user?.username ?? "system",
      }, state);
      if (!isNewCustomerSessionCurrent(session) || businessContextRef.current !== requestContext) return false;
      applyOrderApiResult(setState, result, { session, shouldApply: () => businessContextRef.current === requestContext });
      if (result.shipment?.id && result.shipment.orderId === order.id) setPickingTarget({ orderId: order.id });
    } catch (error) {
      if (isNewCustomerSessionCurrent(session) && businessContextRef.current === requestContext) {
        if (error instanceof ShipmentResultUnknown) setShipDialogOpen(false);
        toast.error(error instanceof Error ? error.message : "保存失败，请重试");
      }
      return false;
    }
    setShipDialogOpen(false);
    const shippingFeeMode = orderShippingFeeMode(order);
    if (data.shipMethod === "pickup") {
      toast.success("已生成出库单，上传打包前鱼只视频后确认自提");
    } else if (shippingFeeMode === "collect") {
      toast.success("已出库，运费到付，不计订单应收");
    } else {
      toast.success("已出库，实际运费待补录；不影响发货、签收，完成订单前请补齐");
    }
    return true;
  };



  if (!order) return null;
  const feeContent = <>
{editMode && editForm ? (
              <div className="rounded-lg border p-4 bg-amber-50/50">
                <div className="text-xs font-medium text-muted-foreground mb-3">费用设置</div>
                {!isPickupOrderSource(editForm.source) && (
                  <div className="mb-3 grid grid-cols-3 overflow-hidden rounded-md border bg-background">
                    {SHIPPING_FEE_MODE_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        disabled={shippingModeLocked}
                        className={`border-r px-3 py-2 text-sm last:border-r-0 ${editForm.shippingFeeMode === option.value ? "bg-foreground font-semibold text-background" : "hover:bg-muted/50"}`}
                        onClick={() => setEditForm((form) => form ? {
                          ...form,
                          shippingFeeMode: option.value,
                          shippingFee: option.value === "collect" ? 0 : form.shippingFee,
                        } : form)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
                {shippingModeLocked && !isPickupOrderSource(editForm.source) && (
                  <p className="mb-3 text-xs text-muted-foreground">已有出库或收款记录，运费约定不可再修改；实际运费仍可在发货记录中补录。</p>
                )}
                {!isPickupOrderSource(editForm.source) && editForm.shippingFeeMode === "prepaid" && editForm.shippingSettlementTiming && (
                  <div className="mb-4 max-w-md"><ShippingSettlementChoice value={editForm.shippingSettlementTiming} disabled={shippingModeLocked} onChange={(value) => setEditForm((form) => form ? { ...form, shippingSettlementTiming: value, shippingFee: value === "after_shipping" ? 0 : form.shippingFee } : form)} /></div>
                )}
                <div className="grid gap-3 mb-4 sm:grid-cols-3">
                  {!isPickupOrderSource(editForm.source) && editForm.shippingFeeMode !== "collect" && !displayDeferred && (
                    <div className="grid gap-1.5">
                      <Label className="text-xs">预计运费（¥）</Label>
                      <Input disabled={!!(order.shippingSettlementTiming || order.shippingSettlementVersion === 1) && shippingModeLocked} type="number" amount min={0} step={0.01} value={editForm.shippingFee || ""} placeholder="0" className="h-8 text-sm"
                        onChange={(e) => setEditForm((f) => f ? { ...f, shippingFee: Number(e.target.value) } : f)} />
                      <p className="text-xs text-muted-foreground">这里只填写预估金额。实际运费在出库后独立补录；不影响签收，完成订单前需补齐。</p>
                    </div>
                  )}
                  <div className="grid gap-1.5">
                    <Label className="text-xs">包装费（¥）</Label>
                    <div className="flex h-8 items-center rounded-md border bg-muted/40 px-3 text-sm">¥{editForm.packagingFee.toFixed(2)}</div>
                    <p className="text-xs text-muted-foreground">后台统一配置，不可修改</p>
                  </div>
                  <div className="grid gap-1.5">
                    <Label className="text-xs">{order.voucher ? "手动优惠（¥）" : "折扣/优惠（¥）"}</Label>
                    <Input type="number" amount min={0} step={0.01} value={editForm.discount || ""} placeholder="0"
                      className={`h-8 text-sm${displayAmountDue < 0 ? " border-red-500 focus-visible:ring-red-500" : ""}`}
                      onChange={(e) => setEditForm((f) => f ? { ...f, discount: Number(e.target.value) } : f)} />
                    {displayAmountDue < 0 && <p className="text-xs text-red-500">折扣导致订单应收为负 ¥{Math.abs(displayAmountDue).toFixed(2)}</p>}
                  </div>
                </div>
                <div className="border-t pt-3 flex flex-col gap-1.5 text-sm">
                  <div className="flex justify-between"><span className="text-muted-foreground">商品小计</span><span>¥{displayItemsTotal.toFixed(2)}</span></div>
                  {editForm.discount > 0 && <div className="flex justify-between text-orange-600"><span>− 折扣</span><span>¥{editForm.discount.toFixed(2)}</span></div>}
                  {order.voucher && <div className="flex justify-between text-primary"><span>− 抵扣券（已使用）</span><span>¥{order.voucher.amount.toFixed(2)}</span></div>}
                  <div className="flex justify-between"><span className="text-muted-foreground">商品折后金额</span><span>{draftAmountLabel(displayGoodsNetTotal)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">最低回厂价合计</span><span>¥{displayMinimumReturnTotal.toFixed(2)}</span></div>
                  {displayBelowMinimumReturn && (
                    <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                      商品折后金额必须高于最低回厂价合计。
                    </div>
                  )}
                  {!isPickupOrderSource(editForm.source) && <div className="flex justify-between"><span className="text-muted-foreground">运费方式</span><span>{shippingFeeModeLabel(displayShippingMode)}</span></div>}
                  {draftFreightSummary?.enabled && <div className="flex justify-between"><span className="text-muted-foreground">{draftFreightSummary.finalized ? "实际运费" : displayDeferred ? "已确定运费" : "预计运费"}</span><span>{displayDeferred && !draftFreightSummary.finalized && draftCustomerShipping === 0 ? "待确定 · 暂不计入" : `¥${draftCustomerShipping.toFixed(2)}`}</span></div>}
                  {!draftFreightSummary?.enabled && displayShippingMode !== "collect" && displayShipping > 0 && <div className="flex justify-between"><span className="text-muted-foreground">+ 预计运费</span><span>¥{displayShipping.toFixed(2)}</span></div>}
                  {draftShippingDiscount > 0 && <div className="flex justify-between text-orange-600"><span>− 包邮折扣</span><span>¥{draftShippingDiscount.toFixed(2)}</span></div>}
                  {displayPackaging > 0 && <div className="flex justify-between"><span className="text-muted-foreground">+ 包装费</span><span>¥{displayPackaging.toFixed(2)}</span></div>}
                  <div className="flex justify-between font-semibold text-base border-t pt-2 mt-1">
                    <span>订单应收</span>
                    <span className={displayAmountDue < 0 ? "text-red-600" : "text-sky-700"}>{draftAmountLabel(displayAmountDue)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border p-4 flex flex-col gap-2 text-sm">
                <div className="text-xs font-medium text-muted-foreground mb-1">费用明细</div>
                <div className="flex justify-between"><span className="text-muted-foreground">商品小计</span><span>¥{displayItemsTotal.toFixed(2)}</span></div>
                {displayDiscount > 0 && fees && <div className="flex justify-between gap-3 text-orange-600">
                  <span>{fees.recordedDiscount != null ? `实际抵扣（原优惠 ¥${fees.recordedDiscount.toFixed(2)}）` : "折扣 / 优惠"}</span>
                  <span className="shrink-0">{fees.discount > 0 && "− "}¥{fees.discount.toFixed(2)}</span>
                </div>}
                {order.voucher && fees && <p className="text-xs text-muted-foreground">其中含抵扣券 1 张，面额 ¥{order.voucher.amount}，实际抵扣 ¥{Math.max(0, fees.discount - (order.discount - order.voucher.amount)).toFixed(2)}</p>}
                {fees && fees.discount > fees.itemSubtotal && <p className="text-xs text-muted-foreground">其中 ¥{(fees.discount - fees.itemSubtotal).toFixed(2)} 抵扣运费或包装费</p>}
                <div className="flex justify-between"><span className="text-muted-foreground">商品折后金额</span><span>¥{(fees?.goodsNetTotal ?? 0).toFixed(2)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">最低回厂价合计</span><span>¥{displayMinimumReturnTotal.toFixed(2)}</span></div>
                {!isPickupOrderSource(order.source) && (
                  <div className="flex justify-between"><span className="text-muted-foreground">运费方式</span><span>{shippingFeeModeLabel(displayShippingMode)}</span></div>
                )}
                {!isPickupOrderSource(order.source) && displayShippingMode !== "collect" && (
                  <div className="flex justify-between"><span className="text-muted-foreground">{displayDeferred ? "运费结算时间" : "订单预计运费"}</span><span>{displayDeferred ? "发货后结算" : `¥${displayShipping.toFixed(2)}`}</span></div>
                )}
                {hasActualShipping && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">实际运费</span>
                    <span>¥{billableShipping.toFixed(2)}</span>
                  </div>
                )}
                {pendingActualShippingFee && (
                  <div className="flex justify-between text-amber-700">
                    <span>实际运费</span>
                    <span>{pendingActualShippingFeeCount} 笔待补录</span>
                  </div>
                )}
                {!order.shippingSettlementTiming && Math.abs(shippingAdjustment) > 0.005 && (
                  <div className={`flex justify-between ${shippingAdjustment > 0 ? "text-orange-600" : "text-emerald-600"}`}>
                    <span>{shippingAdjustment > 0 ? "运费补收" : "运费应退"}</span>
                    <span>{shippingAdjustment > 0 ? "+" : "−"}¥{Math.abs(shippingAdjustment).toFixed(2)}</span>
                  </div>
                )}
                {shippingDiscount > 0.005 && (
                  <div className="flex justify-between text-orange-600"><span>包邮折扣</span><span>− ¥{shippingDiscount.toFixed(2)}</span></div>
                )}
                <div className="flex justify-between"><span className="text-muted-foreground">包装费</span><span>¥{displayPackaging.toFixed(2)}</span></div>
                {damageRefundOrder && (damageRefundAdjustment > 0.005 || fees?.recordedDamageRefundAdjustment != null) && (
                  <div className="flex justify-between gap-3 text-red-600">
                    <span>报损应收调减{fees?.recordedDamageRefundAdjustment != null && `（原登记 ¥${fees.recordedDamageRefundAdjustment.toFixed(2)}）`}</span>
                    <span className="shrink-0">{damageRefundAdjustment > 0 && "− "}¥{damageRefundAdjustment.toFixed(2)}</span>
                  </div>
                )}
                {afterSalesAdjustment > 0 && (
                  <div className="flex justify-between text-red-600">
                    <span>售后退款调减</span><span>− ¥{afterSalesAdjustment.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t pt-2 font-semibold text-base">
                  <span>{afterSalesAdjustment > 0 ? "退款后应收" : damageRefundOrder ? "调整后订单应收" : "订单应收"}</span><span className="text-sky-700">¥{displayAmountDue.toFixed(2)}</span>
                </div>
              </div>
            )}
  </>;

  const accessNote = !canUpdateBusiness && <div role="note" className="shrink-0 rounded-md border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
            <span className="font-medium text-foreground">订单信息只读 · 当前负责人：{order.contactPerson || state.personnel?.find(person => person.id === order.contactPersonnelId)?.name || "未明确"}</span>
            <p>{businessOwner ? "当前账号没有订单修改权限。" : "订单内容、收退款及售后由当前负责人或管理员处理。"}{permission.canUpdate && "你仍可在物流运输中代为出库、发货、签收及补录运费。"}</p>
          </div>;
  const fulfillmentNotes = <>
    {orderTransfersLoading && <p role="status" className="text-xs text-muted-foreground">正在核对本订单的在途鱼…</p>}
    {orderTransfersError && <div role="alert" className="max-w-72 text-right text-xs text-amber-700">
      <p>{orderTransfersError}，普通在缸鱼仍可出库。</p>
      <Button type="button" variant="link" size="sm" className="min-h-11" onClick={() => setOrderTransfersRevision((value) => value + 1)}>重新加载在途鱼</Button>
    </div>}
     {lostUnshippedItems.length > 0 && (
       <p className="text-xs text-red-600">
         {lostUnshippedItems.length} 件已损耗，不能出库，请在商品行点击退
       </p>
     )}
    {transferUnshippedItems.length > 0 && <p className="max-w-72 text-right text-xs text-amber-700">{transferUnshippedItems.length} 件移缸在途，可在出库窗口选择实际发货场地并确认直接出库</p>}
    {shippableUnshippedItems.length === 0 && (lostUnshippedItems.length > 0 || transferUnshippedItems.length > 0) && (
      <p className="text-xs text-muted-foreground">无可出库商品</p>
    )}
    {unavailableUnshippedItems.length > 0 && (
      <p className="max-w-72 text-right text-xs text-amber-700">
        {unavailableUnshippedItems.length} 件库存已删除或位于当前账号不可见的场地
      </p>
    )}
  </>;
  const showShippingTools = permission.canUpdate && unshippedItems.length > 0 && order.status !== "cancelled" && order.status !== "completed";
  const mobileCustomer = isPlatformOrderSource(order.source)
    ? platformOrderNoForOrder(order) || orderSourceLabel(order.source)
    : customer?.name || "未关联客户";

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (editSaving || completionSaving) return; if (!o && editMode) cancelEdit(); onOpenChange(o); }}>
        <DialogContent
          aria-describedby={undefined}
          className="fishroom-fullscreen-dialog order-detail-dialog [&>button:last-child]:size-[44px] [&>button:last-child]:inline-flex [&>button:last-child]:items-center [&>button:last-child]:justify-center [&>button:last-child]:top-2 [&>button:last-child]:right-2 flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-3 overflow-hidden rounded-none border-0 p-4 sm:h-[90dvh] sm:max-h-[90dvh] sm:w-[92vw] sm:max-w-[1080px] sm:rounded-xl sm:border sm:p-6"
        >
          <DialogHeader data-no-dialog-drag={mobileLayout || undefined}>
            {mobileLayout ? (
              <div className="mo-detail-heading">
                <div className="min-w-0">
                  <DialogTitle className="truncate">{order.orderNo}</DialogTitle>
                  <p className="truncate text-muted-foreground">{mobileCustomer}</p>
                </div>
                <div className="text-right">
                  <span className="text-muted-foreground">{editMode ? "编辑中 · 预计应收" : "订单应收"}</span>
                  <strong>¥{displayAmountDue.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 flex-wrap pr-10">
                <DialogTitle>{order.orderNo}</DialogTitle>
                <OrderStatusTags order={order} shipments={state.shipments} />
                {editMode && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">编辑中</span>}
              </div>
            )}
          </DialogHeader>
          {!mobileLayout && accessNote}

          <Tabs value={detailTab} onValueChange={setDetailTab} className="flex min-h-0 flex-1 flex-col gap-3">
            <TabsList aria-label="订单详情栏目" data-editing={editMode} className="grid h-11 w-full shrink-0 grid-cols-5 rounded-lg">
              <TabsTrigger value="info" className="min-w-0 rounded-md max-sm:px-0 max-sm:text-xs"><span>订单<span className="hidden sm:inline">信息</span></span></TabsTrigger>
              <TabsTrigger value="cashier" disabled={editMode} className="min-w-0 rounded-md max-sm:px-0 max-sm:text-xs"><CircleDollarSign className="hidden size-4 sm:block" />收银台</TabsTrigger>
              <TabsTrigger value="logistics" disabled={editMode} className="min-w-0 rounded-md max-sm:px-0 max-sm:text-xs"><Truck className="hidden size-4 sm:block" /><span>物流<span className="hidden sm:inline">运输</span></span></TabsTrigger>
              <TabsTrigger value="care" disabled={editMode} className="min-w-0 rounded-md max-sm:px-0 max-sm:text-xs">
                <span><span className="hidden sm:inline">海森 </span>Care</span> {displayCareCount != null && <span className="hidden sm:inline rounded-full bg-primary/10 px-1.5 text-xs tabular-nums text-primary">{displayCareCount}</span>}
              </TabsTrigger>
              <TabsTrigger value="followup" disabled={editMode} className="min-w-0 rounded-md max-sm:px-0 max-sm:text-xs"><span>回访<span className="hidden sm:inline">记录</span></span></TabsTrigger>
            </TabsList>
            <div ref={detailScroll} className="mo-detail-body min-h-0 flex-1 overflow-y-auto pr-1">
              {mobileLayout && !editMode && <div className="mo-detail-context">
                <OrderStatusTags order={order} shipments={state.shipments} />
                {accessNote}
              </div>}
              <TabsContent value="info" className="m-0 space-y-5">
            {/* ── 基本信息 ── */}
            {editMode && editForm ? (
              <div className="order-edit-fields rounded-lg border p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-amber-50/50">
                {!isPlatformOrderSource(editForm.source) && (
                  <div className="grid gap-1.5">
                    <Label className="text-xs">客户<span className="ml-0.5 text-red-500">*</span></Label>
                    {order.voucher ? <p className="text-sm">{state.customers?.find(c => c.id === order.customerId)?.name}（已用券，客户锁定）</p>
                      : <CustomerCombobox value={editForm.customerId}
                        onChange={(id) => setEditForm((f) => f ? { ...f, customerId: id } : f)}
                        customers={state.customers ?? []} />}
                    {checkEditMembership && <OrderCustomerMembership service={editService} wholesaleSource={editForm.source === "批发"} />}
                  </div>
                )}
                {isPlatformOrderSource(editForm.source) && (
                  <div className="grid gap-1.5">
                    <Label className="text-xs">{platformOrderNoLabel(editForm.source)}<span className="ml-0.5 text-red-500">*</span></Label>
                    <Input
                      value={editForm.platformOrderNo}
                      placeholder={`请输入${platformOrderNoLabel(editForm.source)}`}
                      onChange={(event) => setEditForm((form) => form ? { ...form, platformOrderNo: event.target.value } : form)}
                      className={!editForm.platformOrderNo.trim() ? "border-red-500 focus-visible:ring-red-500" : ""}
                    />
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label className="text-xs">订单来源<span className="text-red-500 ml-0.5">*</span></Label>
                  <Select
                    value={editForm.source}
                    onValueChange={changeEditSource}
                  >
                    <SelectTrigger className={!editForm.source.trim() ? "border-red-500 focus-visible:ring-red-500" : ""}>
                      <SelectValue placeholder="请选择来源" />
                    </SelectTrigger>
                    <SelectContent>
                      {ORDER_SOURCE_OPTIONS.filter(source => !order.voucher || !isPlatformOrderSource(source)).map((source) => (
                        <SelectItem key={source} value={source}>{orderSourceLabel(source)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">下单日期</Label>
                  <Input type="date" value={editForm.date}
                    max={today}
                    className={editForm.date > today ? "border-red-500 focus-visible:ring-red-500" : ""}
                    onChange={(e) => changeEditOrderDate(e.target.value)} />
                  {editForm.date > today && (
                    <p className="text-xs text-red-500">下单日期不能晚于今天</p>
                  )}
                </div>
                {!isPickupOrderSource(editForm.source) && (
                  <div className="grid gap-1.5">
                    <Label className="text-xs">预计发货日期<span className="text-red-500 ml-0.5">*</span></Label>
                    <Input
                      type="date"
                      value={editForm.plannedShipDate}
                      min={editForm.date}
                      required
                      onChange={(e) => changeEditPlannedShipDate(e.target.value)}
                      className={!editForm.plannedShipDate || editForm.plannedShipDate < editForm.date ? "border-red-500 focus-visible:ring-red-500" : ""}
                    />
                    {!editForm.plannedShipDate && (
                      <p className="text-xs text-red-500">请选择预计发货日期</p>
                    )}
                    {editForm.plannedShipDate && editForm.plannedShipDate < editForm.date && (
                      <p className="text-xs text-red-500">发货日期不能早于下单日期</p>
                    )}
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label className="text-xs">订单负责人<span className="text-red-500 ml-0.5">*</span></Label>
                  {ownerLocked ? (
                    <FixedOrderOwner service={editService} block={editOwnerBlock} name={order.contactPerson || originalOwner?.name || "未登记"}
                      hint={changingCustomer && editService.owner
                        ? originalOwnerId ? "客户的客服与原订单负责人一致。" : "保存时将核对客服与原订单负责人是否一致。"
                        : "已建订单保留原负责人，客服转交只影响新订单。"} />
                  ) : <>
                  <Select
                    value={editForm.contactPersonnelId}
                    disabled={editSaving || order.ownerAssignment?.status === "pending"}
                    onValueChange={(value) => {
                      const selectedPerson = editContactOptions.find((person) => person.id === value);
                      setEditForm((form) => form && selectedPerson ? {
                        ...form,
                        contactPersonnelId: selectedPerson.id,
                        contactPerson: selectedPerson.name,
                        ownerSelectionChanged: true,
                      } : form);
                    }}
                  >
                    <SelectTrigger className={!editForm.contactPersonnelId ? "border-red-500 focus-visible:ring-red-500" : ""}>
                      <SelectValue placeholder="请选择订单负责人" />
                    </SelectTrigger>
                    <SelectContent>
                      {editContactOptions.map((person) => (
                        <SelectItem key={person.id} value={person.id}>
                          {person.name}{person.personnelNo ? `（${person.personnelNo}）` : ""}{person.role ? ` · ${person.role}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="break-words text-xs leading-5 text-muted-foreground">{ownerSelectionHint({ creating: false, currentOwnerName: order.contactPerson || "当前负责人", selectedName: editForm.contactPerson, changed: editForm.ownerSelectionChanged && editForm.contactPersonnelId !== editForm.expectedContactPersonnelId, pendingName: order.ownerAssignment?.status === "pending" ? order.ownerAssignment.toName : undefined })}</p>
                  {ownerCandidates.loading && <p role="status" className="text-xs">正在加载可接单人员…</p>}
                  {ownerCandidates.error && <div role="alert" className="text-xs text-destructive">{ownerCandidates.error}<Button type="button" variant="ghost" className="!min-h-[44px]" onClick={ownerCandidates.retry}>重试</Button></div>}
                  </>}
                </div>
                {order.orderFormSchemaVersion !== 4 && <>
                <div className="grid gap-1.5">
                  <Label className="text-xs">付款方式<span className="text-red-500 ml-0.5">*</span></Label>
                  <Select
                    value={editForm.paymentMethodId}
                    onValueChange={(value) => {
                      const selectedMethod = editPaymentOptions.find((method) => method.id === value);
                      setEditForm((form) => form && selectedMethod ? {
                        ...form,
                        paymentMethodId: value,
                        paymentChannel: selectedMethod.channel,
                      } : form);
                    }}
                  >
                    <SelectTrigger className={!editForm.paymentMethodId ? "border-red-500 focus-visible:ring-red-500" : ""}>
                      <SelectValue placeholder="请选择付款方式" />
                    </SelectTrigger>
                    <SelectContent>
                      {editPaymentOptions.map((method) => (
                        <SelectItem key={method.id} value={method.id}>
                          {paymentMethodDisplayLabel(method)}{method.enabled ? "" : "（历史）"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">对应收款账户<span className="text-red-500 ml-0.5">*</span></Label>
                  <div className={`h-10 flex items-center rounded-md border bg-muted/50 px-3 text-sm ${editPaymentAccount ? "text-foreground" : "border-red-500 text-red-500"}`}>
                    {editPaymentAccount || "未配置，请联系管理员"}
                  </div>
                </div>
                </>}
                <div className="grid gap-1.5">
                  <Label className="text-xs">创建时间</Label>
                  <div className="h-10 flex items-center rounded-md border bg-muted/50 px-3 text-sm text-muted-foreground">
                    {formatOrderCreatedAt(order.createdAt)}
                  </div>
                </div>
                {isAddressOrderSource(editForm.source) && (
                  <div className="grid gap-1.5 col-span-4">
                    <Label className="text-xs">本单收货地址</Label>
                    <Input
                      value={editForm.shippingAddress}
                      placeholder={editDefaultAddress ? `不填则使用：${editDefaultAddress}` : "不填则使用客户默认地址"}
                      onChange={(e) => setEditForm((f) => f ? { ...f, shippingAddress: e.target.value } : f)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {editDefaultAddress ? `客户默认地址：${editDefaultAddress}` : "该客户暂无默认地址；本单地址可为空。"}
                    </p>
                  </div>
                )}
                <div className="grid gap-1.5 col-span-5">
                  <Label className="text-xs">备注</Label>
                  <Input value={editForm.notes} placeholder="选填"
                    onChange={(e) => setEditForm((f) => f ? { ...f, notes: e.target.value } : f)} />
                </div>
              </div>
            ) : (
              <div className="order-facts rounded-lg border p-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm bg-muted/30">
                {isPlatformOrderSource(order.source) ? (
                  <div className="col-span-2">
                    <span className="text-muted-foreground">{platformOrderNoLabel(order.source)}：</span>
                    <span className="font-medium">{platformOrderNoForOrder(order) || "—"}</span>
                  </div>
                ) : (
                  <>
                    <div><span className="text-muted-foreground">客户：</span><span className="font-medium">{customer?.name ?? "—"}</span></div>
                    <div><span className="text-muted-foreground">手机：</span>{customer?.phone || "—"}</div>
                    <div><span className="text-muted-foreground">微信：</span>{customer?.wechat || "—"}</div>
                    <div><span className="text-muted-foreground">客户来源：</span>{customer?.source || "—"}</div>
                  </>
                )}
                <div><span className="text-muted-foreground">订单来源：</span>{orderSourceLabel(order.source) || "—"}</div>
                <div><span className="text-muted-foreground">创建时间：</span>{formatOrderCreatedAt(order.createdAt)}</div>
                <div><span className="text-muted-foreground">下单日期：</span>{order.date}</div>
                <div><span className="text-muted-foreground">订单负责人：</span>{order.contactPerson || "—"}</div>
                {order.notes && <div className="col-span-2"><span className="text-muted-foreground">备注：</span>{order.notes}</div>}
              </div>
            )}

            {open && !editMode && <OrderCustomerPointsPanel
              key={`customer-points:${businessContextKey}:${normalizeSiteId(order.siteId)}`}
              order={order}
              siteId={normalizeSiteId(order.siteId)}
              customerName={customer?.name}
              canUpdate={canUpdateBusiness}
            />}

            {!editMode && <OrderProcessingHistory order={order} shipments={orderShipments} getProduct={getProduct} />}
            {/* ── Items table ── */}
            {(editMode || order.items.length > 0) && <div className="rounded-lg border flex flex-col">
              <div className="px-4 py-2 bg-muted/50 text-xs font-medium text-muted-foreground flex items-center justify-between shrink-0 border-b rounded-t-lg">
                <span>订单商品（{displayItems.length} 条）</span>
                {editMode && editForm && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="text-emerald-600">小计 ¥{displayItemsTotal.toFixed(2)}</span>
                    <span className="text-slate-600">最低回厂价 ¥{displayMinimumReturnTotal.toFixed(2)}</span>
                  </div>
                )}
              </div>

              {editMode ? (
                /* Edit mode: flat table, shipped items shown with lock icon */
                <>
                  <div className="order-edit-list overflow-y-auto" style={{ maxHeight: "22rem" }}>
                    <table className="order-item-table order-item-editor w-full">
                      <thead className="sticky top-0 z-10 bg-white">
                        <tr className="border-b">
                          <th className="text-left px-4 py-2 text-xs text-muted-foreground">商品</th>
                          <th className="text-left px-4 py-2 text-xs text-muted-foreground">缸位</th>
                          <th className="text-right px-4 py-2 text-xs text-muted-foreground">售价</th>
                          <th className="text-right px-4 py-2 text-xs text-muted-foreground">最低回厂价</th>
                          <th className="w-10 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {displayItems.map((item, idx) => {
                          const p = getProduct(item.productId);
                          const s = getAccessibleStockItem(item.stockItemId);
                          const isShipped = shippedItemIds.has(item.stockItemId);
                          const isLost = !!s?.lost;
                          const minReturnPrice = orderItemMinReturnPrice(item, p);
                          const minReturnPriceExempt = isMinimumReturnPriceExempt(item, s);
                          return (
                            <tr key={item.stockItemId ?? idx} className={`border-t ${isShipped ? "bg-purple-50/30" : isLost ? "bg-red-50/40" : ""}`}>
                              <td className="px-4 py-2">
                                <div className="flex items-center gap-2">
                                  <div className="relative size-8 rounded overflow-hidden border bg-muted shrink-0">
                                    {p?.imageUrl
                                      ? <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
                                      : <div className="size-full flex items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
                                    {isLost && <LostItemOverlay compact />}
                                  </div>
                                  <div>
                                    <span className="text-sm">{p?.name ?? "—"}</span>
                                    {s?.code && (
                                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                                        {s.code}
                                      </span>
                                    )}
                                    {isShipped && <span className="ml-2 text-xs text-purple-600 bg-purple-100 px-1 py-0.5 rounded">已出库/发货</span>}
                                    {isLost && <span className="ml-2 text-xs text-red-700 bg-red-100 px-1 py-0.5 rounded">已损耗，需退商品</span>}
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-2 text-sm text-muted-foreground">{s?.tankTransfer?.status === "in_transit" ? "移缸在途" : s?.tankTransfer?.status === "dispatched"
                                ? `在途直接出库 · ${s.tankTransfer.dispatchSiteName || s.tankTransfer.dispatchSiteId || "—"}` : s ? subTankName(s.subTankId) : "—"}</td>
                              <td className="px-4 py-2 text-sm text-right">
                                <Input type="number" amount min={0} value={item.price} aria-label={(p?.name || "商品") + " " + (s?.code || idx + 1) + " 售价"}
                                  onChange={(e) => setEditItemPrice(item.stockItemId, Number(e.target.value))}
                                  disabled={isLost}
                                  className="h-7 w-24 text-sm text-right ml-auto" />
                              </td>
                              <td className="px-4 py-2 text-sm text-right">
                                {minReturnPriceExempt ? (
                                  <div>
                                    <div className="font-medium text-rose-700">疾病价豁免</div>
                                    <div className="text-xs text-muted-foreground">原 ¥{minReturnPrice.toFixed(2)}</div>
                                  </div>
                                ) : `¥${minReturnPrice.toFixed(2)}`}
                              </td>
	                              <td className="px-2 py-2">
	                                {!isShipped && (
	                                  <button type="button" onClick={() => removeEditItem(item.stockItemId)}
	                                    className="text-muted-foreground hover:text-red-500 transition-colors" title={order.items.some((orderItem) => orderItem.stockItemId === item.stockItemId) ? "退商品" : "移除"}>
	                                    <X className="size-4" />
                                    <span className="order-mobile-only">{order.items.some(row => row.stockItemId === item.stockItemId) ? "退商品" : "移除"}</span>
	                                  </button>
	                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {displayItems.length === 0 && (
                          <tr className="border-t">
                            <td colSpan={6} className="px-4 py-6 text-center text-sm text-muted-foreground">暂无商品</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="px-4 py-2.5 border-t bg-muted/10 shrink-0 rounded-b-lg">
                    <button onClick={() => setPickerOpen(true)}
                      className="flex items-center gap-1.5 text-sm text-sky-600 hover:text-sky-700 font-medium">
                      <Plus className="size-4" /> 添加商品
                    </button>
                  </div>
                </>
              ) : (
                /* View mode: items grouped by shipment */
                <div className="min-w-0 rounded-b-lg">
                  <ItemsWithShipments
                    flat
                    order={order}
                    orderShipments={orderShipments}
                    shippedItemIds={shippedItemIds}
                    getProduct={getProduct}
                    getStockItem={getAccessibleStockItem}
                    subTankName={subTankName}
                    onReturnItem={openReturnItem}
                    canReturnItem={canReturnOrderItem}
                  />
                </div>
              )}
            </div>}

                {editMode && <div>{feeContent}</div>}
                {!editMode && <details className="rounded-lg border p-4"><summary className="cursor-pointer text-sm font-medium">订单负责人、批发标记与新客审批</summary><div className="mt-4 space-y-4">

            {order.ownerAssignment && <OrderOwnerAssignmentPanel
              orderId={order.id}
              requestId={order.ownerAssignment.requestId}
              customerLinked={Boolean(order.customerId)}
              viewer={state.user}
              onOrderUpdated={(updated, session) => setState(current => mergeOwnerAssignmentForSession(current, updated, session))}
            />}

            <OrderWholesaleTag
              key={order.id}
              order={order}
              viewer={state.user}
              canUpdate={canUpdateBusiness}
              onOrderUpdated={(updatedOrder, session) => setState((current) => mergeWholesaleOrderTagForSession(current, updatedOrder, session))}
            />

            <OrderAcquisitionTag
              key={`acquisition:${businessContextKey}:${order.source}:${order.isWholesaleOrder}`}
              order={order}
              onCustomerLinked={(change, session) => setState(current => mergeNewCustomerLink(current, change, session))}
              onOrderUpdated={(updatedOrder, session) => setState((current) => !isNewCustomerSessionCurrent(session, current.user) ? current : ({
                ...current,
                orders: mergeNewCustomerApproval(current.orders, updatedOrder),
              }))}
            />

</div></details>}
              </TabsContent>
              <TabsContent value="cashier" forceMount hidden={detailTab !== "cashier"} style={detailTab !== "cashier" ? { display: "none" } : undefined} className="m-0 space-y-5">
                {open && cashierContext === businessContextKey && <OrderCashierPanel key={`cashier:${businessContextKey}`} active={open && detailTab === "cashier"} afterSalesAdjustment={afterSalesAdjustment} order={order} shipments={state.shipments} amountDue={amountDue} canUpdate={canUpdateBusiness} refundAvailable={canRegisterOrderRefund(order, hasActuallyShipped, canUpdateBusiness)} refundSaving={refundSaving} onRefund={() => setRefundOpen(true)}
                  onApplied={(result, session) => applyOrderApiResult(setState, result, { session })}
                  onRecordActualFee={permission.canUpdate && orderShipments.some((shipment) => shipmentHasPendingActualShippingFee(order, shipment)) && !["completed", "cancelled"].includes(order.status) ? () => { setDetailTab("logistics"); openShipmentFee(orderShipments.find((shipment) => shipmentHasPendingActualShippingFee(order, shipment))!); } : undefined}>
                  {!editMode && feeContent}
                </OrderCashierPanel>}
              </TabsContent>
              <TabsContent value="care" className="m-0 space-y-5">
                <OrderCarePanel key={`care:${businessContextKey}`} order={order} canManage={canUpdateBusiness}
                  onCareChange={items => setCareSummary({
                    context: businessContextKey,
                    ids: new Set(items.filter(item => item.care).map(item => item.stockItemId)),
                  })} />
              </TabsContent>
              <TabsContent value="followup" className="m-0 space-y-5">{order.status !== "completed" && <p className="text-sm text-muted-foreground">订单完成后可新增回访，已有回访记录仍可查看。</p>}<OrderFollowupPanel orderId={order.id} siteId={order.siteId || "nanjing"} key={`followup:${businessContextKey}`} allowCreate={canUpdateBusiness && order.status === "completed"} onSaved={onFollowupSaved} /></TabsContent>
              <TabsContent value="logistics" className="m-0 space-y-5">
                {mobileLayout && showShippingTools && <div className="mo-shipping-notes">{fulfillmentNotes}</div>}

              <section aria-label="物流安排" className="space-y-3 rounded-lg border p-4">
                <div className="flex items-center justify-between gap-3"><h3 className="text-base font-semibold">物流安排</h3><Badge variant="outline">{isPickupOrderSource(order.source) ? "上门自提" : "物流发货"}</Badge></div>
                {!isPickupOrderSource(order.source) && <dl className="order-shipping-info grid gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-muted-foreground">预计发货日期</dt><dd className="mt-1 font-medium">{order.plannedShipDate || "未设置"}</dd></div>
                  <div><dt className="text-muted-foreground">计划承运方</dt><dd className="mt-1 font-medium">{order.plannedCarrier || "出库时选择"}</dd></div>
                  <div className="col-span-full"><dt className="text-muted-foreground">收货地址</dt><dd className="mt-1 break-words">{displayAddress || (isPlatformOrderSource(order.source) ? "以平台订单收货地址为准" : "未填写")}</dd></div>
                </dl>}
                <p className="border-t pt-3 text-xs leading-5 text-muted-foreground">{isPickupOrderSource(order.source)
                  ? "可分批自提。每次出库后，先拍摄打包前的鱼只视频，客户取走后再确认自提。"
                  : "可分批出库、发货和签收。实际运费可后补，收退款在收银台办理。"}</p>
              </section>
            {/* ── Items table ── */}
            <div className="rounded-lg border flex flex-col">
              <div className="px-4 py-2 bg-muted/50 text-xs font-medium text-muted-foreground flex flex-wrap gap-2 items-center justify-between shrink-0 border-b rounded-t-lg">
                <span>{isPickupOrderSource(order.source) ? "出库与自提记录" : "出库与发货记录"}（{displayItems.length} 条商品）</span>
                {pendingPicks.length > 0 && <Button type="button" variant="outline"
                  className="min-h-11 text-primary max-sm:w-full" onClick={() => setPickingTarget({ orderId: order.id })}>
                  <Download className="size-4" aria-hidden="true" />
                  {isPickupOrderSource(order.source) ? "待自提出库单" : "待发货出库单"}{pendingPicks.length > 1 && ` · 共 ${pendingPicks.length} 批`}
                </Button>}
                {editMode && editForm && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="text-emerald-600">小计 ¥{displayItemsTotal.toFixed(2)}</span>
                    <span className="text-slate-600">最低回厂价 ¥{displayMinimumReturnTotal.toFixed(2)}</span>
                  </div>
                )}
              </div>

              {editMode ? (
                /* Edit mode: flat table, shipped items shown with lock icon */
                <>
                  <div className="order-edit-list overflow-y-auto" style={{ maxHeight: "22rem" }}>
                    <table className="order-item-table order-item-editor w-full">
                      <thead className="sticky top-0 z-10 bg-white">
                        <tr className="border-b">
                          <th className="text-left px-4 py-2 text-xs text-muted-foreground">商品</th>
                          <th className="text-left px-4 py-2 text-xs text-muted-foreground">缸位</th>
                          <th className="text-right px-4 py-2 text-xs text-muted-foreground">售价</th>
                          <th className="text-right px-4 py-2 text-xs text-muted-foreground">最低回厂价</th>
                          <th className="w-10 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {displayItems.map((item, idx) => {
                          const p = getProduct(item.productId);
                          const s = getAccessibleStockItem(item.stockItemId);
                          const isShipped = shippedItemIds.has(item.stockItemId);
                          const isLost = !!s?.lost;
                          const minReturnPrice = orderItemMinReturnPrice(item, p);
                          const minReturnPriceExempt = isMinimumReturnPriceExempt(item, s);
                          return (
                            <tr key={item.stockItemId ?? idx} className={`border-t ${isShipped ? "bg-purple-50/30" : isLost ? "bg-red-50/40" : ""}`}>
                              <td className="px-4 py-2">
                                <div className="flex items-center gap-2">
                                  <div className="relative size-8 rounded overflow-hidden border bg-muted shrink-0">
                                    {p?.imageUrl
                                      ? <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
                                      : <div className="size-full flex items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
                                    {isLost && <LostItemOverlay compact />}
                                  </div>
                                  <div>
                                    <span className="text-sm">{p?.name ?? "—"}</span>
                                    {s?.code && (
                                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                                        {s.code}
                                      </span>
                                    )}
                                    {isShipped && <span className="ml-2 text-xs text-purple-600 bg-purple-100 px-1 py-0.5 rounded">已出库/发货</span>}
                                    {isLost && <span className="ml-2 text-xs text-red-700 bg-red-100 px-1 py-0.5 rounded">已损耗，需退商品</span>}
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-2 text-sm text-muted-foreground">{s?.tankTransfer?.status === "in_transit" ? "移缸在途" : s?.tankTransfer?.status === "dispatched"
                                ? `在途直接出库 · ${s.tankTransfer.dispatchSiteName || s.tankTransfer.dispatchSiteId || "—"}` : s ? subTankName(s.subTankId) : "—"}</td>
                              <td className="px-4 py-2 text-sm text-right">
                                <Input type="number" amount min={0} value={item.price} aria-label={(p?.name || "商品") + " " + (s?.code || idx + 1) + " 售价"}
                                  onChange={(e) => setEditItemPrice(item.stockItemId, Number(e.target.value))}
                                  disabled={isLost}
                                  className="h-7 w-24 text-sm text-right ml-auto" />
                              </td>
                              <td className="px-4 py-2 text-sm text-right">
                                {minReturnPriceExempt ? (
                                  <div>
                                    <div className="font-medium text-rose-700">疾病价豁免</div>
                                    <div className="text-xs text-muted-foreground">原 ¥{minReturnPrice.toFixed(2)}</div>
                                  </div>
                                ) : `¥${minReturnPrice.toFixed(2)}`}
                              </td>
	                              <td className="px-2 py-2">
	                                {!isShipped && (
	                                  <button type="button" onClick={() => removeEditItem(item.stockItemId)}
	                                    className="text-muted-foreground hover:text-red-500 transition-colors" title={order.items.some((orderItem) => orderItem.stockItemId === item.stockItemId) ? "退商品" : "移除"}>
	                                    <X className="size-4" />
                                    <span className="order-mobile-only">{order.items.some(row => row.stockItemId === item.stockItemId) ? "退商品" : "移除"}</span>
	                                  </button>
	                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {displayItems.length === 0 && (
                          <tr className="border-t">
                            <td colSpan={6} className="px-4 py-6 text-center text-sm text-muted-foreground">暂无商品</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="px-4 py-2.5 border-t bg-muted/10 shrink-0 rounded-b-lg">
                    <button onClick={() => setPickerOpen(true)}
                      className="flex items-center gap-1.5 text-sm text-sky-600 hover:text-sky-700 font-medium">
                      <Plus className="size-4" /> 添加商品
                    </button>
                  </div>
                </>
              ) : (
                /* View mode: items grouped by shipment */
                <div className="min-w-0 rounded-b-lg">
                  <ItemsWithShipments
                    order={order}
                    orderShipments={orderShipments}
                    shippedItemIds={shippedItemIds}
                    getProduct={getProduct}
                    getStockItem={getAccessibleStockItem}
                    subTankName={subTankName}
                    onShipmentAction={permission.canUpdate && !["completed", "cancelled"].includes(order.status) ? openShipmentProgress : undefined}
                    pendingPicks={pendingPicks}
                    onViewPickingSlip={permission.canUpdate ? shipment => setPickingTarget({ orderId: order.id, shipmentId: shipment.id }) : undefined}
                    onEditShipmentFee={permission.canUpdate && !["completed", "cancelled"].includes(order.status) ? openShipmentFee : undefined}
                    onCancelShipment={canUpdateBusiness && !["completed", "cancelled"].includes(order.status) ? cancelShipment : undefined}
                    onCorrectFulfillment={state.user?.role === "admin" ? setFulfillmentCorrectionTarget : undefined}
                    onReturnItem={openReturnItem}
                    canReturnItem={canReturnOrderItem}
                  />
                </div>
              )}
            </div>

              </TabsContent>
            </div>
          </Tabs>

          {(editMode || ((canUpdateBusiness || (detailTab === "logistics" && showShippingTools)) && order.status !== "cancelled" && order.status !== "completed")) && <DialogFooter className="mo-detail-footer flex-wrap items-center gap-2 pt-2 border-t">
            {editMode ? (
              <>
                <Button variant="ghost" onClick={cancelEdit} disabled={editSaving}>取消编辑</Button>
                <div className="flex-1" />
                <Button onClick={saveEdit} disabled={editSaving || Boolean(editBlock)}>{editSaving ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Check className="size-4 mr-1" />}{editSaving ? "正在保存…" : "保存修改"}</Button>
              </>
            ) : (
	              <>
			                {detailTab === "info" && canUpdateBusiness && order.status !== "cancelled" && order.status !== "completed" && order.status !== "damaged" && (
			                  <Button size="sm" variant="outline" className="text-amber-600 border-amber-300 hover:bg-amber-50" onClick={enterEdit}>
	                    编辑订单
                  </Button>
                )}
	                {detailTab === "logistics" && showShippingTools && (
                  <div className="mo-fulfill flex flex-col items-end gap-1">
                    {!mobileLayout && fulfillmentNotes}
                    <Button
                      size="sm"
                      variant="outline"
                      className={canShip ? "text-sky-600 border-sky-300 hover:bg-sky-50" : "text-muted-foreground border-muted"}
                      onClick={() => setShipDialogOpen(true)}
                      disabled={!canShip}
                    >
                      {isPickupOrderSource(order.source)
                        ? <MapPin className="size-3.5 mr-1" />
                        : <Truck className="size-3.5 mr-1" />}
                      {isPickupOrderSource(order.source)
                        ? shippableUnshippedItems.length < (order?.items.length ?? 0) ? "继续出库" : "自提出库"
                        : shippableUnshippedItems.length < (order?.items.length ?? 0) ? "继续出库" : "出库"}
                    </Button>
                  </div>
                )}
                {canUpdateBusiness && order.status !== "cancelled" && order.status !== "completed" && (
                  <div className="mo-completion sm:ml-auto">
                    <OrderCompletionActions
                      key={refundContextKey}
                      showChecksOnOpen={showCompletionChecks}
                      checks={completionChecks}
                      orderNo={order.orderNo}
                      amountDue={amountDue}
                      verifiedNetReceived={completionFinancial.verifiedNetReceived}
                      saving={completionSaving}
                      onNavigate={setDetailTab}
                      onComplete={completeOrder}
                    />
                  </div>
                )}
              </>
            )}
          </DialogFooter>}
        </DialogContent>
      </Dialog>

      <ReturnItemDialog
        open={!!returnItem}
        onOpenChange={(nextOpen) => { if (!nextOpen) setReturnItem(null); }}
        order={order}
        item={returnItem}
        product={returnProduct}
        stock={returnStock}
        saving={returnSaving}
        hasActuallyShipped={hasActuallyShipped}
        onConfirm={submitReturnItem}
      />

      <OrderRefundDialog
        key={refundContextKey}
        order={order}
        open={refundOpen}
        saving={refundSaving}
        onOpenChange={setRefundOpen}
        onConfirm={submitOrderRefund}
      />

      <ShipmentActionDialog
        mode={shipmentActionMode}
        shipment={shipmentAction}
        order={order}
        open={!!shipmentAction}
        saving={shipmentConfirmSaving}
        onOpenChange={(o) => {
          if (!o) {
            shipmentFeeRequestSequence.current += 1;
            setShipmentAction(null);
          }
        }}
        onDelivered={markShipmentDelivered}
        onDamage={canUpdateBusiness ? (shipment) => {
          shipmentFeeRequestSequence.current += 1;
          setShipmentAction(null);
          setDamageShipment(shipment);
        } : undefined}
        onCancelShipment={canUpdateBusiness ? cancelShipment : undefined}
        onConfirmShipment={confirmOutboundShipment}
        onSaveActualShippingFee={saveShipmentActualShippingFee}
        onSavePackingProof={saveShipmentPackingProof}
      />

      {cancelShipmentTarget && <ShipmentCancelDialog
        key={`${cancelShipmentContextKey}:${cancelShipmentTarget.id}`}
        shipmentId={cancelShipmentTarget.id}
        orderVersion={orderSnapshotVersion(state)}
        viewer={state.user}
        canUpdate={canUpdateBusiness}
        onClose={() => setCancelShipmentTarget(null)}
        onApplied={(result, session) => {
          applyOrderApiResult(setState, result, { session, requireExistingShipmentId: cancelShipmentTarget.id });
          toast.success("已取消出库，并按核对结果处理库存");
        }}
      />}

      {fulfillmentCorrectionTarget && state.user?.role === "admin" && <ShipmentFulfillmentCorrectionDialog
        key={`${cancelShipmentContextKey}:${fulfillmentCorrectionTarget.id}`}
        shipmentId={fulfillmentCorrectionTarget.id}
        viewer={state.user}
        onClose={() => setFulfillmentCorrectionTarget(null)}
        onApplied={(result, session) => {
          applyOrderApiResult(setState, { shipment: result.shipment, operationLog: result.operationLog }, {
            session, requireExistingShipmentId: fulfillmentCorrectionTarget.id,
            shouldApply: current => fulfillmentCorrectionCanApply(current.shipments.find(shipment => shipment.id === result.shipment.id), result.shipment),
          });
          toast.success("履约更正已保存，原登记记录已保留");
        }}
      />}

      <ReportDamageDialog
        key={`${businessContextKey}:${damageShipment?.id}`}
        shipment={damageShipment}
        order={order}
        open={!!damageShipment}
        onOpenChange={(o) => { if (!o) setDamageShipment(null); }}
        onSubmit={reportShipmentDamage}
      />

      {open && permission.canUpdate && pickingTarget?.orderId === order.id && <ShipmentPickingSlipDialog
        shipmentId={pickingTarget.shipmentId} orderId={pickingTarget.shipmentId ? undefined : order.id}
        onClose={() => setPickingTarget(null)} />}

      <ShipDialog
        order={order}
        open={shipDialogOpen}
        onOpenChange={setShipDialogOpen}
        onShip={handleShipFromDetail}
        unshippedItems={shippableUnshippedItems}
        getProductName={(pid) => getProduct(pid)?.name ?? "—"}
        getProductSize={(pid) => getProduct(pid)?.size}
        getFishCode={(sid) => getAccessibleStockItem(sid)?.code}
        getTankName={(sid) => {
          const s = getAccessibleStockItem(sid);
          const transfer = getOrderStockTransfer(sid);
          if (transfer?.status === "in_transit") {
            const sourceSite = state.sites.find((site) => site.id === transfer.fromSiteId)?.name ?? transfer.fromSiteId;
            return `来源：${sourceSite} / ${transfer.fromTankName || "原缸位未记录"}`;
          }
          return s ? subTankName(s.subTankId) : "—";
        }}
        getStockLocation={(sid) => stockLocationSnapshot(getAccessibleStockItem(sid), accessibleTankGroups)}
        getStockTransfer={getOrderStockTransfer}
        orderSiteName={state.sites.find((site) => site.id === (order.siteId || "nanjing"))?.name ?? order.siteId ?? "南京"}
        pickupOnly={isPickupOrderSource(order.source)}
      />

      {editMode && (
        <StockPickerDialog
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          excludeIds={excludePickerIds}
          onAdd={addPickerItems}
        />
      )}


    </>
  );
}

// ─── StockPickerDialog ────────────────────────────────────────────────────────

function StockPickerDialog({
  open, onOpenChange, excludeIds, onAdd,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  excludeIds: Set<string>;
  onAdd: (items: OrderPickerItem[]) => void;
}) {
  const { state } = useStore();
  const [groupId, setGroupId] = useState("");
  const [subTankId, setSubTankId] = useState("");
  const [fishCodeInput, setFishCodeInput] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [issuedSlipNo, setIssuedSlipNo] = useState("");
  const [detailStockId, setDetailStockId] = useState<string | null>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (open) {
      setGroupId("");
      setSubTankId("");
      setFishCodeInput("");
      setSearchInput("");
      setPicked(new Set());
      setDetailStockId(null);
      if (clickTimer.current) {
        clearTimeout(clickTimer.current);
        clickTimer.current = null;
      }
    }
  }, [open]);

  const products = useMemo(() => new Map(state.products.map(product => [product.id, product])), [state.products]);
  const getProduct = (id: string) => products.get(id);
  const tanks = useMemo(() => indexOrderTanks(state), [state.tankGroups, state.sites]);
  const tankLabel = (id: string) => tanks.get(id)?.name ?? "未知缸位";

  const latestPhotos = useMemo(() => latestOrderStockPhotos(state.bioRecords), [state.bioRecords]);
  if (!open) return null;

  const getItemIcon = (itemId: string, productId: string) =>
    latestPhotos.get(itemId)?.url ?? getProduct(productId)?.imageUrl ?? "";

  const groupByProduct = (items: typeof state.stock) => {
    const map = new Map<string, typeof items>();
    for (const s of items) {
      const arr = map.get(s.productId) ?? [];
      arr.push(s);
      map.set(s.productId, arr);
    }
    return [...map.entries()];
  };

  const shippedOutStockIds = getInventoryOutStockIds(state);
  const isAvail = (s: StockItem) =>
    !s.sold && !excludeIds.has(s.id) && tanks.has(s.subTankId) && isPhysicallyInTank(s, shippedOutStockIds);
  const unavailableReason = (s: StockItem) => {
    if (excludeIds.has(s.id)) return "已在当前订单或已选列表中";
    if (s.tankTransfer?.status === "in_transit") return "移缸在途，签收入缸后才可选鱼";
    if (s.sold) return "已被订单占用";
    if (!tanks.has(s.subTankId)) return "缸位或场地不可用，请先核对";
    if (!isPhysicallyInTank(s, shippedOutStockIds)) return "已不在缸内或已出库";
    return "不可添加";
  };

  const available = state.stock.filter(isAvail);
  const counts = new Map<string, number>();
  const pickedBySite = new Map<string, number>();
  for (const item of available) {
    counts.set(item.subTankId, (counts.get(item.subTankId) ?? 0) + 1);
    if (picked.has(item.id)) {
      const site = tanks.get(item.subTankId)!.group.siteId!;
      pickedBySite.set(site, (pickedBySite.get(site) ?? 0) + 1);
    }
  }
  const availableGroups = state.tankGroups.filter(g => g.subTanks.some(t => counts.has(t.id)));
  const selectedGroup = availableGroups.find(g => g.id === groupId);
  const availableSubTanks = (selectedGroup?.subTanks ?? []).filter(t => counts.has(t.id));
  const availableItems = subTankId ? available.filter(s => s.subTankId === subTankId) : [];
  const grouped = groupByProduct(availableItems);
  const searchTerm = normalizeSearchText(searchInput);
  const itemMatchesSearch = (s: StockItem) => {
    if (!searchTerm) return false;
    const p = getProduct(s.productId);
    const ctx = tanks.get(s.subTankId);
    return [
      s.code,
      s.id,
      s.notes,
      p?.name,
      p?.size,
      p?.origin,
      ctx?.name,
      ctx?.group.name,
      ctx?.tank.name,
      ctx ? `${ctx.group.name}/${ctx.tank.name}` : "",
      ctx ? `${ctx.group.name}${ctx.tank.name}` : "",
    ].some((value) => normalizeSearchText(value).includes(searchTerm));
  };
  const searchItems = searchTerm ? available.filter(itemMatchesSearch).sort((a, b) =>
    tankLabel(a.subTankId).localeCompare(tankLabel(b.subTankId), "zh-Hans-CN") ||
    (getProduct(a.productId)?.name ?? "").localeCompare(getProduct(b.productId)?.name ?? "", "zh-Hans-CN") ||
    String(a.code ?? "").localeCompare(String(b.code ?? ""), "zh-Hans-CN")
  ) : [];
  const groupedSearchItems = groupByProduct(searchItems);

  const toggleFish = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const handleFishClick = (id: string, clickCount: number) => {
    if (clickCount >= 2) {
      if (clickTimer.current) {
        clearTimeout(clickTimer.current);
        clickTimer.current = null;
      }
      setDetailStockId(id);
      return;
    }
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => {
      toggleFish(id);
      clickTimer.current = null;
    }, 220);
  };

  const matchesFishCode = (stock: StockItem, code: string, partial = false) => {
    const normalizedCode = normalizeFishCode(code);
    if (!normalizedCode) return false;
    const tokens = [stock.code, stock.id].map(normalizeFishCode).filter(Boolean);
    return partial
      ? tokens.some((token) => token.includes(normalizedCode))
      : tokens.some((token) => token === normalizedCode);
  };

  const pickByFishCode = () => {
    const codes = splitFishCodeInput(fishCodeInput || searchInput);
    if (codes.length === 0) {
      toast.error("请输入编号");
      return;
    }

    const nextPicked = new Set(picked);
    const added: string[] = [];
    const skipped: string[] = [];
    const errors: string[] = [];
    let firstAdded: StockItem | null = null;

    for (const code of codes) {
      const exactMatches = state.stock.filter((stock) => matchesFishCode(stock, code));
      const codeMatches = exactMatches.length > 0
        ? exactMatches
        : state.stock.filter((stock) => matchesFishCode(stock, code, true));
      const availableMatches = codeMatches.filter(isAvail);

      if (availableMatches.length === 1) {
        const match = availableMatches[0];
        if (nextPicked.has(match.id)) {
          skipped.push(code);
          continue;
        }
        nextPicked.add(match.id);
        added.push(match.code?.trim() || code);
        firstAdded = firstAdded ?? match;
        continue;
      }

      if (availableMatches.length > 1) {
        errors.push(`编号「${code}」对应 ${availableMatches.length} 条可售鱼，请从搜索结果或缸位列表点选`);
        continue;
      }

      if (codeMatches.some((stock) => excludeIds.has(stock.id))) {
        errors.push(`编号「${code}」${unavailableReason(codeMatches.find((stock) => excludeIds.has(stock.id))!)}`);
        continue;
      }

      if (codeMatches.length > 0) {
        errors.push(`编号「${code}」对应的鱼${unavailableReason(codeMatches[0])}`);
      } else {
        errors.push(`未找到编号「${code}」`);
      }
    }

    if (added.length > 0) {
      setPicked(nextPicked);
      if (firstAdded) {
        const nextGroup = state.tankGroups.find((group) =>
          group.subTanks.some((tank) => tank.id === firstAdded?.subTankId)
        );
        if (nextGroup) setGroupId(nextGroup.id);
        setSubTankId(firstAdded.subTankId);
      }
      setFishCodeInput("");
      toast.success(`已按编号选择 ${added.length} 条鱼`);
    }

    if (skipped.length > 0 && added.length === 0 && errors.length === 0) {
      toast.info(`编号「${skipped.join("、")}」已在当前订单或已选列表中`);
    }

    if (errors.length > 0) {
      const message = errors.slice(0, 3).join("；");
      toast.error(errors.length > 3 ? `${message}；还有 ${errors.length - 3} 个问题` : message);
    }
  };

  const selectAll = () =>
    setPicked((current) => new Set([...current, ...availableItems.map((s) => s.id)]));
  const selectAllSearchResults = () =>
    setPicked((current) => new Set([...current, ...searchItems.map((s) => s.id)]));
  const clearAll = () => setPicked(new Set());

  const confirm = () => {
    const unavailableIds = Array.from(picked).filter((stockItemId) => !state.stock.some((stock) => stock.id === stockItemId && isAvail(stock)));
    if (unavailableIds.length > 0) {
      toast.error("已选商品已售、移缸在途或库存状态有变化，请重新选择商品");
      return;
    }
    const items = Array.from(picked).map((stockItemId) => {
      const s = state.stock.find((x) => x.id === stockItemId)!;
      return {
        stockItemId,
        productId: s.productId,
        price: s.basePrice ?? getProduct(s.productId)?.defaultPrice ?? 0,
        minReturnPrice: productMinReturnPrice(getProduct(s.productId)),
        ...(s.status === "sick" ? {
          minReturnPriceExempt: true,
          minReturnPriceExemptReason: "sick" as const,
        } : {}),
        commissionRate: 0,
      };
    });
    onAdd(items);
    onOpenChange(false);
  };

  const statusLabel = (st: string) =>
    st === "healthy" ? "正常" : st === "sick" ? "疾病" : "开口";

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="order-stock-picker max-w-2xl max-h-[86vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>选择商品</DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1 min-h-0">

          <div className="rounded-lg border bg-muted/20 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <Label className="text-xs font-medium text-muted-foreground">搜索商品或按编号选鱼</Label>
              {picked.size > 0 && (
                <span className="text-xs font-medium text-emerald-600">已选 {picked.size} 条</span>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="relative min-w-0">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={(event) => {
                    setSearchInput(event.target.value);
                    setFishCodeInput(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      pickByFishCode();
                    }
                  }}
                  placeholder="搜索场地 / 缸位 / 商品名 / 编号 / 备注"
                  className="h-9 pl-9"
                />
              </div>
              <Button type="button" variant="outline" size="sm" onClick={pickByFishCode}>
                <Check className="size-4" />
                编号选中
              </Button>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              可跨场地选鱼，切换缸位会保留已选。多个编号用空格隔开，按回车选中。
            </p>
          </div>

          {searchTerm && (
            <div className="flex flex-col gap-2 rounded-lg border bg-white">
              <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
                <div className="min-w-0 text-xs font-medium text-muted-foreground">
                  搜索结果 <span className="text-foreground">{searchItems.length}</span> 条
                </div>
                <div className="flex items-center gap-3">
                  {searchItems.length > 0 && (
                    <button
                      type="button"
                      onClick={selectAllSearchResults}
                      className="text-xs font-medium text-sky-600 hover:underline"
                    >
                      全选结果
                    </button>
                  )}
                  {picked.size > 0 && (
                    <button
                      type="button"
                      onClick={clearAll}
                      className="text-xs text-muted-foreground hover:underline"
                    >
                      清除已选
                    </button>
                  )}
                </div>
              </div>
              {searchItems.length === 0 ? (
                <div className="px-3 py-5 text-center text-sm text-muted-foreground">
                  没有匹配的可售鱼
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto divide-y">
                  {groupedSearchItems.map(([productId, stockItems]) => {
                    const p = getProduct(productId);
                    const selectedCount = stockItems.filter((s) => picked.has(s.id)).length;
                    return (
                      <div key={productId} className="p-3">
                        <div className="mb-2 flex items-center gap-2">
                          <div className="size-7 shrink-0 overflow-hidden rounded border bg-muted">
                            {p?.imageUrl
                              ? <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
                              : <div className="flex size-full items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="text-sm font-medium">{p?.name ?? productId}</span>
                            {(p?.size || p?.origin) && (
                              <span className="ml-2 text-xs text-muted-foreground">
                                {[p?.size, p?.origin].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 text-xs text-muted-foreground">×{stockItems.length}</span>
                          {selectedCount > 0 && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">+{selectedCount}</span>
                          )}
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {stockItems.map((s) => {
                            const iconUrl = getItemIcon(s.id, s.productId);
                            const isSel = picked.has(s.id);
                            return (
                              <button
                                key={s.id}
                                type="button"
                                onClick={(event) => handleFishClick(s.id, event.detail)}
                                className={`grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-2 rounded-md border p-2 text-left transition hover:bg-muted/40 ${
                                  isSel ? "border-emerald-500 bg-emerald-50" : "border-border"
                                }`}
                                title="单击选择，双击查看/修改"
                              >
                                <span className={`relative size-10 overflow-hidden rounded bg-muted ${isSel ? "ring-2 ring-emerald-500 ring-offset-1" : statusRingClass(s.status)}`}>
                                  {iconUrl
                                    ? <ImageWithFallback src={iconUrl} alt="" className="size-full object-cover" />
                                    : <span className="flex size-full items-center justify-center"><Fish className="size-3 text-muted-foreground" /></span>}
                                  {isSel && (
                                    <span className="absolute inset-0 flex items-center justify-center bg-emerald-500/40">
                                      <Check className="size-4 text-white drop-shadow" />
                                    </span>
                                  )}
                                </span>
                                <span className="min-w-0">
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    {s.code && (
                                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
                                        {s.code}
                                      </span>
                                    )}
                                    <span className="truncate text-xs text-muted-foreground">{statusLabel(s.status)}</span>
                                  </span>
                                  <span className="mt-1 block truncate text-xs text-muted-foreground">{tankLabel(s.subTankId)}</span>
                                  {s.notes && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{s.notes}</span>}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Step 1: 缸组 */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-medium text-muted-foreground">① 选择缸组</div>
            {availableGroups.length === 0 ? (
              <div className="text-sm text-muted-foreground py-2">暂无可售库存</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {availableGroups.map((g) => (
                  <button
                    key={g.id}
                    onClick={() => { setGroupId(g.id); setSubTankId(""); }}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium border transition-colors ${
                      groupId === g.id
                        ? "bg-sky-600 text-white border-sky-600"
                        : "bg-background border-border hover:bg-muted"
                    }`}
                  >
                    {orderGroupLabel(state, g)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Step 2: 子缸 */}
          {groupId && (
            <div className="flex flex-col gap-2">
              <div className="text-xs font-medium text-muted-foreground">② 选择子缸</div>
              <div className="flex flex-wrap gap-2">
                {availableSubTanks.map((t) => {
                  const cnt = counts.get(t.id);
                  return (
                    <button
                      key={t.id}
                      onClick={() => { setSubTankId(t.id); }}
                      className={`px-3 py-1.5 rounded-md text-sm font-medium border transition-colors flex items-center gap-1.5 ${
                        subTankId === t.id
                          ? "bg-sky-500 text-white border-sky-500"
                          : "bg-background border-border hover:bg-muted"
                      }`}
                    >
                      {t.name}
                      <span className={`text-[10px] px-1 py-0.5 rounded-full font-semibold ${
                        subTankId === t.id ? "bg-white/30 text-white" : "bg-sky-100 text-sky-700"
                      }`}>{cnt}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 3: 生物选择 */}
          {subTankId && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-muted-foreground">③ 选择鱼只</div>
                <div className="flex items-center gap-3">
                  <button onClick={selectAll} className="text-xs text-sky-600 hover:underline">全选本缸</button>
                  {picked.size > 0 && (
                    <button onClick={clearAll} className="text-xs text-muted-foreground hover:underline">清空全部</button>
                  )}
                </div>
              </div>
              {availableItems.length === 0 ? (
                <div className="text-sm text-muted-foreground text-center py-6 border rounded-lg">该子缸暂无可售商品</div>
              ) : (
                <div className="rounded-lg border overflow-hidden divide-y">
                  {grouped.map(([productId, stockItems]) => {
                    const p = getProduct(productId);
                    const selCount = stockItems.filter((s) => picked.has(s.id)).length;
                    return (
                      <div key={productId} className="p-3">
                        <div className="flex items-center gap-2 mb-2.5">
                          <div className="size-7 rounded overflow-hidden border bg-muted shrink-0">
                            {p?.imageUrl
                              ? <ImageWithFallback src={p.imageUrl} alt="" className="size-full object-cover" />
                              : <div className="size-full flex items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
                          </div>
                          <div className="flex-1 min-w-0">
                            <span className="text-sm font-medium">{p?.name ?? productId}</span>
                            {(p?.size || p?.origin) && (
                              <span className="ml-2 text-xs text-muted-foreground">
                                {[p?.size, p?.origin].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-muted-foreground shrink-0">×{stockItems.length}</span>
                          {selCount > 0 && (
                            <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-semibold">+{selCount}</span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5 pl-9">
                          {stockItems.map((s) => {
                            const iconUrl = getItemIcon(s.id, s.productId);
                            const isSel = picked.has(s.id);
                            return (
                              <button
                                key={s.id}
                                onClick={(event) => handleFishClick(s.id, event.detail)}
                                className={`relative size-10 rounded overflow-hidden bg-muted transition-all cursor-pointer hover:opacity-80 ${
                                  isSel ? "ring-2 ring-emerald-500 ring-offset-1" : statusRingClass(s.status)
                                }`}
	                                title={`${p?.name ?? ""}${s.code ? ` · 编号：${s.code}` : ""} · ${statusLabel(s.status)}${s.notes ? " · " + s.notes : ""}（单击选择，双击查看/修改）`}
                              >
	                                {iconUrl
	                                  ? <ImageWithFallback src={iconUrl} alt="" className="size-full object-cover" />
	                                  : <div className="size-full flex items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
	                                {s.code && (
	                                  <span className="absolute inset-x-0 bottom-0 z-20 truncate bg-black/65 px-0.5 text-center text-[9px] font-semibold leading-3 text-white">
	                                    {s.code}
	                                  </span>
	                                )}
	                                {isSel && (
	                                  <div className="absolute inset-0 z-10 bg-emerald-500/40 flex items-center justify-center">
	                                    <Check className="size-4 text-white drop-shadow" />
	                                  </div>
	                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!groupId && availableGroups.length > 0 && (
            <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded-lg">
              请先选择缸组
            </div>
          )}
          {groupId && !subTankId && (
            <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded-lg">
              请选择子缸
            </div>
          )}
        </div>

        <DialogFooter className="pt-3 border-t">
          {pickedBySite.size > 0 && (
            <span className="mr-auto self-center text-xs text-muted-foreground" aria-live="polite">
              {Array.from(pickedBySite, ([id, count]) => `${siteName(state, id)} ${count} 条`).join(" · ")}
            </span>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={confirm} disabled={picked.size === 0}>
            <Plus className="size-4 mr-1" />
            添加{picked.size > 0 ? ` ${picked.size} 条` : ""}商品
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <TransferSlipDialog no={issuedSlipNo} onClose={() => setIssuedSlipNo("")} />
    <StockPickerBioDialog
      setIssuedSlipNo={setIssuedSlipNo}
      stockItemId={detailStockId}
      open={!!detailStockId}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setDetailStockId(null);
      }}
    />
    </>
  );
}

// ─── NewOrderDialog ───────────────────────────────────────────────────────────

function NewOrderDialog({
  open, onOpenChange, onCreated,
}: { open: boolean; onOpenChange: (o: boolean) => void; onCreated?: (orderId: string) => void }) {
  const { state, activeSiteId, setState } = useStore();
  const permission = usePermission("orders");
  const customerPermission = usePermission("customers");
  const today = todayDateString();
  const currentUsername = state.user?.username ?? "";
  const personnel = state.personnel ?? [];
  const defaultContactPersonnelId = state.user?.account?.personnelId || getDefaultContactPersonnel(personnel, currentUsername)?.id || "";
  const [selectedCustomerId, setCustomerId] = useState("");
  const [date, setDate] = useState(today);
  const [source, setSource] = useState("");
  const platformOrder = isPlatformOrderSource(source);
  const customerId = platformOrder ? "" : selectedCustomerId;
  const selectedCustomer = useMemo(
    () => (state.customers ?? []).find((customer) => customer.id === customerId),
    [state.customers, customerId]
  );
  const service = useOrderCustomerService(open ? customerId : "", activeSiteId, {
    include: "vouchers", orderSource: source, customerType: selectedCustomer?.customerType,
  });
  const [selectedVoucher, setSelectedVoucher] = useState<OrderVoucher | null>(null);
  useEffect(() => { setSelectedVoucher(null); }, [open, customerId, activeSiteId]);
  const ownerCandidates = useOrderOwnerCandidates(activeSiteId, state.user, open && (platformOrder || !state.user?.account?.personnelId), personnel, defaultContactPersonnelId);
  const [platformOrderNo, setPlatformOrderNo] = useState("");
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [stepError, setStepError] = useState("");
  const [plannedCarrier, setPlannedCarrier] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [shippingAddress, setShippingAddress] = useState("");
  const [plannedShipDate, setPlannedShipDate] = useState("");
  const [contactPersonnelId, setContactPersonnelId] = useState(defaultContactPersonnelId);
  const [notes, setNotes] = useState("");
  const [careStockId, setCareStockId] = useState("");
  const [selectedItems, setSelectedItems] = useState<Map<string, {
    care?: OrderItem["care"];
    price: number;
    minReturnPrice: number;
    minReturnPriceExempt?: boolean;
    minReturnPriceExemptReason?: "sick";
  }>>(new Map());
  const [shippingFeeMode, setShippingFeeMode] = useState<ShippingFeeMode>("prepaid");
  const [shippingSettlementTiming, setShippingSettlementTiming] = useState<ShippingSettlementTiming>("after_shipping");
  const [shippingFee, setShippingFee] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [creating, setCreating] = useState(false);
  const createLock = useRef(false);

  useEffect(() => {
    if (open && !contactPersonnelId && ownerCandidates.currentPersonnelId) setContactPersonnelId(ownerCandidates.currentPersonnelId);
  }, [open, contactPersonnelId, ownerCandidates.currentPersonnelId]);

  useEffect(() => {
    if (open) {
      setCustomerId(""); setDate(today); setSource(""); setPlatformOrderNo(""); setStep(1); setStepError(""); setPlannedCarrier(""); setShippingAddress(""); setPlannedShipDate(""); setContactPersonnelId(defaultContactPersonnelId); setNotes("");
      setSelectedItems(new Map());
      setCareStockId("");
      setShippingFeeMode("prepaid"); setShippingSettlementTiming("after_shipping"); setShippingFee(0); setDiscount(0);
      setPickerOpen(false);
      setCustomerDialogOpen(false);
      setSubmitAttempted(false);
    }
  }, [open, defaultContactPersonnelId, today]);

  const getProduct = (id: string) => state.products.find((p) => p.id === id);
  const selectedCustomerAddress = String(selectedCustomer?.address ?? "").trim();
  const pickupOrder = isPickupOrderSource(source);
  const isWholesaleOrder = source === "批发";
  const shippingCarriers = configuredShippingCarriers(state.systemSettings);
  const packagingFee = configuredOrderPackagingFee(state.systemSettings);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [step]);

  const goToStep = (next: 1 | 2 | 3) => {
    setStepError("");
    setSubmitAttempted(false);
    setStep(next);
  };

  const chooseSource = (nextSource: string) => {
    if (source !== nextSource) {
      setSource(nextSource);
      setCustomerId("");
      setPlatformOrderNo("");
      setShippingAddress("");
      setPlannedCarrier("");
      setShippingFeeMode(isPickupOrderSource(nextSource) ? "collect" : "prepaid");
      setShippingSettlementTiming("after_shipping");
      setShippingFee(0);
    }
    setStep(2);
    setStepError("");
    setSubmitAttempted(false);
  };

  const subTankName = (id: string) => subTankNameFromState(state, id);

  const addFromPicker = (items: OrderPickerItem[]) => {
    setSelectedItems((prev) => {
      const next = new Map(prev);
      for (const { stockItemId, price, minReturnPrice, minReturnPriceExempt, minReturnPriceExemptReason } of items) {
        if (!next.has(stockItemId)) {
          next.set(stockItemId, {
            price: normalizeMoneyAmount(price),
            minReturnPrice: normalizeMinReturnPrice(minReturnPrice),
            ...(minReturnPriceExempt ? {
              minReturnPriceExempt: true,
              minReturnPriceExemptReason: minReturnPriceExemptReason ?? "sick",
            } : {}),
          });
        }
      }
      return next;
    });
  };

  const setItemPrice = (stockItemId: string, price: number) =>
    setSelectedItems((prev) => {
      const current = prev.get(stockItemId) ?? { price: 0, minReturnPrice: 0 };
      return new Map(prev).set(stockItemId, { ...current, price });
    });

  const removeItem = (stockItemId: string) =>
    setSelectedItems((prev) => { const n = new Map(prev); n.delete(stockItemId); return n; });

  const setItemCare = (care: OrderItem["care"]) => {
    setSelectedItems(prev => {
      const item = prev.get(careStockId);
      return item ? new Map(prev).set(careStockId, { ...item, care }) : prev;
    });
    setCareStockId("");
  };

  const itemsTotal = Array.from(selectedItems.values()).reduce((s, item) => s + item.price, 0);
  const minimumReturnTotal = orderMinimumReturnTotal(Array.from(selectedItems.values()));
  const voucher = service.vouchers?.find(row => row.id === selectedVoucher?.id && row.amount === selectedVoucher.amount);
  const voucherError = selectedVoucher && (!voucher ? "请重新选择抵扣券" :
    voucherBlock(voucher.amount, itemsTotal, discount, minimumReturnTotal));
  const totalDiscount = normalizeMoneyAmount(discount) + (voucher?.amount ?? 0);
  const goodsNetTotal = orderGoodsNetTotal(itemsTotal, totalDiscount);
  const belowMinimumReturn = selectedItems.size > 0 && goodsNetTotal <= minimumReturnTotal;
  const shippingDeferred = shippingFeeMode === "prepaid" && !pickupOrder && shippingSettlementTiming === "after_shipping";
  const customerShippingFee = shippingFeeMode === "prepaid" && !pickupOrder && !shippingDeferred ? shippingFee : 0;
  const amountDue = itemsTotal + customerShippingFee + packagingFee - totalDiscount;
  const contactOptions = ownerCandidates.options;
  const actorId = state.user?.account?.personnelId || ownerCandidates.currentPersonnelId;
  const actorName = personnel.find(person => person.id === actorId)?.name || contactOptions.find(person => person.id === actorId)?.name || currentUsername;
  const ownerLookup = customerId && !actorId && !service.loading && !service.error && (!service.owner || service.owner.isMine)
    ? { ...service, loading: ownerCandidates.loading, error: ownerCandidates.loading ? "" : ownerCandidates.error || "无法核对登记人，请确认当前账号已关联员工。", retry: ownerCandidates.retry }
    : service;
  const ownerBlock = customerServiceBlock(ownerLookup, "create", actorId);
  const customerBlock = customerId ? ownerBlock || orderMembershipBlock(service, isWholesaleOrder) : "";
  const selectedContactPersonnel = platformOrder ? contactOptions.find(person => person.id === contactPersonnelId)
    : !customerId || ownerBlock || !actorId ? undefined : {
      id: actorId, name: service.owner?.ownerName || actorName, username: currentUsername,
    };
  const contactPerson = selectedContactPersonnel?.name ?? "";

  const createCustomer = async (customer: Customer) => {
    if (!customerPermission.requirePermission("create")) return false;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, state.user)) {
      toast.error("登录状态已变化，请重新登录。");
      return false;
    }
    const nextCustomer = { ...customer, id: customer.id || uid() };
    let createdCustomer = nextCustomer;
    try {
      const result = await postOrderApi("customers/create", {
        customer: nextCustomer,
        operator: state.user?.username ?? "system",
      });
      if (!isNewCustomerSessionCurrent(session)) return false;
      createdCustomer = (result.customer ?? nextCustomer) as Customer;
      setState((current) => {
        if (!isNewCustomerSessionCurrent(session, current.user)) return current;
        const currentSources = current.customerSources ?? [];
        const nextSources = Array.isArray(result.customerSources)
          ? result.customerSources
          : createdCustomer.source && !currentSources.includes(createdCustomer.source)
            ? [...currentSources, createdCustomer.source]
            : currentSources;
        const nextCustomers = Array.isArray(result.customers)
          ? result.customers
          : [...(current.customers ?? []).filter((item) => item.id !== createdCustomer.id), createdCustomer];
        return {
          ...current,
          customerSources: nextSources,
          customers: nextCustomers,
          operationLogs: mergeOperationLog(current, result.operationLog),
        };
      });
    } catch (error) {
      if (isNewCustomerSessionCurrent(session)) toast.error(error instanceof Error ? error.message : "新增客户失败，请重试");
      return false;
    }
    setStepError("");
    setCustomerId(createdCustomer.id);
    toast.success(`客户「${createdCustomer.name}」已新增`);
    return true;
  };

  const changeOrderDate = (newDate: string) => {
    if (newDate && newDate > today) {
      toast.error("下单日期不能晚于今天");
      return;
    }
    setDate(newDate);
    if (plannedShipDate && plannedShipDate < newDate) setPlannedShipDate("");
  };
  const changePlannedShipDate = (newDate: string) => {
    if (date && newDate && newDate < date) {
      toast.error("预计发货日期不能早于下单日期");
      return;
    }
    setPlannedShipDate(newDate);
  };

  const basicError = () => {
    if (!source.trim()) return "请选择订单类型";
    if (!platformOrder && !customerId) return "请选择客户";
    if (platformOrder && !platformOrderNo.trim()) return `请填写${platformOrderNoLabel(source)}`;
    if (!date) return "请选择下单日期";
    if (date > today) return "下单日期不能晚于今天";
    if (customerBlock) return customerBlock;
    if (!selectedContactPersonnel) return platformOrder ? "请选择订单负责人" : "无法核对登记人，请刷新重试";
    if (selectedItems.size === 0) return "请至少添加一条商品";
    if ([...selectedItems.values()].some(item => !Number.isFinite(item.price) || item.price < 0)) return "请填写有效的商品售价";
    if (!Number.isFinite(discount) || discount < 0) return "请填写有效的折扣金额";
    if (voucherError) return voucherError;
    if (amountDue < 0) return "折扣过大，订单应收不能为负数";
    if (belowMinimumReturn) return `商品折后金额必须高于最低回厂价合计 ¥${minimumReturnTotal.toFixed(2)}`;
    const shippedOutStockIds = getInventoryOutStockIds(state);
    if ([...selectedItems.keys()].some(id => {
      const stock = state.stock.find(item => item.id === id);
      return !stock || stock.sold || !isPhysicallyInTank(stock, shippedOutStockIds);
    })) return "已选商品已售、移缸在途或库存状态有变化，请重新选择商品";
    return "";
  };
  const continueToShipping = () => {
    setSubmitAttempted(true);
    const error = basicError();
    if (error) { setStepError(error); return; }
    goToStep(3);
  };

  const save = async () => {
    if (createLock.current || step !== 3) return;
    if (!permission.requirePermission("create")) return;
    setSubmitAttempted(true);
    const error = basicError();
    if (error) { setStep(2); setStepError(error); return; }
    if (!pickupOrder && !shippingCarriers.some(carrier => carrier.name === plannedCarrier)) return setStepError("请选择发货物流");
    if (!pickupOrder && !plannedShipDate) return setStepError("请选择预计发货日期");
    if (plannedShipDate && plannedShipDate < date) return setStepError("预计发货日期不能早于下单日期");
    if (!pickupOrder && shippingFeeMode === "prepaid" && shippingSettlementTiming === "before_shipping" && normalizedPositiveShippingFee(shippingFee) === null) return setStepError("先结算运费时，请填写大于 0 且最多两位小数的预计运费");
    if (!Number.isFinite(shippingFee) || shippingFee < 0) return setStepError("请填写有效的预计运费");
    const items: OrderItem[] = Array.from(selectedItems.entries()).map(([stockItemId, draft]) => {
      const s = state.stock.find((x) => x.id === stockItemId)!;
      return {
        stockItemId,
        productId: s.productId,
        price: normalizeMoneyAmount(draft.price),
        ...(draft.care ? { care: draft.care } : {}),
        minReturnPrice: normalizeMinReturnPrice(draft.minReturnPrice),
        ...(draft.minReturnPriceExempt ? {
          minReturnPriceExempt: true,
          minReturnPriceExemptReason: "sick" as const,
        } : {}),
        commissionRate: 0,
      };
    });
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, state.user)) return toast.error("登录状态已变化，请重新登录。");
    createLock.current = true; setCreating(true);
    let createdOrderNo = "";
    let createdOrderId = "";
    let pendingOwner = "";
    try {
      const result = await postOrderApi("orders/create", {
        orderFormSchemaVersion: 4,
        shippingSettlementVersion: 1,
        siteId: activeSiteId,
        customerId,
        ...(customerId ? { expectedServiceOwnerId: service.owner?.ownerId ?? "" } : {}),
        date,
        source: source.trim(),
        isWholesaleOrder,
        platformOrderNo: platformOrder ? platformOrderNo.trim() : "",
        douyinOrderNo: source === "平台下单" ? platformOrderNo.trim() : "",
        plannedCarrier: pickupOrder ? "" : plannedCarrier,
        shippingAddress: isAddressOrderSource(source) ? shippingAddress.trim() : "",
        plannedShipDate: pickupOrder ? "" : plannedShipDate,
        contactPersonnelId: selectedContactPersonnel!.id,
        contactPerson: selectedContactPersonnel!.name.trim(),
        items,
        shippingFeeMode: pickupOrder ? "collect" : shippingFeeMode,
        shippingFee: pickupOrder || shippingDeferred ? 0 : shippingFee,
        ...(!pickupOrder && shippingFeeMode === "prepaid" ? { shippingSettlementTiming } : {}),
        discount,
        ...(voucher ? { voucherId: voucher.id } : {}),
        notes,
        operator: state.user?.username ?? "system",
      }, state);
      if (!isNewCustomerSessionCurrent(session)) return;
      applyOrderApiResult(setState, result, { session: session! });
      createdOrderNo = result.order?.orderNo ?? "";
      createdOrderId = result.order?.id ?? "";
      pendingOwner = result.order?.ownerAssignment?.status === "pending" ? result.order.ownerAssignment.toName : "";
    } catch (error) {
      if (!isNewCustomerSessionCurrent(session)) return;
      if (customerId && error instanceof OrderApiError && [403, 409].includes(error.status)) {
        service.retry();
        goToStep(2);
      }
      toast.error(error instanceof Error ? error.message : "创建失败，请重试");
      return;
    } finally {
      createLock.current = false; setCreating(false);
    }
    onOpenChange(false);
    if (createdOrderId) onCreated?.(createdOrderId);
    toast.success(`${createdOrderNo ? `订单 ${createdOrderNo} 已创建` : "订单已创建"}${pendingOwner ? `，等待${pendingOwner}确认接手；确认前仍由你负责` : ""}`);
  };

  const excludeIds = useMemo(() => new Set(selectedItems.keys()), [selectedItems]);
  const selectedRows = useMemo(() => (
    Array.from(selectedItems.entries()).flatMap(([stockItemId, draftItem]) => {
      const stockItem = state.stock.find((item) => item.id === stockItemId);
      if (!stockItem) return [];
      const product = state.products.find((item) => item.id === stockItem.productId);
      const minReturnPrice = normalizeMinReturnPrice(draftItem.minReturnPrice);
      const minReturnPriceExempt = isMinimumReturnPriceExempt(draftItem, stockItem);
      return [{ stockItemId, stockItem, product, draftItem, minReturnPrice, minReturnPriceExempt }];
    })
  ), [selectedItems, state.stock, state.products]);

  const careRow = careStockId ? selectedRows.find(row => row.stockItemId === careStockId) : null;
  const careButton = (id: string, care: OrderItem["care"]) => (
    <OrderCareDraftButton care={care} onClick={() => setCareStockId(id)} />
  );

  const stepLabels = ["选择类型", "基本信息与商品", "发货方式"];
  return (
    <>
      <Dialog open={open} onOpenChange={next => { if (!creating) onOpenChange(next); }}>
        <DialogContent aria-describedby={undefined}
          className={`new-order-dialog fishroom-fullscreen-dialog flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 bg-card p-0 sm:max-h-[90dvh] sm:w-[92vw] sm:rounded-xl sm:border sm:p-0 ${step === 1 ? "sm:h-auto sm:max-w-[900px]" : "sm:h-[90dvh] sm:max-w-[1160px]"}`}>
          <DialogHeader className="shrink-0 border-b bg-card px-4 py-4 pr-12 text-left sm:px-6 sm:pr-14">
            <DialogTitle className="text-lg">新建销售订单</DialogTitle>
            <ol className="new-order-stepper mt-3 flex items-center gap-1 sm:gap-3" aria-label="新建订单流程">
              {stepLabels.map((label, index) => {
                const number = (index + 1) as 1 | 2 | 3;
                return <li key={label} className="flex min-w-0 items-center gap-1 sm:gap-3" aria-current={step === number ? "step" : undefined}>
                  {index > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  <button type="button" disabled={creating || number > step} onClick={() => goToStep(number)} className={`new-order-step inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs sm:text-sm ${step === number ? "font-semibold text-primary" : "text-muted-foreground"}`}>
                    <span className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] ${step === number ? "bg-primary text-primary-foreground" : number < step ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>{number < step ? <Check className="size-3" aria-hidden="true" /> : number}</span>
                    <span className="mo-step-full">{label}</span>
                    <span className="mo-step-short">{["类型", "客户与商品", "发货"][index]}</span>
                  </button>
                </li>;
              })}
            </ol>
          </DialogHeader>

          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-card">
          {step === 1 ? (
            <section aria-label="选择订单类型" className="px-4 py-5 sm:px-6 sm:py-6">
              <h3 className="text-base font-semibold">选择订单类型</h3>
              <p className="mt-1 text-sm text-muted-foreground">{source ? "更换订单类型后，需重新填写客户或平台单号，并重新设置发货信息和运费。" : "零售订单按来源选择，批发订单直接选“批发”。"}</p>
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {NEW_ORDER_SOURCE_CHOICES.map((choice) => {
                  const SourceIcon = choice.icon;
                  return <button key={choice.value} type="button" onClick={() => chooseSource(choice.value)} aria-pressed={source === choice.value} data-source={choice.value}
                    className="new-order-source-card group flex min-h-24 items-center gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                    <span className="new-order-source-icon flex size-11 shrink-0 items-center justify-center rounded-lg"><SourceIcon className="size-5" aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2"><span className="text-base font-semibold">{choice.label}</span>{choice.value !== "批发" && <span className="text-xs opacity-85">零售</span>}</span>
                      <span className="mt-1 block text-xs leading-5 text-muted-foreground">{choice.description}</span>
                    </span>
                    {source === choice.value ? <Check className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
                  </button>;
                })}
              </div>
            </section>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2 sm:px-6">
                <div className="flex items-center gap-2 text-sm"><span className="font-semibold">{orderSourceLabel(source)}</span><span className="text-muted-foreground">· {isWholesaleOrder ? "批发订单" : "零售订单"}</span></div>
                <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={() => goToStep(1)}>更换类型</Button>
              </div>
              {stepError && <div role="alert" className="mx-4 mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:mx-6">{stepError}</div>}
              {step === 2 ? (
                <div className="new-order-layout grid items-start gap-6 p-4 sm:p-6">
                  <div className="min-w-0 space-y-6">
                    <section aria-label="基本信息" className="min-w-0">
                      <div className="mb-4 flex items-center gap-3"><h3 className="text-base font-semibold">基本信息</h3><span className="text-xs text-muted-foreground">带 * 的项目为必填</span></div>
                      <div className="grid grid-cols-1 items-start gap-x-4 gap-y-4 sm:grid-cols-2">
              {!platformOrder && (
                <div className="grid min-w-0 gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label>客户<span className="text-red-500 ml-0.5">*</span></Label>
                    {customerPermission.canCreate && (
                      <button
                        type="button"
                        className="new-order-inline-action relative inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-700 hover:underline"
                        onClick={() => setCustomerDialogOpen(true)}
                      >
                        <Plus className="size-3" />
                        新建客户
                      </button>
                    )}
                  </div>
                  <CustomerCombobox value={customerId} onChange={id => {
                    setStepError("");
                    if (id === customerId) service.retry();
                    else setCustomerId(id);
                  }} customers={state.customers ?? []} />
                  {customerId && <OrderCustomerMembership service={service} wholesaleSource={isWholesaleOrder}
                    review={!ownerBlock && canManageMiniMemberships(state.user?.role, permission.canCreate)
                      ? <MiniMembershipReview key={customerId} customers={state.customers ?? []} /> : null} />}
                </div>
              )}
              {platformOrder && (
                <div className="grid min-w-0 gap-2">
                  <Label>{platformOrderNoLabel(source)}<span className="ml-0.5 text-red-500">*</span></Label>
                  <Input
                    value={platformOrderNo}
                    onChange={(event) => setPlatformOrderNo(event.target.value)}
                    placeholder={`请输入${platformOrderNoLabel(source)}`}
                    autoComplete="off" aria-label={platformOrderNoLabel(source)}
                    className={submitAttempted && !platformOrderNo.trim() ? "border-red-500 focus-visible:ring-red-500" : ""}
                  />
                  {submitAttempted && !platformOrderNo.trim() && (
                    <p className="-mt-1 text-xs text-red-500">请填写{platformOrderNoLabel(source)}</p>
                  )}
                </div>
              )}
              <div className="grid min-w-0 gap-2">
                <Label>下单日期</Label>
                <Input
                  type="date" aria-label="下单日期"
                  value={date}
                  max={today}
                  className={date > today ? "border-red-500 focus-visible:ring-red-500" : ""}
                  onChange={(e) => changeOrderDate(e.target.value)}
                />
                {date > today && (
                  <p className="text-xs text-red-500 -mt-1">下单日期不能晚于今天</p>
                )}
              </div>
              <div className="grid min-w-0 gap-2">
                <Label>订单负责人<span className="text-red-500 ml-0.5">*</span></Label>
                {!platformOrder ? (
                  <FixedOrderOwner service={ownerLookup} block={ownerBlock}
                    name={service.owner?.ownerName || contactPerson}
                    hint={!customerId ? "请先选择客户。" : service.owner ? "你是该客户的客服，订单由你负责。"
                      : "这份旧档案尚未绑定客服，创建首单后将由你负责。"} />
                ) : <>
                <Select
                  value={contactPersonnelId}
                  onValueChange={setContactPersonnelId}
                  disabled={creating}
                >
                  <SelectTrigger aria-label="订单负责人" className={submitAttempted && !selectedContactPersonnel ? "min-w-0 border-red-500 focus-visible:ring-red-500" : "min-w-0"}>
                    <SelectValue placeholder="请选择订单负责人" />
                  </SelectTrigger>
                  <SelectContent>
                    {contactOptions.map((person) => (
                      <SelectItem key={person.id} value={person.id}>
                        {person.name}{person.personnelNo ? `（${person.personnelNo}）` : ""}{person.role ? ` · ${person.role}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="break-words text-xs leading-5 text-muted-foreground">{ownerSelectionHint({ creating: true, currentOwnerName: `${getDefaultContactPersonnel(personnel, currentUsername)?.name || currentUsername}（登记人）`, selectedName: contactPerson, changed: Boolean(selectedContactPersonnel && selectedContactPersonnel.username !== currentUsername) })}</p>
                {ownerCandidates.loading && <p role="status" className="text-xs">正在加载可接单人员…</p>}
                {ownerCandidates.error && <div role="alert" className="text-xs text-destructive">{ownerCandidates.error}<Button type="button" variant="ghost" className="!min-h-[44px]" onClick={ownerCandidates.retry}>重试</Button></div>}
                </>}
              </div>

                      </div>
                    </section>
            <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
              <div className="flex items-center justify-between gap-3 border-b bg-muted/30 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">商品明细 <span className="ml-1 font-normal text-muted-foreground">{selectedItems.size} 条</span></h3>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">Care 选填，仅作记录，不影响订单金额。</p>
                </div>
                <Button type="button" variant="outline" className="h-9 shrink-0 bg-card" onClick={() => setPickerOpen(true)}><Plus className="size-4" />添加商品</Button>
              </div>

              {/* scrollable items list — height capped so the add button is always visible */}
              <div className="overflow-auto" style={{ maxHeight: "22rem" }}>
                {selectedItems.size === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                    <Fish className="size-7 text-muted-foreground" aria-hidden="true" />
                    <p className="text-sm font-medium">还没有添加商品</p>
                    <p className="text-xs text-muted-foreground">从库存选择鱼只，再确认每条鱼的成交价。</p>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col divide-y md:hidden">
                      {selectedRows.map(({ stockItemId, stockItem, product, draftItem, minReturnPrice, minReturnPriceExempt }) => (
                        <div key={stockItemId} className="p-3">
                          <div className="flex items-start gap-2">
                            <div className="size-10 shrink-0 overflow-hidden rounded border bg-muted">
                              {product?.imageUrl
                                ? <ImageWithFallback src={product.imageUrl} alt="" className="size-full object-cover" />
                                : <div className="flex size-full items-center justify-center"><Fish className="size-4 text-muted-foreground" /></div>}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium">{product?.name ?? "—"}</div>
                              <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                                {product?.size && <span>{product.size}</span>}
                                <span className="break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600">
                                  {stockItem.code || `库存 ${stockItemId}`}
                                </span>
                                <span>{subTankName(stockItem.subTankId)}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeItem(stockItemId)}
                              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600"
                              title="移除"
                            >
                              <X className="size-4" />
                            </button>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-2">
                            <div className="grid gap-1">
                              <Label className="text-xs">售价（¥）</Label>
                              <Input
                                type="number" amount
                                min={0}
                                value={draftItem.price}
                                onChange={(e) => setItemPrice(stockItemId, Number(e.target.value))}
                                className="h-9 text-sm"
                              />
                            </div>
                            <div className="grid gap-1">
                              <Label className="text-xs">最低回厂价（¥）</Label>
                              <div className="flex h-9 items-center rounded-md border bg-muted/30 px-3 text-sm">
                                {minReturnPriceExempt
                                  ? <span className="text-rose-700">疾病价豁免 <span className="text-muted-foreground">（原 ¥{minReturnPrice.toFixed(2)}）</span></span>
                                  : `¥${minReturnPrice.toFixed(2)}`}
                              </div>
                            </div>
                          </div>
                          {careButton(stockItemId, draftItem.care)}
                        </div>
                      ))}
                    </div>
                    <table className="hidden w-full md:table">
                      <thead className="sticky top-0 z-10 bg-muted/20">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">商品</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">缸位</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">售价（¥）</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">最低回厂价</th>
                          <th className="w-10 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {selectedRows.map(({ stockItemId, stockItem, product, draftItem, minReturnPrice, minReturnPriceExempt }) => (
                          <tr key={stockItemId} className="border-t">
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <div className="size-7 shrink-0 overflow-hidden rounded border bg-muted">
                                  {product?.imageUrl
                                    ? <ImageWithFallback src={product.imageUrl} alt="" className="size-full object-cover" />
                                    : <div className="flex size-full items-center justify-center"><Fish className="size-3 text-muted-foreground" /></div>}
                                </div>
                                <div className="min-w-0">
                                  <span className="text-sm">{product?.name ?? "—"}</span>
                                  {product?.size && <span className="ml-2 text-xs text-muted-foreground">{product.size}</span>}
                                  <span className="ml-2 break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                                    {stockItem.code || `库存 ${stockItemId}`}
                                  </span>
                                </div>
                              </div>
                              {careButton(stockItemId, draftItem.care)}
                            </td>
                            <td className="px-4 py-2.5 text-sm text-muted-foreground">{subTankName(stockItem.subTankId)}</td>
                            <td className="px-4 py-2.5">
                              <Input
                                type="number" amount min={0}
                                value={draftItem.price}
                                onChange={(e) => setItemPrice(stockItemId, Number(e.target.value))}
                                className="h-7 w-28 text-sm"
                              />
                            </td>
                            <td className="px-4 py-2.5">
                              {minReturnPriceExempt ? (
                                <div className="text-sm">
                                  <div className="font-medium text-rose-700">疾病价豁免</div>
                                  <div className="text-xs text-muted-foreground">原 ¥{minReturnPrice.toFixed(2)}</div>
                                </div>
                              ) : <span className="text-sm">¥{minReturnPrice.toFixed(2)}</span>}
                            </td>
                            <td className="px-2 py-2.5">
                              <button
                                type="button"
                                onClick={() => removeItem(stockItemId)}
                                className="text-muted-foreground transition-colors hover:text-red-500"
                                title="移除"
                              >
                                <X className="size-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>

            </div>

                    <div className="grid min-w-0 gap-2">
                      <Label htmlFor="new-order-notes">备注</Label>
                      <Input id="new-order-notes" aria-label="订单备注" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="选填" />
                    </div>
                  </div>
                  <aside aria-label="商品金额" className="min-w-0 space-y-4 border-t pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
                    <h3 className="text-base font-semibold">商品金额</h3>
                    <div className="flex justify-between text-sm"><span className="text-muted-foreground">商品小计</span><span>¥{itemsTotal.toFixed(2)}</span></div>
                    <div className="grid gap-1.5"><Label htmlFor="new-order-discount">折扣 / 优惠（¥）</Label><Input id="new-order-discount" type="number" amount min={0} step={0.01} aria-label="折扣优惠" value={discount || ""} onChange={event => setDiscount(Number(event.target.value))} placeholder="0" /></div>
                    {customerId && !ownerBlock && <OrderVoucherPicker vouchers={service.vouchers} selected={selectedVoucher}
                      subtotal={itemsTotal} discount={discount} floor={minimumReturnTotal} loading={service.loading}
                      retry={service.retry} onChange={choice => { setStepError(""); setSelectedVoucher(choice); }} />}
                    <div className="flex justify-between text-sm"><span className="text-muted-foreground">最低回厂价合计</span><span>¥{minimumReturnTotal.toFixed(2)}</span></div>
                    {belowMinimumReturn && <p className="text-xs text-red-700">商品折后金额必须高于最低回厂价合计。</p>}
                    <div className="flex justify-between border-t pt-3 font-semibold"><span>商品成交金额</span><span className="tabular-nums">{draftAmountLabel(goodsNetTotal)}</span></div>
                    <p className="text-xs leading-5 text-muted-foreground">{"下一步选择发货方式，确认运费与包装费。实际收付款在订单的“收银台”逐笔登记。"}</p>
                  </aside>
                </div>
              ) : (
                <div className="new-order-layout grid items-start gap-6 p-4 sm:p-6">
                  <div className="min-w-0 space-y-6">
                    <section aria-label="发货方式" className="space-y-4">
                      <h3 className="text-base font-semibold">发货方式</h3>
                      {pickupOrder ? (
                        <div className="flex items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 p-4 text-sky-950"><MapPin className="mt-0.5 size-5 shrink-0" /><div><p className="font-semibold">客户到店自提</p><p className="mt-1 text-sm">{"创建后，在“物流运输”中确认实际自提的鱼只和时间。"}</p></div></div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 text-sm font-medium"><Truck className="size-4" />物流发货</div>
                          <div className="grid gap-4 sm:grid-cols-2">
                            <div className="grid min-w-0 gap-2"><Label>发货物流<span className="ml-0.5 text-red-500">*</span></Label>
                              <Select value={plannedCarrier} onValueChange={setPlannedCarrier}><SelectTrigger aria-label="发货物流" className={submitAttempted && !plannedCarrier ? "border-red-500" : ""}><SelectValue placeholder="请选择物流公司" /></SelectTrigger><SelectContent>{shippingCarriers.map(carrier => <SelectItem key={carrier.id} value={carrier.name}>{carrier.name}</SelectItem>)}</SelectContent></Select>
                              {shippingCarriers.length === 0 && <p className="text-xs text-red-700">尚未配置物流公司，请管理员先在“订单与物流设置”中添加。</p>}
                            </div>
                            <div className="grid min-w-0 gap-2"><Label>预计发货日期<span className="ml-0.5 text-red-500">*</span></Label><Input type="date" aria-label="预计发货日期" value={plannedShipDate} min={date} onChange={event => changePlannedShipDate(event.target.value)} className={submitAttempted && (!plannedShipDate || plannedShipDate < date) ? "border-red-500" : ""} /></div>
                          </div>
                          {isAddressOrderSource(source) && <div className="grid min-w-0 gap-2"><Label htmlFor="new-order-address">本单收货地址</Label><Input id="new-order-address" aria-label="本单收货地址" value={shippingAddress} onChange={event => setShippingAddress(event.target.value)} placeholder={selectedCustomerAddress ? `不填则使用：${selectedCustomerAddress}` : "不填则使用客户默认地址"} /><p className="text-xs text-muted-foreground">{selectedCustomerAddress ? `客户默认地址：${selectedCustomerAddress}` : "可在发货前补充收货地址。"}</p></div>}
                          {platformOrder && <p className="text-xs text-muted-foreground">收货信息按平台订单填写；物流单号和打包凭证在实际发货时补充。</p>}
                        </>
                      )}
                    </section>
                    {!pickupOrder && <section aria-label="运费约定" className="space-y-4 border-t pt-5">
                      <h3 className="text-base font-semibold">运费约定</h3>
                      <div className="grid grid-cols-3 overflow-hidden rounded-md border" role="group" aria-label="运费承担">
                        {SHIPPING_FEE_MODE_OPTIONS.map(option => <button key={option.value} type="button" aria-pressed={shippingFeeMode === option.value} onClick={() => { setShippingFeeMode(option.value); if (option.value === "collect") setShippingFee(0); }} className={`border-r px-2 py-2.5 text-sm last:border-r-0 ${shippingFeeMode === option.value ? "bg-foreground font-semibold text-background" : "hover:bg-muted/50"}`}>{option.value === "prepaid" ? "客户承担" : option.value === "free" ? "商家包邮" : "快递到付"}</button>)}
                      </div>
                      <p className="text-xs leading-5 text-muted-foreground">{shippingFeeMode === "prepaid" ? "约定向客户收取运费的时间；实际到账在收银台登记。" : shippingFeeMode === "free" ? "由店里承担运费，不计入客户应收。" : "客户直接向物流公司支付运费，店里不代收。"}</p>
                      {shippingFeeMode === "prepaid" && <ShippingSettlementChoice value={shippingSettlementTiming} onChange={setShippingSettlementTiming} />}
                      {shippingFeeMode !== "collect" && !shippingDeferred && <div className="grid max-w-xs gap-1.5"><Label htmlFor="new-order-shipping-fee">预计运费（¥）</Label><Input id="new-order-shipping-fee" type="number" amount min={0} step={0.01} aria-label="预计运费" value={shippingFee || ""} onChange={event => setShippingFee(Number(event.target.value))} placeholder="0" /><p className="text-xs leading-5 text-muted-foreground">{shippingFeeMode === "prepaid" ? "计入订单应收，实际运费确定后多退少补。" : "店里承担的预估费用，可在实际发货后补录。"}</p></div>}
                    </section>}
                    <p className="border-t pt-4 text-sm leading-6 text-muted-foreground">{"创建后可在订单页面进入“收银台”登记收付款，进入“物流运输”处理出库、发货与签收。"}</p>
                  </div>
                  <aside aria-label="订单确认" className="min-w-0 space-y-4 border-t pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
                    <h3 className="text-base font-semibold">订单确认</h3>
                    <dl className="space-y-2 text-sm"><div className="flex justify-between gap-3"><dt className="text-muted-foreground">{platformOrder ? platformOrderNoLabel(source) : "客户"}</dt><dd className="min-w-0 break-all text-right">{platformOrder ? platformOrderNo : selectedCustomer?.name || "—"}</dd></div><div className="flex justify-between gap-3"><dt className="text-muted-foreground">商品</dt><dd>{selectedItems.size} 条</dd></div><div className="flex justify-between gap-3"><dt className="text-muted-foreground">订单负责人</dt><dd>{contactPerson || "—"}</dd></div></dl>
                    <div className="space-y-2 border-t pt-4 text-sm">
                      {voucher && <>
                        <div className="flex justify-between"><span className="text-muted-foreground">商品小计</span><span>¥{itemsTotal.toFixed(2)}</span></div>
                        {discount > 0 && <div className="flex justify-between"><span className="text-muted-foreground">手动优惠</span><span>− ¥{discount.toFixed(2)}</span></div>}
                        <div className="flex justify-between font-medium text-primary"><span>抵扣券 · 1 张</span><span>− ¥{voucher.amount.toFixed(2)}</span></div>
                      </>}
                      <div className="flex justify-between"><span className="text-muted-foreground">商品成交金额</span><span>{draftAmountLabel(goodsNetTotal)}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">包装费</span><span>¥{packagingFee.toFixed(2)}</span></div>
                      {!pickupOrder && <div className="flex justify-between gap-3"><span className="text-muted-foreground">运费</span><span className="text-right">{shippingFeeMode === "free" ? "商家包邮" : shippingFeeMode === "collect" ? "快递到付" : shippingDeferred ? "发货后结算 · 待确定" : `预计 ¥${shippingFee.toFixed(2)}`}</span></div>}
                      <div className="flex justify-between border-t pt-3 font-semibold"><span>{shippingDeferred ? "订单应收（不含运费）" : "订单应收"}</span><span className="tabular-nums">{draftAmountLabel(amountDue)}</span></div>
                    </div>
                    <p className="text-xs leading-5 text-muted-foreground">这里只确认订单金额，尚未登记任何收款。</p>
                  </aside>
                </div>
              )}
            </>
          )}
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3 sm:px-6">
            {step === 3 && customerBlock && !ownerLookup.loading && (
              <p role="alert" className="w-full text-sm text-amber-900">{customerBlock} 请返回上一步核对客户。</p>
            )}
            {step > 1 ? <div className="min-w-0 text-sm"><span className="text-muted-foreground">{selectedItems.size} 条商品 · {step === 2 ? "商品成交金额" : shippingDeferred ? "暂不含运费" : "订单应收"} </span><strong className="text-lg tabular-nums">{draftAmountLabel(step === 2 ? goodsNetTotal : amountDue)}</strong></div> : <span className="text-xs text-muted-foreground">{"创建后可登记收付款并安排发货"}</span>}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button type="button" variant="outline" disabled={creating} onClick={() => step === 1 ? onOpenChange(false) : goToStep(step === 3 ? 2 : 1)}>{step === 1 ? "取消" : "上一步"}</Button>
              {step === 2 && <Button type="button" disabled={Boolean(customerBlock)} onClick={continueToShipping}>下一步：发货方式<ChevronRight className="size-4" /></Button>}
              {step === 3 && <Button type="button" disabled={creating || Boolean(customerBlock)} onClick={save}>{creating ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Check className="size-4" />}{creating ? "正在创建…" : "完成创建"}</Button>}
            </div>
          </footer>
        </DialogContent>
      </Dialog>
      {open && careRow && (
        <OrderCareDraftDialog
          key={careStockId}
          care={careRow.draftItem.care}
          name={[careRow.product?.name, careRow.product?.size, careRow.stockItem.code || careStockId].filter(Boolean).join(" · ")}
          close={() => setCareStockId("")}
          save={setItemCare}
        />
      )}
      <StockPickerDialog open={pickerOpen} onOpenChange={setPickerOpen} excludeIds={excludeIds} onAdd={addFromPicker} />
      <CreateCustomerDialog wholesaleSource={isWholesaleOrder} open={customerDialogOpen} onOpenChange={setCustomerDialogOpen} sources={state.customerSources ?? []} onCreate={createCustomer} />
    </>
  );
}

// ─── Main View ────────────────────────────────────────────────────────────────

type OrdersViewProps = {
  personalWorkspace?: boolean;
  allStock?: StockItem[];
  allTankGroups?: TankGroup[];
  openOrderRequest?: { orderId: string; requestId: number; target?: LinkedOrderTarget } | null;
  onOpenOrderRequestHandled?: () => void;
};

type OwnerPaymentCandidate = {
  id: string;
  paymentMethodName: string;
  channel: PaymentChannel;
  account: string;
  externalTransactionNo: string;
  occurredAt: string;
  amount: number;
  payerName: string;
  notes: string;
  matchReason: string;
  candidates: Array<{
    orderId: string;
    orderNo: string;
    contactPerson: string;
    outstanding: number;
    reason: string;
  }>;
};

type OwnerPaymentClaimData = {
  candidates: OwnerPaymentCandidate[];
  cashOrders: Array<{
    orderId: string;
    orderNo: string;
    contactPerson: string;
    outstanding: number;
  }>;
};

function PaymentClaimDialog({
  open,
  data,
  loading,
  onOpenChange,
  onRefresh,
  onOpenOrder,
}: {
  open: boolean;
  data: OwnerPaymentClaimData;
  loading: boolean;
  onOpenChange: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  onOpenOrder: (orderId: string) => void;
}) {
  const { state, setState } = useStore();
  const permission = usePermission("orders");
  const canClaimOrder = (orderId: string) => permission.canUpdate && canManageOrderBusiness(state.user, state.personnel ?? [], state.orders.find(order => order.id === orderId));
  const [savingKey, setSavingKey] = useState("");
  const claimStatement = async (statement: OwnerPaymentCandidate, orderId: string) => {
    if (savingKey || !canClaimOrder(orderId)) return toast.error("只能认领自己负责的订单，或由管理员处理");
    const order = statement.candidates.find((candidate) => candidate.orderId === orderId);
    if (!order || !confirmWrite("确认认领这笔收款？", `请核对流水 ${statement.externalTransactionNo || "无编号"} 的 ¥${statement.amount.toFixed(2)} 属于订单 ${order.orderNo}。`)) return;
    const key = `${statement.id}-${orderId}`;
    setSavingKey(key);
    try {
      const result = await postOrderApi("finance/statements/link", { action: "link", statementId: statement.id, orderId });
      applyOrderApiResult(setState, result);
      await onRefresh();
      toast.success("已认领收款，等待财务核销");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "收款认领失败");
    } finally {
      setSavingKey("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-order-operation="" aria-describedby={undefined} className="flex max-h-[92dvh] max-w-3xl flex-col overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-4 pr-12 sm:px-6">
          <DialogTitle>待认领收款</DialogTitle>
          <p className="text-sm text-muted-foreground">只处理系统无法唯一匹配的流水；支付号已经从账单带入，无需手工填写。</p>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center gap-2 px-4 py-16 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />加载待认领收款</div>
          ) : data.candidates.length === 0 && data.cashOrders.length === 0 ? (
            <div className="px-4 py-16 text-center text-sm text-muted-foreground">当前没有需要你处理的收款</div>
          ) : (
            <>
              {data.candidates.length > 0 && (
                <section>
                  <div className="border-b bg-muted/30 px-4 py-2 text-sm font-semibold sm:px-6">账单匹配冲突</div>
                  <div className="divide-y">
                    {data.candidates.map((statement) => (
                      <div key={statement.id} className="px-4 py-4 sm:px-6">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0"><div className="font-medium">{statement.payerName || "付款方未知"} · {statement.paymentMethodName || paymentChannelLabel(statement.channel)}</div><div className="mt-1 truncate font-mono text-xs text-muted-foreground">流水 {statement.externalTransactionNo || "无编号"} · {statement.occurredAt.replace("T", " ").slice(0, 16)}</div></div>
                          <div className="text-lg font-semibold text-emerald-700">¥{statement.amount.toFixed(2)}</div>
                        </div>
                        <div className="mt-3 divide-y overflow-hidden rounded-md border">
                          {statement.candidates.map((order) => (
                            <div key={order.orderId} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                              <div><div className="font-medium">{order.orderNo}</div><div className="mt-1 text-xs text-muted-foreground">待收 ¥{order.outstanding.toFixed(2)} · {order.reason}</div></div>
                              <Button size="sm" variant="outline" onClick={() => void claimStatement(statement, order.orderId)} disabled={Boolean(savingKey)}>{savingKey === `${statement.id}-${order.orderId}` && <Loader2 className="size-3.5 animate-spin" />}认领到本单</Button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {data.cashOrders.length > 0 && (
                <section>
                  <div className="border-y bg-muted/30 px-4 py-2 text-sm font-semibold sm:px-6">现金收款</div><p className="px-4 py-2 text-xs text-muted-foreground sm:px-6">进入订单收银台登记实际金额并上传图片凭证，之后由财务核验。</p>
                  <div className="divide-y">
                    {data.cashOrders.map((order) => (
                      <div key={order.orderId} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-end sm:justify-between sm:px-6">
                        <div><div className="font-medium">{order.orderNo}</div><div className="mt-1 text-xs text-muted-foreground">待收余额 ¥{order.outstanding.toFixed(2)}</div></div>
                        <Button size="sm" variant="outline" className="min-h-11" disabled={Boolean(savingKey) || !canClaimOrder(order.orderId)} onClick={() => { onOpenChange(false); onOpenOrder(order.orderId); }}>上传收款凭证</Button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
        <DialogFooter className="border-t px-4 py-3 sm:px-6"><Button variant="outline" onClick={() => onOpenChange(false)}>关闭</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrdersView({
  personalWorkspace = false,
  allStock,
  allTankGroups,
  openOrderRequest,
  onOpenOrderRequestHandled,
}: OrdersViewProps = {}) {
  const { state, setState, saveStateTransform, activeSiteId } = useStore();
  const isMobile = useIsMobile();
  const permission = usePermission("orders");

  const [newOpen, setNewOpen] = useState(false);
  const [viewOrder, setViewOrder] = useState<Order | null>(null);
  const [detailInitialTab, setDetailInitialTab] = useState<OrderDetailTab>("info");
  const [salesTodo, setSalesTodo] = useState<SalesTodoKind>("collection");
  const [followupAttempt, setFollowupAttempt] = useState(0);
  const [createdOrderId, setCreatedOrderId] = useState<string | null>(null);
  useEffect(() => {
    const created = createdOrderId ? state.orders.find(order => order.id === createdOrderId) : undefined;
    if (created) { setDetailInitialTab("info"); setViewOrder(created); setCreatedOrderId(null); }
  }, [createdOrderId, state.orders]);
  const [viewCustomerId, setViewCustomerId] = useState<string | null>(null);
  const [deleteOrder, setDeleteOrder] = useState<Order | null>(null);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(new Set());
  const [exportFormatOpen, setExportFormatOpen] = useState(false);
  const [mobileSearch, setMobileSearch] = useState("");
  const [mobilePage, setMobilePage] = useState(1);
  const [choosingOrders, setChoosingOrders] = useState(false);
  const mobileListRef = useRef<HTMLDivElement>(null);
  const [paymentClaimOpen, setPaymentClaimOpen] = useState(false);
  const [paymentClaimsLoading, setPaymentClaimsLoading] = useState(false);
  const [paymentClaimData, setPaymentClaimData] = useState<OwnerPaymentClaimData>({ candidates: [], cashOrders: [] });

  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "completed">("all");
  const [wholesaleFilter, setWholesaleFilter] = useState<OrderWholesaleFilterValue>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [shipPlanQuickFilter, setShipPlanQuickFilter] = useState<"" | "today" | "tomorrow">("");
  const [plannedShipFrom, setPlannedShipFrom] = useState("");
  const [plannedShipTo, setPlannedShipTo] = useState("");
  const [pendingTrackingOnly, setPendingTrackingOnly] = useState(false);
  const [shippingSettlementFilter, setShippingSettlementFilter] = useState("all");
  const [selectedOwnerScope, setOwnerScope] = useState<"mine" | "all">("all");
  const ownerScope = personalWorkspace ? "mine" : selectedOwnerScope;
  const [orderCalendar, setOrderCalendar] = useState(() => beijingOrderCalendar());
  const { today, tomorrow } = orderCalendar;
  const todayShipOnly = shipPlanQuickFilter === "today";
  const tomorrowShipOnly = shipPlanQuickFilter === "tomorrow";
  const quickShipDate = todayShipOnly ? today : tomorrowShipOnly ? tomorrow : "";

  useEffect(() => {
    const updateCalendar = () => {
      const next = beijingOrderCalendar();
      setOrderCalendar((previous) => previous.today === next.today ? previous : next);
    };
    const timer = window.setInterval(updateCalendar, 60_000);
    window.addEventListener("focus", updateCalendar);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateCalendar);
    };
  }, []);

  const changeShipPlanQuickFilter = (value: "" | "today" | "tomorrow") => {
    setShipPlanQuickFilter(value);
    setPlannedShipFrom("");
    setPlannedShipTo("");
  };

  const changePlannedShipFrom = (value: string) => {
    const currentTo = quickShipDate || plannedShipTo;
    setShipPlanQuickFilter("");
    setPlannedShipFrom(value);
    setPlannedShipTo(value && currentTo && currentTo < value ? "" : currentTo);
  };
  const changePlannedShipTo = (value: string) => {
    const currentFrom = quickShipDate || plannedShipFrom;
    if (value && currentFrom && value < currentFrom) {
      toast.error("预计发货结束日期不能早于开始日期");
      return;
    }
    setShipPlanQuickFilter("");
    setPlannedShipFrom(currentFrom);
    setPlannedShipTo(value);
  };

  const clearOrderFilters = () => {
    setStatusFilter("all");
    setWholesaleFilter("all");
    setDateFrom("");
    setDateTo("");
    setShipPlanQuickFilter("");
    setPlannedShipFrom("");
    setPlannedShipTo("");
    setPendingTrackingOnly(false);
    setShippingSettlementFilter("all");
    setOwnerScope(personalWorkspace ? "mine" : "all");
    setMobileSearch("");
    setMobilePage(1);
  };

  const paymentClaimViewerKey = JSON.stringify([activeSiteId, state.user?.username, state.user?.role, state.user?.account, captureNewCustomerSession()?.key]);
  const paymentClaimViewerRef = useRef(paymentClaimViewerKey); paymentClaimViewerRef.current = paymentClaimViewerKey;
  useEffect(() => { setPaymentClaimOpen(false); setPaymentClaimData({ candidates: [], cashOrders: [] }); }, [paymentClaimViewerKey]);
  const loadPaymentClaims = useCallback(async (showLoading = false) => {
    if (!permission.canUpdate || personalWorkspace) {
      setPaymentClaimData({ candidates: [], cashOrders: [] });
      return;
    }
    const session = captureNewCustomerSession();
    const current = () => paymentClaimViewerRef.current === paymentClaimViewerKey && isNewCustomerSessionCurrent(session, state.user);
    if (showLoading) setPaymentClaimsLoading(true);
    try {
      const response = await fetch(`/api/orders/payment-candidates?siteId=${encodeURIComponent(activeSiteId)}`, {
        headers: authJsonHeaders(),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!current()) return;
      setPaymentClaimData({
        candidates: Array.isArray(result.candidates) ? result.candidates : [],
        cashOrders: Array.isArray(result.cashOrders) ? result.cashOrders : [],
      });
    } catch (error) {
      if (showLoading && current()) toast.error(error instanceof Error ? error.message : "待认领收款加载失败");
    } finally {
      if (showLoading && current()) setPaymentClaimsLoading(false);
    }
  }, [activeSiteId, permission.canUpdate, personalWorkspace, paymentClaimViewerKey]);

  useEffect(() => {
    void loadPaymentClaims(false);
  }, [loadPaymentClaims, state.orders]);

  const customers = state.customers ?? [];
  const customerMap = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);
  const getCustomer = (customerId: string) => customerMap.get(customerId);
  const viewCustomer = viewCustomerId ? getCustomer(viewCustomerId) ?? null : null;
  const changeDateFrom = (value: string) => {
    if (value && value > today) {
      toast.error("开始日期不能晚于今天");
      return;
    }
    setDateFrom(value);
    if (dateTo && value && dateTo < value) setDateTo("");
  };
  const changeDateTo = (value: string) => {
    if (value && value > today) {
      toast.error("结束日期不能晚于今天");
      return;
    }
    if (dateFrom && value && value < dateFrom) {
      toast.error("结束日期不能早于开始日期");
      return;
    }
    setDateTo(value);
  };

  const syncedViewOrder = useMemo(
    () => viewOrder ? state.orders.find((o) => o.id === viewOrder.id) ?? null : null,
    [viewOrder, state.orders]
  );

  useEffect(() => {
    if (!openOrderRequest) return;
    const targetOrder = state.orders.find((order) => order.id === openOrderRequest.orderId);
    if (targetOrder) {
      setDetailInitialTab(openOrderRequest.target === "completion" ? "info" : openOrderRequest.target ?? "info");
      setViewOrder(targetOrder);
    } else {
      toast.error("没有找到对应订单，可能已被删除或不属于当前场地");
      onOpenOrderRequestHandled?.();
    }
  }, [openOrderRequest?.requestId]);

  const canManageOrder = useCallback((order: Order) => canManageOrderBusiness(state.user, state.personnel ?? [], order), [state.user, state.personnel]);
  const isCurrentUserContactOrder = useCallback((order: Order) => isMyOrder(state.user, state.personnel ?? [], order), [state.user, state.personnel]);
  useEffect(() => {
    if (deleteOrder && !canManageOrder(state.orders.find(order => order.id === deleteOrder.id) || deleteOrder)) setDeleteOrder(null);
  }, [state.orders, canManageOrder, deleteOrder]);
  const orderList = useMemo(
    () => state.orders.filter(order => !personalWorkspace || isCurrentUserContactOrder(order)).sort(compareOrdersByCreatedDesc),
    [state.orders, personalWorkspace, isCurrentUserContactOrder]
  );
  const shipmentsByOrder = useMemo(() => groupOrderShipments(state.shipments), [state.shipments]);
  const followupContext = personalWorkspace ? JSON.stringify([activeSiteId, state.user?.username, state.user?.role, state.user?.visibleSiteIds, state.user?.account, captureNewCustomerSession()?.key,
    orderList.filter(order => order.status === "completed").map(order => order.id).sort()]) : "";
  const followupContextRef = useRef(followupContext);
  followupContextRef.current = followupContext;
  const followupRequestKey = JSON.stringify([followupContext, followupAttempt]);
  const [followupResult, setFollowupResult] = useState<{ key: string; loading: boolean; error: string; rows: FollowupSummaryRow[] | null } | null>(null);
  const followups = followupResult?.key === followupRequestKey ? followupResult : { loading: true, error: "", rows: null };
  useEffect(() => {
    if (!personalWorkspace) return;
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    const current = () => !controller.signal.aborted && followupContextRef.current === followupContext && isNewCustomerSessionCurrent(session, state.user);
    setFollowupResult({ key: followupRequestKey, loading: true, error: "", rows: null });
    if (!session || !isNewCustomerSessionCurrent(session, state.user)) {
      setFollowupResult({ key: followupRequestKey, loading: false, error: "登录已过期，请重新登录后查看回访待办。", rows: null });
      return () => controller.abort();
    }
    void fetch(`/api/order-followups?siteId=${encodeURIComponent(activeSiteId)}`, { headers: authJsonHeaders(), signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.ok !== true) throw new Error(body?.error || "回访待办加载失败，请重试。");
        const rows = readOrderFollowupSummary(body, activeSiteId);
        if (current()) setFollowupResult({ key: followupRequestKey, loading: false, error: "", rows });
      }).catch(error => { if (current()) setFollowupResult({ key: followupRequestKey, loading: false, error: error instanceof Error ? error.message : "回访待办加载失败，请重试。", rows: null }); });
    return () => controller.abort();
  }, [personalWorkspace, followupContext, followupRequestKey, activeSiteId]);
  const pendingFollowupIds = useMemo(() => new Set((followups.rows || []).filter(row => row.followupCount === 0).map(row => row.orderId)), [followups.rows]);
  const salesTodoById = useMemo(() => new Map((personalWorkspace ? orderList : []).map(order => [order.id, {
    remaining: salesCollectionRemaining(order, calcAmountDue(order, shipmentsByOrder.get(order.id) ?? [])),
    shipment: salesPendingShipment(order, shipmentsByOrder.get(order.id) ?? []),
    followup: order.status === "completed" && pendingFollowupIds.has(order.id),
  }])), [orderList, personalWorkspace, shipmentsByOrder, pendingFollowupIds]);
  const salesTodoCounts = useMemo(() => ({
    collection: [...salesTodoById.values()].filter(value => value.remaining === null || value.remaining > 0).length,
    shipment: [...salesTodoById.values()].filter(value => value.shipment.pending).length,
    followup: followups.loading || followups.error || !followups.rows ? null : [...salesTodoById.values()].filter(value => value.followup).length,
  }), [salesTodoById, followups.loading, followups.error, followups.rows]);
  const scopedPaymentClaimData = useMemo(
    () => paymentClaimsForOrderScope(paymentClaimData, new Set(orderList.filter(order => permission.canUpdate && canManageOrder(order)).map(order => order.id))),
    [paymentClaimData, orderList, permission.canUpdate, canManageOrder]
  );
  const pendingPaymentClaimCount = scopedPaymentClaimData.candidates.length + scopedPaymentClaimData.cashOrders.length;

  type OrderListRow = Order & {
    searchText: string;
    fishSearchCodes: string[];
    fishDisplayCodes: string[];
  };
  const orderRows = useMemo<OrderListRow[]>(() => {
    const productMap = new Map(state.products.map((product) => [product.id, product]));
    const stockMap = new Map(state.stock.map((stock) => [stock.id, stock]));
    const batchMap = new Map(state.batches.map((batch) => [batch.id, batch]));
    const subTankMap = indexOrderTanks(state);

    return orderList.map((order) => {
      const customer = customerMap.get(order.customerId);
      const orderShipments = shipmentsByOrder.get(order.id) ?? [];
      const orderStocks = order.items.map((item) => stockMap.get(item.stockItemId));
      const fishDisplayCodes = Array.from(new Set(
        order.items
          .map((item, index) => String(orderStocks[index]?.code ?? item.fishCode ?? "").trim())
          .filter(Boolean)
      ));
      const fishSearchCodes = orderFishSearchCodes(order.items, stockMap, orderShipments);
      const itemSearchText = order.items.flatMap((item, index) => {
        const product = productMap.get(item.productId);
        const stock = orderStocks[index];
        const batch = stock ? batchMap.get(stock.batchId) : undefined;
        return [
          item.stockItemId,
          stock?.code ?? item.fishCode,
          item.plannedShipDate,
          item.price,
          orderItemMinReturnPrice(item, product),
          product?.name,
          product?.size,
          product?.origin,
          batch?.batchNo,
          batch?.supplier,
          batch?.arrivalDate,
          batch?.notes,
          stock ? subTankMap.get(stock.subTankId)?.name : undefined,
          item.saleSiteId ? siteName(state, item.saleSiteId) : undefined,
          stock?.inDate,
          stock?.notes,
          stock?.lossReason,
        ];
      });
      const searchText = [
        order.orderNo,
        order.date,
        order.source,
        orderSourceLabel(order.source),
        platformOrderNoForOrder(order),
        order.plannedShipDate,
        getOrderStatusText(order, orderShipments),
        ...(order.orderItemHistory ?? []).flatMap(event => event.items.flatMap(item => [item.name, item.fishCode, item.stockItemId])),
        ...orderShipments.flatMap(sh => (sh.damageReplacements ?? []).flatMap(pair => [pair.originalProductName, pair.originalFishCode])),
        order.isAcquisitionOrder === true ? "获新订单" : "",
        order.isWholesaleOrder === true ? "批发订单" : "",
        customer?.name,
        customer?.phone,
        customer?.wechat,
        customer?.douyin,
        customer?.source,
        customer?.address,
        order.shippingAddress,
        customer?.notes,
        order.contactPerson,
        order.notes,
        ...orderShipments.flatMap((shipment) => [
          shipment.shipDate,
          shipment.carrier,
          shipment.trackingNo,
          shipment.notes,
        ]),
        calcAmountDue(order, orderShipments).toFixed(2),
        ...itemSearchText,
      ].filter(Boolean).join(" ");
      return { ...order, searchText, fishSearchCodes, fishDisplayCodes };
    });
  }, [customerMap, orderList, state.batches, state.products, shipmentsByOrder, state.sites, state.stock, state.tankGroups]);

	  const filteredOrders = useMemo(() => {
	    return orderRows.filter((o) => {
        if (personalWorkspace) {
          const todo = salesTodoById.get(o.id);
          return salesTodo === "collection" ? todo?.remaining === null || Number(todo?.remaining) > 0 : salesTodo === "shipment" ? todo?.shipment.pending === true : todo?.followup === true;
        }
	      if (!matchesWholesaleOrderFilter(o, wholesaleFilter)) return false;
        if (shippingSettlementFilter !== "all" && (o.status === "cancelled" || shippingSettlementFilterStatus(o, shipmentsByOrder.get(o.id) ?? []) !== shippingSettlementFilter)) return false;
	      if (!matchesPlannedShipmentRange(o, {
          from: quickShipDate || plannedShipFrom,
          to: quickShipDate || plannedShipTo,
        })) return false;
	      if (pendingTrackingOnly && !hasPendingTrackingShipmentOrder(o, shipmentsByOrder.get(o.id) ?? [])) return false;
	      if (statusFilter === "active" && !isActiveOrder(o)) return false;
      if (statusFilter === "completed" && o.status !== "completed") return false;
      if (ownerScope === "mine" && !isCurrentUserContactOrder(o)) return false;
      if (dateFrom && o.date < dateFrom) return false;
      if (dateTo && o.date > dateTo) return false;
	      return true;
	    });
	  }, [orderRows, quickShipDate, plannedShipFrom, plannedShipTo, pendingTrackingOnly, shipmentsByOrder, statusFilter, wholesaleFilter, shippingSettlementFilter, ownerScope, isCurrentUserContactOrder, dateFrom, dateTo, personalWorkspace, salesTodo, salesTodoById]);

  const matchingOrders = useMemo(() => {
    return rankOrderSearchRows(filteredOrders, mobileSearch);
  }, [filteredOrders, mobileSearch]);

  useEffect(() => {
    setMobilePage(1);
    setSelectedOrderIds(new Set());
  }, [activeSiteId, mobileSearch, statusFilter, wholesaleFilter, shippingSettlementFilter, dateFrom, dateTo, quickShipDate, plannedShipFrom, plannedShipTo, pendingTrackingOnly, ownerScope, salesTodo]);

  const orderTableFilterKey = [activeSiteId, mobileSearch, statusFilter, wholesaleFilter, shippingSettlementFilter, dateFrom, dateTo, quickShipDate, plannedShipFrom, plannedShipTo, pendingTrackingOnly, ownerScope].join("|");
  // A different result set starts at its first row. Opening a dialog or
  // refreshing an order in place must not move the list beneath it.
  useEffect(() => {
    mobileListRef.current?.closest(".fishroom-content")?.scrollTo({ top: 0, behavior: "auto" });
  }, [orderTableFilterKey, mobilePage, salesTodo]);

  const mobileTotalPages = Math.max(1, Math.ceil(matchingOrders.length / MOBILE_ORDER_PAGE_SIZE));
  const currentMobilePage = Math.min(mobilePage, mobileTotalPages);
  const mobileVisibleOrders = matchingOrders.slice(
    (currentMobilePage - 1) * MOBILE_ORDER_PAGE_SIZE,
    currentMobilePage * MOBILE_ORDER_PAGE_SIZE
  );

  const changeMobilePage = (nextPage: number) => {
    const normalized = Math.max(1, Math.min(mobileTotalPages, nextPage));
    setMobilePage(normalized);
  };

  useEffect(() => {
    setSelectedOrderIds((prev) => {
      if (prev.size === 0) return prev;
      const existingIds = new Set(matchingOrders.map((order) => order.id));
      const next = new Set([...prev].filter((id) => existingIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [matchingOrders]);

  const selectedOrders = useMemo(
    () => matchingOrders.filter((order) => selectedOrderIds.has(order.id)),
    [matchingOrders, selectedOrderIds]
  );
  const allMatchingSelected = matchingOrders.length > 0 && matchingOrders.every((order) => selectedOrderIds.has(order.id));

  const toggleSelectedOrder = (id: string, checked: boolean) => {
    setSelectedOrderIds((previous) => {
      const next = new Set(previous);
      checked ? next.add(id) : next.delete(id);
      return next;
    });
  };

  const selectOrderRows = (rows: OrderListRow[], checked: boolean) => {
    setSelectedOrderIds((previous) => {
      const next = new Set(previous);
      rows.forEach((order) => checked ? next.add(order.id) : next.delete(order.id));
      return next;
    });
  };

  const renderPageSelection = (rows: OrderListRow[]) => {
    const count = rows.filter((order) => selectedOrderIds.has(order.id)).length;
    return <label className="inline-flex min-h-6 cursor-pointer items-center gap-2 whitespace-nowrap text-xs">
      <Checkbox
        checked={rows.length > 0 && count === rows.length ? true : count > 0 ? "indeterminate" : false}
        onCheckedChange={(checked) => selectOrderRows(rows, checked === true)}
        disabled={rows.length === 0}
        aria-label="选择本页订单"
      />
      本页
    </label>;
  };

  const doDeleteOrder = async () => {
    if (!deleteOrder) return;
    if (!permission.requirePermission("delete")) return;
    const currentOrder = state.orders.find(order => order.id === deleteOrder.id);
    if (!currentOrder || !canManageOrder(currentOrder)) { setDeleteOrder(null); return toast.error("只有当前订单负责人或管理员可以删除此订单"); }
    if (hasPaymentRecords(currentOrder)) {
      toast.error("该订单已有财务流水，不能删除，请先在财务管理中处理");
      setDeleteOrder(null);
      return;
    }
    if (!confirmWrite("删除", `将删除订单「${deleteOrder.orderNo}」。`)) return;
    const deleteId = deleteOrder.id;
    try {
      const result = await postOrderApi("orders/delete", {
        orderId: deleteId,
        operator: state.user?.username ?? "system",
      }, state);
      applyOrderApiResult(setState, result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除失败，请重试");
      return;
    }
    if (viewOrder?.id === deleteOrder.id) setViewOrder(null);
    setDeleteOrder(null);
    toast.success("订单已删除");
  };

  const todayShipCount = useMemo(
    () => orderList.filter((order) => matchesPlannedShipmentRange(order, { from: today, to: today })).length,
    [orderList, today]
  );
  const tomorrowShipCount = useMemo(
    () => orderList.filter((order) => matchesPlannedShipmentRange(order, { from: tomorrow, to: tomorrow })).length,
    [orderList, tomorrow]
  );
  const pendingTrackingCount = useMemo(
    () => orderList.filter((order) => hasPendingTrackingShipmentOrder(order, shipmentsByOrder.get(order.id) ?? [])).length,
    [orderList, shipmentsByOrder]
  );
  const mobileProductById = useMemo(
    () => new Map(state.products.map((product) => [product.id, product])),
    [state.products]
  );

  const selectionMode = choosingOrders || selectedOrders.length > 0;
  const renderMobileOrderCard = (order: OrderListRow) => {
    const customer = getCustomer(order.customerId);
    const names = order.items.map(item => mobileProductById.get(item.productId)?.name || item.productId);
    const pickup = isPickupOrderSource(order.source);
    return <MobileOrderCard key={order.id}
      orderNo={order.orderNo} date={order.date} amount={calcAmountDue(order, shipmentsByOrder.get(order.id) ?? [])}
      customer={customer?.name || (isPlatformOrderSource(order.source) ? platformOrderDisplayName(order) : "未关联客户")}
      source={orderSourceLabel(order.source)} owner={orderOwnerName(order, state.personnel ?? [])}
      products={names} codes={order.fishDisplayCodes}
      planned={pickup ? "到店自提" : order.plannedShipDate || order.items.map(item => item.plannedShipDate).filter(Boolean).sort()[0]}
      today={today} tomorrow={tomorrow} active={isActiveOrder(order)}
      status={<OrderStatusTags order={order} shipments={shipmentsByOrder.get(order.id) ?? []} />}
      selecting={selectionMode} selected={selectedOrderIds.has(order.id)}
      onSelect={checked => toggleSelectedOrder(order.id, checked)}
      onOpen={tab => { setDetailInitialTab(tab); setViewOrder(order); }}
      onCustomer={customer ? () => setViewCustomerId(customer.id) : undefined}
      onDelete={permission.canDelete && canManageOrder(order) ? () => setDeleteOrder(order) : undefined}
      deletionBlocked={hasPaymentRecords(order)}
    />;
  };

  const customerDetail = viewCustomer && <OrderCustomerDetail
    key={JSON.stringify([viewCustomer.id, activeSiteId, personalWorkspace, state.user?.username, state.user?.role, state.user?.account])}
    customer={viewCustomer}
    orders={orderList}
    amountDue={order => calcAmountDue(order, shipmentsByOrder.get(order.id) ?? [])}
    renderStatus={order => <OrderStatusTags order={order} shipments={shipmentsByOrder.get(order.id) ?? []} />}
    onClose={() => setViewCustomerId(null)}
    onOpenOrder={order => { setViewCustomerId(null); setDetailInitialTab("info"); setViewOrder(order); }}
  />;

  return (
    <div className="orders-management fr-stack" data-order-layout={isMobile ? "phone" : "desktop"}>
      {personalWorkspace ? <>
        <SalesWorkbenchToolbar tab={salesTodo} onTabChange={setSalesTodo} counts={salesTodoCounts} search={mobileSearch} onSearchChange={setMobileSearch} onRefresh={() => setFollowupAttempt(value => value + 1)} />
        {salesTodo !== "followup" && followups.error && <p role="status" className="text-sm text-muted-foreground">回访待办暂时无法加载，请在「待回访」中重试；收款和发货待办仍可处理。</p>}
        <SalesWorkbenchOrderList tab={salesTodo} rows={matchingOrders.map(order => {
          const customer = getCustomer(order.customerId);
          const names = [...new Set(order.items.map(item => mobileProductById.get(item.productId)?.name).filter(Boolean))];
          const todo = salesTodoById.get(order.id);
          return { id: order.id, orderNo: order.orderNo, customer: customer?.name || (isPlatformOrderSource(order.source) ? platformOrderDisplayName(order) : "未关联客户"),
            productSummary: `${names.slice(0, 3).join("、") || "商品记录"}${names.length > 3 ? "等" : ""} · ${order.items.length} 条`, date: order.date,
            plannedDate: order.plannedShipDate || "", remaining: todo?.remaining ?? null, shippingLabel: todo?.shipment.label || "待处理" };
        })} loading={salesTodo === "followup" && followups.loading} error={salesTodo === "followup" ? followups.error : ""} onRetry={() => setFollowupAttempt(value => value + 1)}
          onOpen={id => { const order = orderList.find(entry => entry.id === id); if (order) { setDetailInitialTab(salesTodo === "collection" ? "cashier" : salesTodo === "shipment" ? "logistics" : "followup"); setViewOrder(order); } }}
          onDetails={id => { const order = orderList.find(entry => entry.id === id); if (order) { setDetailInitialTab("info"); setViewOrder(order); } }} />
      </> : <>
      <OrdersToolbar
        mobile={isMobile}
        personalWorkspace={personalWorkspace}
        scope={ownerScope}
        onScopeChange={setOwnerScope}
        status={statusFilter}
        onStatusChange={setStatusFilter}
        search={mobileSearch}
        onSearchChange={setMobileSearch}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={changeDateFrom}
        onDateToChange={changeDateTo}
        onClearOrderDates={() => { setDateFrom(""); setDateTo(""); }}
        today={today}
        quickShip={shipPlanQuickFilter}
        onQuickShipChange={changeShipPlanQuickFilter}
        plannedFrom={quickShipDate || plannedShipFrom}
        plannedTo={quickShipDate || plannedShipTo}
        onPlannedFromChange={changePlannedShipFrom}
        onPlannedToChange={changePlannedShipTo}
        onClearPlannedDates={() => changeShipPlanQuickFilter("")}
        wholesale={wholesaleFilter}
        onWholesaleChange={setWholesaleFilter}
        shippingSettlement={shippingSettlementFilter}
        onShippingSettlementChange={setShippingSettlementFilter}
        pendingTrackingOnly={pendingTrackingOnly}
        onPendingTrackingChange={setPendingTrackingOnly}
        onClear={clearOrderFilters}
        resultCount={matchingOrders.length}
        todayCount={todayShipCount}
        tomorrowCount={tomorrowShipCount}
        pendingCount={pendingTrackingCount}
        canCreate={permission.canCreate}
        onCreate={() => setNewOpen(true)}
        canClaim={permission.canUpdate}
        pendingClaims={pendingPaymentClaimCount}
        onClaim={() => { setPaymentClaimOpen(true); void loadPaymentClaims(true); }}
      />

      {!isMobile && selectedOrders.length > 0 && (
        <section aria-label="已选订单批量操作" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="font-medium" role="status">已选 {selectedOrders.length} 个订单</span>
            {!allMatchingSelected && <button type="button" className="text-sm underline underline-offset-4" onClick={() => selectOrderRows(matchingOrders, true)}>
              选择全部 {matchingOrders.length} 个搜索结果
            </button>}
            <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={() => setSelectedOrderIds(new Set())}>清空选择</button>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setExportFormatOpen(true)}>
            <Download className="size-4" />
            {pendingTrackingOnly ? "导出出库发货表" : "导出所选订单"}
          </Button>
        </section>
      )}

      {isMobile ? <div ref={mobileListRef} className="mo-results">
        <div className="mo-results-head">
          {selectionMode ? <>
            {renderPageSelection(mobileVisibleOrders)}
            <span role="status">已选 {selectedOrders.length} 单</span>
            <button type="button" onClick={() => { setSelectedOrderIds(new Set()); setChoosingOrders(false); }}>退出多选</button>
          </> : <>
            <span role="status">共 <strong>{matchingOrders.length.toLocaleString("zh-CN")}</strong> 单</span>
            <button type="button" disabled={!matchingOrders.length} onClick={() => setChoosingOrders(true)}>多选导出</button>
          </>}
        </div>
        <div className="flex flex-col gap-3">
          {mobileVisibleOrders.length === 0 ? (
            <div className="rounded-lg border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
              没有符合条件的订单
            </div>
          ) : (
            mobileVisibleOrders.map(renderMobileOrderCard)
          )}
        </div>

        {matchingOrders.length > 0 && mobileTotalPages > 1 && (
          <div className="mo-pager grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2 rounded-lg border bg-card p-2">
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={currentMobilePage <= 1}
              onClick={() => changeMobilePage(currentMobilePage - 1)}
              aria-label="上一页"
              title="上一页"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <label className="fishroom-control flex h-10 min-w-0 items-center rounded-md border px-3">
              <span className="sr-only">选择订单页码</span>
              <select
                value={currentMobilePage}
                onChange={(event) => changeMobilePage(Number(event.target.value))}
                className="size-full min-w-0 bg-transparent text-center text-sm font-medium text-foreground outline-none"
                aria-label="选择订单页码"
              >
                {Array.from({ length: mobileTotalPages }, (_, index) => index + 1).map((pageNumber) => (
                  <option key={pageNumber} value={pageNumber}>
                    第 {pageNumber} / {mobileTotalPages} 页
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={currentMobilePage >= mobileTotalPages}
              onClick={() => changeMobilePage(currentMobilePage + 1)}
              aria-label="下一页"
              title="下一页"
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
        {selectionMode && <div className="mo-selection" aria-label="已选订单批量操作" role="group">
          <Button variant="ghost" onClick={() => allMatchingSelected ? setSelectedOrderIds(new Set()) : selectOrderRows(matchingOrders, true)}>
            {allMatchingSelected ? "清空选择" : "全选 " + matchingOrders.length + " 单"}
          </Button>
          <Button disabled={!selectedOrders.length} onClick={() => setExportFormatOpen(true)}>
            <Download className="size-4" />{pendingTrackingOnly ? "导出发货表" : "导出订单"}（{selectedOrders.length}）
          </Button>
        </div>}
      </div> : <div className="md:block [&_td]:px-2.5 [&_th]:px-2.5 2xl:[&_td]:px-4 2xl:[&_th]:px-4">
	      <DataTable
	        key={orderTableFilterKey}
	        data={matchingOrders}
        hideToolbar
        emptyMessage="没有符合条件的订单，请调整或清除筛选。"
        searchKeys={[]}
        tableMinWidth="70rem"
        pageSize={20}
	        columns={[
	          {
	            key: "select",
            title: renderPageSelection,
            width: "74px",
	            render: (r) => (
	              <Checkbox
	                checked={selectedOrderIds.has(r.id)}
	                onCheckedChange={(checked) => toggleSelectedOrder(r.id, checked === true)}
	                onClick={(event) => event.stopPropagation()}
	                aria-label={`选择订单 ${r.orderNo}`}
	              />
	            ),
	          },
	          {
	            key: "customerId",
            title: "订单 / 客户",
            render: (r) => {
              const customer = getCustomer(r.customerId);
              if (!customer) {
                return isPlatformOrderSource(r.source) ? (
                  <div>
                    <div className="whitespace-nowrap font-semibold tabular-nums">{r.orderNo}</div>
                    <div className="text-sm font-medium text-foreground">{orderSourceLabel(r.source)}订单</div>
                    <div className="max-w-40 break-all text-xs text-muted-foreground">{platformOrderNoForOrder(r) || "未填写编号"}</div>
                  </div>
                ) : <div><div className="whitespace-nowrap font-semibold tabular-nums">{r.orderNo}</div><span className="text-muted-foreground">未关联客户</span></div>;
              }
              return (
                <div className="space-y-0.5">
                <div className="whitespace-nowrap font-semibold tabular-nums">{r.orderNo}</div>
                <Button
                  type="button"
                  variant="link"
                  className="h-auto max-w-44 justify-start whitespace-normal break-all p-0 text-left text-sm font-medium text-primary"
                  onClick={(event) => {
                    event.stopPropagation();
                    setViewCustomerId(customer.id);
                  }}
                >
                  {customer.name}
                </Button>
                </div>
              );
            },
          },
          {
            key: "source",
            title: "来源",
            render: (r) => r.source ? (
              <span className={`inline-flex whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium ${orderSourceBadgeClass(r.source)}`}>
                {orderSourceLabel(r.source)}
              </span>
            ) : (
              <span className="text-muted-foreground">—</span>
            ),
          },
          {
            key: "contactPerson",
            title: <span className="whitespace-nowrap">订单负责人</span>,
            render: r => <span className="block max-w-32 font-medium [overflow-wrap:anywhere]">{orderOwnerName(r, state.personnel ?? [])}</span>,
          },
          { key: "date", title: "下单日期", render: (r) => <span className="whitespace-nowrap tabular-nums">{r.date}</span> },
          {
            key: "plannedShipDate",
            title: "预计发货",
            render: (r) => {
              const activeItems = r.items.filter((item) => !item.inventoryRemovedAt);
              const todayItems = r.status === "completed" || r.status === "cancelled" ? [] : activeItems.filter((item) =>
                (effectiveItemPlannedShipDate(r, item) || item.plannedShipDate) === today
              );
              if (todayItems.length > 0) {
                return <span className="font-medium text-amber-800"><span className="block whitespace-nowrap tabular-nums">{today}</span>今日 · {todayItems.length} 件</span>;
              }
              if (!r.items.length) return <span className="text-muted-foreground">—</span>;
              const nextDate = r.plannedShipDate || activeItems
                .map((item) => item.plannedShipDate)
                .filter(Boolean)
                .sort()[0];
              if (!nextDate) return <span className="text-muted-foreground">—</span>;
              return <span className="whitespace-nowrap tabular-nums">{nextDate}</span>;
            },
          },
          {
            key: "items",
            title: <span className="whitespace-nowrap">商品数</span>,
            render: (r) => (
              <div title={r.fishDisplayCodes.length > 0 ? `鱼只编号：${r.fishDisplayCodes.join("、")}` : undefined}>
                <div>{r.items.length} 条</div>
                {r.fishDisplayCodes.length > 0 && (
                  <div className="mt-0.5 max-w-28 truncate text-xs text-muted-foreground">
                    鱼只编号 {r.fishDisplayCodes.slice(0, 3).join("、")}
                    {r.fishDisplayCodes.length > 3 ? "…" : ""}
                  </div>
                )}
              </div>
            ),
          },
          {
            key: "shippingFee",
            title: <span className="block whitespace-nowrap text-right">订单应收</span>,
            render: (r) => (
              <span className="block whitespace-nowrap text-right font-semibold tabular-nums">¥{calcAmountDue(r, shipmentsByOrder.get(r.id) ?? []).toFixed(2)}</span>
            ),
          },
          {
            key: "status",
            title: "状态",
            render: (r) => <OrderStatusTags order={r} shipments={shipmentsByOrder.get(r.id) ?? []} className="min-w-40 gap-y-1.5" />,
          },
        ]}
        actions={(row) => (
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="outline" aria-label={`查看订单 ${row.orderNo} 详情`} className="text-primary" onClick={() => setViewOrder(row)}>
              <Eye className="size-3.5" />详情
            </Button>
	            {permission.canDelete && canManageOrder(row) && (
	              <Button
		                size="sm"
		                variant="ghost"
		                aria-label={`删除订单 ${row.orderNo}`}
		                className={hasPaymentRecords(row) ? "size-8 cursor-not-allowed p-0 text-muted-foreground/60" : "size-8 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive"}
		                title={hasPaymentRecords(row) ? "已有财务流水，不能删除" : "删除订单"}
		                onClick={() => {
		                  if (hasPaymentRecords(row)) {
		                    toast.error("该订单已有财务流水，不能删除，请先在财务管理中处理");
		                    return;
	                  }
	                  setDeleteOrder(row);
	                }}
	              >
	                <Trash2 className="size-3.5" />
	              </Button>
	            )}
          </div>
        )}
      />
      </div>}
	      </>}

      <Dialog open={exportFormatOpen} onOpenChange={setExportFormatOpen}>
        <DialogContent data-order-operation="" className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{pendingTrackingOnly ? "导出出库发货表" : "导出订单信息"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <p className="text-sm text-muted-foreground">
              当前已选 {selectedOrders.length} 个订单。
              {pendingTrackingOnly
                ? "只会导出这些订单里「已出库/待发货」的商品，不包含订单里未出库或已发货的商品。"
                : "将导出选中订单的订单、商品和发货信息，不包含财务流水。"}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Button
                type="button"
                variant="outline"
                className="h-auto flex-col items-start gap-1 p-4 text-left"
                onClick={() => {
                  setExportFormatOpen(false);
                  void (async () => {
                    try {
                      if (pendingTrackingOnly) await exportPendingTrackingShipmentsExcel(selectedOrders, state);
                      else exportOrdersExcel(selectedOrders, state);
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : "导出失败，请重试");
                    }
                  })();
                }}
              >
                <span className="font-semibold">Excel</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {pendingTrackingOnly ? "出库发货表，便于二次整理" : "订单全量信息"}
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!pendingTrackingOnly}
                className="h-auto flex-col items-start gap-1 p-4 text-left"
                onClick={() => {
                  if (!pendingTrackingOnly) {
                    toast.error("Word 打印版仅用于出库发货表；订单全量信息请导出 Excel");
                    return;
                  }
                  setExportFormatOpen(false);
                  void (async () => {
                    try {
                      await exportPendingTrackingShipmentsWord(selectedOrders, state);
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : "导出失败，请重试");
                    }
                  })();
                }}
              >
                <span className="font-semibold">Word</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {pendingTrackingOnly ? "打印版，只含出库待发货商品" : "仅出库发货表可用"}
                </span>
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setExportFormatOpen(false)}>
              取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PaymentClaimDialog
        key={JSON.stringify([paymentClaimViewerKey, scopedPaymentClaimData.cashOrders.map(order => order.orderId), scopedPaymentClaimData.candidates.map(row => row.candidates.map(order => order.orderId))])}
        open={paymentClaimOpen}
        data={scopedPaymentClaimData}
        loading={paymentClaimsLoading}
        onOpenChange={setPaymentClaimOpen}
        onRefresh={() => loadPaymentClaims(true)}
        onOpenOrder={id => { const order = state.orders.find(entry => entry.id === id); if (!order) return toast.error("订单已变化，请刷新后重试"); setDetailInitialTab("cashier"); setViewOrder(order); }}
      />

      <NewOrderDialog open={newOpen} onOpenChange={setNewOpen} onCreated={setCreatedOrderId} />

      <OrderDetailDialog
        order={syncedViewOrder}
        initialTab={detailInitialTab}
        showCompletionChecks={openOrderRequest?.target === "completion" && openOrderRequest.orderId === viewOrder?.id}
        onFollowupSaved={() => setFollowupAttempt(value => value + 1)}
        allStock={allStock}
        allTankGroups={allTankGroups}
        open={!!viewOrder}
        onOpenChange={(o) => {
          if (o) return;
          setViewOrder(null);
          setDetailInitialTab("info");
          onOpenOrderRequestHandled?.();
        }}
      />

      {customerDetail}

      <AlertDialog open={!!deleteOrder} onOpenChange={(o) => !o && setDeleteOrder(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除订单</AlertDialogTitle>
            <AlertDialogDescription>
              确认彻底删除订单 {deleteOrder?.orderNo}（{deleteOrder?.date}，{getCustomer(deleteOrder?.customerId ?? "")?.name ?? "未关联客户"}）？
              {" 关联商品将恢复为在库状态，相关发货记录会一并删除。"}
              {deleteOrder?.voucher && ` 删除成功后，${deleteOrder.voucher.amount} 元抵扣券将退回客户券包。`}
              {deleteOrder && hasPaymentRecords(deleteOrder) && " 该订单已有财务流水，不能删除，请先在财务管理中处理。"}
              此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={doDeleteOrder}
              disabled={deleteOrder ? hasPaymentRecords(deleteOrder) : false}
              className="bg-red-600 hover:bg-red-700 disabled:opacity-50"
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
