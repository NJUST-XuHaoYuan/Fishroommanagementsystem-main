import { MaintenancePublicVisibilityControl } from "./MaintenancePublicVisibilityControl";
import { useState, useRef, useMemo, useEffect } from "react";
import { useStore, BioRecord, DailyLog, MaintenanceSaveResult, Order, Shipment, StockStatus, StockItem, TankGroup, isPersonnelResigned, normalizeWaterQualityParameters, uid } from "../store";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Badge } from "./ui/badge";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "./ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import { StatusBadge, statusRingClass, statusFrameClass } from "./StatusIcon";
import { Search, Fish, Camera, Clock, PackageCheck, ShoppingBag, X, Plus, ChevronDown, ChevronRight, Video, Download, ArrowRightLeft, AlertTriangle, Check, ClipboardList, FlaskConical, Truck, ExternalLink, Pencil, Trash2, Loader2, UploadCloud, ListChecks } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { toast } from "sonner";
import { getInventoryOutStockIds, isPhysicallyInTank } from "../utils/inventory";
import { canRegisterMaintenanceLoss, requireMaintenanceLossPermissions, usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { authJsonHeaders } from "../utils/authSession";
import { siteName } from "../utils/sites";
import { ORIGINAL_VIDEO_ACCEPT, downloadMedia, uploadOriginalMedia } from "../utils/media";
import { MediaVideo } from "./MediaVideo";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { buildStockPriceBaselines, buildStockPriceDetailsPatch, isStockSpecialPrice, stockPriceMode, stockPriceModeLabel } from "../utils/stockPricing";
import { StockPriceField } from "./StockPriceField";
import { StockStatusHistoryPanel } from "./StockStatusHistoryPanel";
import { FishArchiveSearch } from "./FishArchiveSearch";
import { TreatmentBucketBoard } from "./TreatmentBucketBoard";
import { OffTankTreatmentControl } from "./OffTankTreatmentControl";
import { TankFishSummary } from "./TankFishSummary";
import { mobileFishFeeding, mobileFishFeedingType, mobileFishDiseaseNote, mobileFishStatusSummary } from "../utils/mobileFishStatus";
import { StockOrderReleaseDetails, StockOrderReleaseLoadState, stockOrderReleaseTimelineEvents, useStockOrderReleaseHistory, type StockOrderReleaseEvent } from "./StockOrderReleaseHistory";
import { WaterQualityRecordsPanel } from "./WaterQualityRecordsPanel";
import { formatWaterQualityValue } from "../../../server/water-quality-value.mjs";
import { maintenanceHistoryGroupIds } from "../utils/maintenanceGroupHistory";
import { formatMaintenanceSummaryTime } from "../utils/maintenanceSummaryTime";
import { latestWaterQualityMeasurements } from "../utils/latestWaterQualityMeasurements";
import { PreciseDateTimeInput } from "./PreciseDateTimeInput";
import { TransferIssueFields, useTransferIssue } from "./TransferIssueFields";
import { TransferSlipDialog } from "./TransferSlipDialog";
import { StockTransferDialog, StockTransferPoolButton, notifyStockTransfersChanged, stockTransferRecordLabel, type StockTransferTarget } from "./StockTransferDialog";
import { RecordMediaPasteArea } from "./RecordMediaPasteArea";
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
  formatBioRecordTime,
  isoToDatetimeLocal,
  minDatetimeForDate,
  normalizeBioRecordTime,
  nowDatetimeLocal,
} from "../utils/localDateTime";

type RecordDraft = { date: string; text: string; photos: string[]; videos: string[] };

function MaintenanceSummaryTime({ value, now }: { value: string; now: number }) {
  const time = formatMaintenanceSummaryTime(value, now);
  if (!time) return <span className="text-slate-500">时间未记录</span>;
  const toneClass = {
    today: "bg-emerald-50 text-emerald-800",
    yesterday: "bg-blue-50 text-blue-800",
    dayBefore: "bg-yellow-100 text-yellow-900",
    older: "text-slate-600",
  }[time.tone];
  return <time dateTime={time.fullLabel.replace(" ", "T")} title={time.fullLabel} className="inline-flex shrink-0 items-center gap-1.5 tabular-nums">
    <span className={time.tone === "older" ? toneClass : `rounded px-1.5 py-0.5 font-medium ${toneClass}`}>{time.dateLabel}</span>
    {time.timeLabel && <span className="text-slate-600">{time.timeLabel}</span>}
  </time>;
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

function todayDateString(): string {
  return nowDatetimeLocal().slice(0, 10);
}

type DailyViewProps = {
  allTankGroups?: TankGroup[];
  allOrders?: Order[];
  allShipments?: Shipment[];
  onOpenOrder?: (orderId: string) => void;
};

export function DailyView({ allOrders, allShipments, onOpenOrder }: DailyViewProps = {}) {
  const { state, activeSiteId, setState, saveBioRecordChange, saveDailyLog, saveMaintenanceAction } = useStore();
  const permission = usePermission("daily");
  const lossPermission = usePermission("lossRecords");
  const [q, setQ] = useState("");
  const [filterStatuses, setFilterStatuses] = useState<Set<StockStatus>>(new Set());
  const [filterSoldOnly, setFilterSoldOnly] = useState(false);
  const [filterPriceMode, setFilterPriceMode] = useState<"product" | "manual" | "all">("all");
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState("visual");
  const [recordGroupFilter, setRecordGroupFilter] = useState("all");
  const [viewRecordGroupId, setViewRecordGroupId] = useState<string | null>(null);
  const [viewRecordType, setViewRecordType] = useState<"maintenance" | "water">("maintenance");
  const [, refreshSummaryDay] = useState(() => Date.now());
  const summaryNow = Date.now();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const now = Date.now();
      refreshSummaryDay(now);
      clearTimeout(timer);
      const day = 86_400_000, chinaOffset = 8 * 3_600_000;
      timer = setTimeout(refresh, day - (now + chinaOffset) % day + 100);
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearTimeout(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  const dailyViewRef = useRef<HTMLDivElement>(null);
  const tankPanelRef = useRef<HTMLDivElement>(null);
  // A new search from deep in the list should show the first match just below the toolbar.
  useEffect(() => {
    const panel = tankPanelRef.current;
    const viewport = panel?.closest(".fishroom-content");
    if (!panel || !viewport) return;
    const offset = panel.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    if (offset < 0) viewport.scrollTop += offset;
  }, [q, filterStatuses, filterSoldOnly, filterPriceMode]);

  const recordScrollSnapshotRef = useRef<{ element: HTMLElement; top: number } | null>(null);
  const recordTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Bio detail dialog state
  const [bioOpen, setBioOpen] = useState(false);
  const [bioItemId, setBioItemId] = useState<string | null>(null);
  const [conditionFish, setConditionFish] = useState<StockItem | null>(null);
  const [conditionHealth, setConditionHealth] = useState<"healthy" | "sick">("healthy");
  const [conditionFeeding, setConditionFeeding] = useState<"true" | "false" | "unknown">("unknown");
  const [conditionType, setConditionType] = useState("");
  const [conditionDiseaseNote, setConditionDiseaseNote] = useState("");
  const [conditionSaving, setConditionSaving] = useState(false);
  const conditionSaveLock = useRef<string | null>(null);
  const conditionContextKey = JSON.stringify([activeSiteId, state.user?.username, state.user?.role, state.user?.account, bioItemId]);
  const conditionContextRef = useRef(conditionContextKey); conditionContextRef.current = conditionContextKey;
  useEffect(() => { setConditionFish(null); setConditionSaving(false); conditionSaveLock.current = null; }, [conditionContextKey]);
  const [bioHistoryRevision, setBioHistoryRevision] = useState(0);
  const [bioBasePrice, setBioBasePrice] = useState("");
  const [bioPriceMode, setBioPriceMode] = useState<"product" | "manual">("product");
  const [bioPriceChanged, setBioPriceChanged] = useState(false);
  const bioPricingOriginalRef = useRef<Pick<StockItem, "basePrice" | "priceMode" | "priceOverridden"> | null>(null);
  const [bioCode, setBioCode] = useState("");
  const [bioNotes, setBioNotes] = useState("");
  const [newRecord, setNewRecord] = useState<RecordDraft>({
    date: nowDatetimeLocal(),
    text: "",
    photos: [],
    videos: [],
  });
  const [recordActionSaving, setRecordActionSaving] = useState(false);
  const newRecordIdRef = useRef(uid());
  const {
    dropZoneProps: recordMediaDropZoneProps,
    isDragging: recordMediaDragging,
    isBusy: recordMediaUploading,
    uploadStatus: recordMediaUploadStatus,
    pasteFiles: pasteRecordMedia,
    pasteFromClipboard: pasteRecordFromClipboard,
    uploadImages: uploadRecordPhotos,
    uploadVideos: uploadRecordVideos,
  } = useRecordMediaUpload(setNewRecord, permission.canCreate && bioOpen && !recordActionSaving, `daily-fish:${activeSiteId}:${bioItemId}:${bioOpen}:${newRecordIdRef.current}`);
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [editingRecordTime, setEditingRecordTime] = useState("");
  const [confirmTimeChangeOpen, setConfirmTimeChangeOpen] = useState(false);
  const [deletingRecordId, setDeletingRecordId] = useState<string | null>(null);
  const [downloadingMediaKey, setDownloadingMediaKey] = useState("");
  const photoRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);

  // Log dialog state
  const [logOpen, setLogOpen] = useState(false);
  const [editingLog, setEditingLog] = useState<DailyLog | null>(null);
  const [logSaving, setLogSaving] = useState(false);

  // Batch move state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveItemIds, setMoveItemIds] = useState<string[]>([]);
  const [moveNotes, setMoveNotes] = useState("");
  const [moveSaving, setMoveSaving] = useState(false);
  const [receiveTarget, setReceiveTarget] = useState<StockTransferTarget | undefined>();

  // Batch observation/treatment state
  const [batchRecordOpen, setBatchRecordOpen] = useState(false);
  const [batchRecordItemIds, setBatchRecordItemIds] = useState<string[]>([]);
  const [batchRecord, setBatchRecord] = useState<RecordDraft>({
    date: nowDatetimeLocal(),
    text: "",
    photos: [],
    videos: [],
  });
  const [batchRecordSaving, setBatchRecordSaving] = useState(false);
  const batchRecordSession = useRef(uid());
  const batchRecordBaseline = useRef<ReturnType<typeof maintenanceStockExpectedSnapshot>[]>([]);
  const { isBusy: batchMediaUploading, uploadStatus: batchMediaUploadStatus, uploadImages: handleBatchPhotoUpload, uploadVideos: handleBatchVideoUpload,
    pasteFromClipboard: pasteBatchFromClipboard, pasteFiles: pasteBatchMedia, dropZoneProps: batchMediaDropZoneProps, isDragging: batchMediaDragging,
  } = useRecordMediaUpload(setBatchRecord, permission.canCreate && batchRecordOpen && !batchRecordSaving, `daily-batch:${activeSiteId}:${batchRecordOpen}:${batchRecordSession.current}:${batchRecordItemIds.join(",")}`);
  const batchPhotoRef = useRef<HTMLInputElement>(null);
  const batchVideoRef = useRef<HTMLInputElement>(null);

  // Batch status state
  const [batchStatusOpen, setBatchStatusOpen] = useState(false);
  const [batchStatusItemIds, setBatchStatusItemIds] = useState<string[]>([]);
  const [batchTargetStatus, setBatchTargetStatus] = useState<StockStatus | "not_feeding">("healthy");
  const [batchFeedingType, setBatchFeedingType] = useState("");
  const [batchDiseaseNote, setBatchDiseaseNote] = useState("");
  const [batchStatusSaving, setBatchStatusSaving] = useState(false);
  const batchStatusBaselineRef = useRef<ReturnType<typeof maintenanceStockExpectedSnapshot>[]>([]);

  // Loss state
  const [lossOpen, setLossOpen] = useState(false);
  const [lossItemIds, setLossItemIds] = useState<string[]>([]);
  const [lossDate, setLossDate] = useState(todayDateString());
  const [lossReason, setLossReason] = useState("");
  const [lossProof, setLossProof] = useState<string[]>([]);
  const [lossSaving, setLossSaving] = useState(false);
  const lossPhotoRef = useRef<HTMLInputElement>(null);
  const maintenanceTicketRef = useRef<MaintenanceMutationTicket | null>(null);
  const maintenanceRequestInFlightRef = useRef(false);

  const today = todayDateString();
  const nowForRecord = nowDatetimeLocal();
  const shippedOutStockIds = getInventoryOutStockIds(state);
  const canRegisterLoss = canRegisterMaintenanceLoss(permission.canDelete, lossPermission.canCreate);
  const requireLossPermissions = () => requireMaintenanceLossPermissions(
    () => permission.requirePermission("delete"),
    () => lossPermission.requirePermission("create"),
  );
  const canBatchSelect = permission.canCreate || permission.canUpdate || canRegisterLoss;
  const product = (id: string) => state.products.find((p) => p.id === id);
  const priceBaselineByProduct = useMemo(
    () => buildStockPriceBaselines(
      state.stock.filter((item) => !item.lost && isPhysicallyInTank(item, shippedOutStockIds)),
      state.products,
    ),
    [state.stock, state.products, shippedOutStockIds],
  );
  const isSpecialPrice = (item: StockItem) => {
    return isStockSpecialPrice(item, product(item.productId), priceBaselineByProduct);
  };
  const priceBadgeText = (item: StockItem) => `¥${Number(item.basePrice ?? 0).toFixed(0)}`;
  const batch = (id: string) => state.batches.find((b) => b.id === id);
  const stockItem = (id: string) => state.stock.find((s) => s.id === id);
  const timelineOrders = allOrders ?? state.orders;
  const timelineShipments = allShipments ?? state.shipments;
  const relatedOrderForStock = (stockItemId: string) =>
    timelineOrders.find((order) =>
      order.status !== "cancelled" && order.items.some((item) => item.stockItemId === stockItemId)
    );

  const subTankName = (id: string) => {
    for (const g of state.tankGroups) {
      const t = g.subTanks.find((x) => x.id === id);
      if (t) return `${g.name} / ${t.name}`;
    }
    return "—";
  };
  const fishLocation = (item: StockItem) => item.offTankTreatment
    ? `治疗桶 ${item.offTankTreatment.bucketNo}`
    : subTankName(item.subTankId);
  const groupIdBySubTank = (subTankId?: string) => {
    if (!subTankId) return "";
    return state.tankGroups.find((group) =>
      group.subTanks.some((tank) => tank.id === subTankId)
    )?.id ?? "";
  };
  const logGroupId = (log: DailyLog) => log.tankGroupId || groupIdBySubTank(log.subTankId);
  const groupName = (groupId?: string) =>
    state.tankGroups.find((group) => group.id === groupId)?.name ?? "—";
  const currentOperator =
    (state.personnel ?? []).find((person) => person.username === state.user?.username && !isPersonnelResigned(person))?.name ??
    state.user?.username ??
    "";
  const operatorOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: { value: string; label: string }[] = [];

    for (const person of state.personnel ?? []) {
      if (isPersonnelResigned(person)) continue;
      const value = person.name || person.username;
      if (!value || seen.has(value)) continue;
      seen.add(value);
      options.push({
        value,
        label: person.username && person.username !== value ? `${value}（${person.username}）` : value,
      });
    }

    if (editingLog?.operator && !seen.has(editingLog.operator)) {
      options.unshift({ value: editingLog.operator, label: `${editingLog.operator}（历史）` });
    }

    return options;
  }, [state.personnel, editingLog?.operator]);
  const logsByGroup = useMemo(() => {
    const map = new Map<string, DailyLog[]>();
    for (const log of state.logs ?? []) {
      for (const gid of maintenanceHistoryGroupIds(log, state.tankGroups, logGroupId(log))) {
        map.set(gid, [...(map.get(gid) ?? []), log]);
      }
    }
    for (const [gid, logs] of map) {
      map.set(gid, logs.sort((a, b) =>
        (Date.parse(normalizeBioRecordTime(b.date)) || 0) - (Date.parse(normalizeBioRecordTime(a.date)) || 0)
      ));
    }
    return map;
  }, [state.logs, state.tankGroups]);
  const waterRecordsByGroup = useMemo(() => {
    const map = new Map<string, typeof state.waterQualityRecords>();
    for (const record of state.waterQualityRecords ?? []) {
      for (const gid of maintenanceHistoryGroupIds(record, state.tankGroups)) {
        map.set(gid, [...(map.get(gid) ?? []), record]);
      }
    }
    for (const [groupId, records] of map) {
      map.set(groupId, records.sort((a, b) => (Date.parse(b.measuredAt) || 0) - (Date.parse(a.measuredAt) || 0)));
    }
    return map;
  }, [state.waterQualityRecords, state.tankGroups]);
  const waterSummariesByGroup = useMemo(() => {
    const parameterOrder = normalizeWaterQualityParameters(state.systemSettings).map(parameter => parameter.id);
    return new Map([...waterRecordsByGroup].map(([groupId, records]) =>
      [groupId, latestWaterQualityMeasurements(records, parameterOrder)]
    ));
  }, [waterRecordsByGroup, state.systemSettings]);

  const openGroupRecords = (groupId: string, recordType: "maintenance" | "water", trigger: HTMLButtonElement) => {
    recordTriggerRef.current = trigger;
    let scrollElement = dailyViewRef.current?.parentElement ?? null;
    while (scrollElement) {
      const style = window.getComputedStyle(scrollElement);
      if (/(auto|scroll)/.test(style.overflowY) && scrollElement.scrollHeight > scrollElement.clientHeight) break;
      scrollElement = scrollElement.parentElement;
    }
    const fallbackScrollElement = document.scrollingElement instanceof HTMLElement
      ? document.scrollingElement
      : document.documentElement;
    const snapshotElement = scrollElement ?? fallbackScrollElement;
    recordScrollSnapshotRef.current = { element: snapshotElement, top: snapshotElement.scrollTop };
    setViewRecordType(recordType);
    setViewRecordGroupId(groupId);
  };
  const closeGroupRecords = () => {
    const snapshot = recordScrollSnapshotRef.current;
    setViewRecordGroupId(null);
    if (!snapshot) return;
    window.requestAnimationFrame(() => {
      snapshot.element.scrollTop = snapshot.top;
      recordScrollSnapshotRef.current = null;
      if (recordTriggerRef.current?.isConnected) recordTriggerRef.current.focus({ preventScroll: true });
      recordTriggerRef.current = null;
    });
  };
  const viewRecordGroup = viewRecordGroupId
    ? state.tankGroups.find((group) => group.id === viewRecordGroupId) ?? null
    : null;

  const toggleStatusFilter = (st: StockStatus) =>
    setFilterStatuses((prev) => {
      const next = new Set(prev);
      next.has(st) ? next.delete(st) : next.add(st);
      return next;
    });

  const normalizeSearchText = (value: string) =>
    value
      .toLowerCase()
      .replace(/[－–—]/g, "-")
      .replace(/\s+/g, "")
      .trim();

  const tankContextBySubId = (subTankId: string) => {
    for (const group of state.tankGroups) {
      const tank = group.subTanks.find((x) => x.id === subTankId);
      if (tank) return { group, tank };
    }
    return null;
  };

  // 是否有任何过滤条件激活
  const term = normalizeSearchText(q);
  const anyFilter = filterStatuses.size > 0 || filterSoldOnly || filterPriceMode !== "all" || term.length > 0;
  const matchesPriceMode = (item: StockItem) => filterPriceMode === "all" || stockPriceMode(item, product(item.productId)) === filterPriceMode;

  const tankMatchesTerm = (group: (typeof state.tankGroups)[number], tank: (typeof state.tankGroups)[number]["subTanks"][number]) => {
    if (!term) return false;
    const groupName = normalizeSearchText(group.name);
    const tankName = normalizeSearchText(tank.name);
    return (
      groupName.includes(term) ||
      tankName.includes(term) ||
      normalizeSearchText(`${group.name}/${tank.name}`).includes(term) ||
      normalizeSearchText(`${group.name}${tank.name}`).includes(term)
    );
  };

  // 单条鱼是否通过过滤
  const itemMatches = (s: StockItem): boolean => {
    if (!isPhysicallyInTank(s, shippedOutStockIds)) return false;
    if (!matchesPriceMode(s)) return false;
    if (filterStatuses.size > 0 || filterSoldOnly) {
      const matchesStatus = filterStatuses.has(s.status) && !s.sold;
      const matchesSold = filterSoldOnly && Boolean(s.sold);
      if (!matchesStatus && !matchesSold) return false;
    }
    if (term) {
      const p = product(s.productId);
      const pName = normalizeSearchText(p?.name ?? "");
      const code = normalizeSearchText(s.code ?? "");
      const stockId = normalizeSearchText(s.id);
      const notes = normalizeSearchText(s.notes ?? "");
      const treatment = s.offTankTreatment ? normalizeSearchText(`治疗桶${s.offTankTreatment.bucketNo}`) : "";
      const ctx = tankContextBySubId(s.subTankId);
      const gName = ctx ? normalizeSearchText(ctx.group.name) : "";
      const tName = ctx ? normalizeSearchText(ctx.tank.name) : "";
      if (!pName.includes(term) && !code.includes(term) && !stockId.includes(term) && !gName.includes(term) && !tName.includes(term) && !notes.includes(term) && !treatment.includes(term))
        return false;
    }
    return true;
  };

  const subTankMatchesFilters = (g: (typeof state.tankGroups)[number], t: (typeof state.tankGroups)[number]["subTanks"][number]) => {
    if (filterPriceMode === "all" && term && tankMatchesTerm(g, t)) return true;
    return state.stock.some((s) => s.subTankId === t.id && itemMatches(s));
  };

  const filteredGroups = state.tankGroups.filter((g) => {
    if (!anyFilter) return true;
    if (filterPriceMode === "all" && term && normalizeSearchText(g.name).includes(term)) return true;
    return g.subTanks.some((t) => subTankMatchesFilters(g, t));
  });

  const visibleGroups = filteredGroups;

  const visibleSubTanks = (g: (typeof state.tankGroups)[number]) =>
    anyFilter ? g.subTanks.filter((t) => subTankMatchesFilters(g, t)) : g.subTanks;

  const stockBySub = (subId: string) => {
    const ctx = tankContextBySubId(subId);
    const matchedByTank = !!ctx && term.length > 0 && tankMatchesTerm(ctx.group, ctx.tank);
    return state.stock.filter((s) =>
      s.subTankId === subId &&
      isPhysicallyInTank(s, shippedOutStockIds) &&
      matchesPriceMode(s) &&
      (!anyFilter || matchedByTank || itemMatches(s))
    );
  };

  /** 同一子缸内按 productId 分组 */
  const groupByProduct = (items: ReturnType<typeof stockBySub>) => {
    const map = new Map<string, typeof items>();
    for (const s of items) {
      const arr = map.get(s.productId) ?? [];
      arr.push(s);
      map.set(s.productId, arr);
    }
    return [...map.entries()];
  };

  const toggleExpand = (key: string) =>
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const toggleGroupExpand = (groupId: string) =>
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      next.has(groupId) ? next.delete(groupId) : next.add(groupId);
      return next;
    });

  const toggleSelectItem = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const toggleVisibleSelection = (items: StockItem[], emptyMessage: string) => {
    if (!canBatchSelect) {
      permission.requirePermission("create");
      return;
    }
    const ids = items.map((item) => item.id);
    if (ids.length === 0) {
      toast.error(emptyMessage);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      ids.forEach((id) => {
        allSelected ? next.delete(id) : next.add(id);
      });
      return next;
    });
  };

  const enterSelectMode = () => {
    if (!canBatchSelect) {
      permission.requirePermission("create");
      return;
    }
    setSelectMode((v) => {
      const next = !v;
      if (!next) setSelectedIds(new Set());
      return next;
    });
  };

  const selectedItems = Array.from(selectedIds)
    .map((id) => stockItem(id))
    .filter(Boolean) as StockItem[];

  const movingItems = moveItemIds
    .map((id) => stockItem(id))
    .filter(Boolean) as StockItem[];
  const moveIssue = useTransferIssue(moveOpen, movingItems);
  const [issuedSlipNo, setIssuedSlipNo] = useState("");
  const batchRecordItems = batchRecordItemIds
    .map((id) => stockItem(id))
    .filter(Boolean) as StockItem[];
  const batchRecordMinDate = batchRecordItems.reduce(
    (latest, item) => (item.inDate && item.inDate > latest ? item.inDate : latest),
    ""
  );
  const batchStatusItems = batchStatusItemIds
    .map((id) => stockItem(id))
    .filter(Boolean) as StockItem[];
  const lossItems = lossItemIds
    .map((id) => stockItem(id))
    .filter(Boolean) as StockItem[];
  const lossMinDate = lossItems.reduce(
    (latest, item) => (item.inDate && item.inDate > latest ? item.inDate : latest),
    ""
  );
  const lossRelatedOrderNos = Array.from(new Set(
    lossItems
      .map((item) => relatedOrderForStock(item.id)?.orderNo)
      .filter((orderNo): orderNo is string => !!orderNo)
  ));
  const changeLossDate = (value: string) => {
    if (value && value > today) {
      toast.error("损耗日期不能晚于今天");
      return;
    }
    if (lossMinDate && value && value < lossMinDate) {
      toast.error(`损耗日期不能早于最晚入库日期 ${lossMinDate}`);
      return;
    }
    setLossDate(value);
  };

  const changeBatchRecordDate = (value: string) => {
    const normalized = normalizeBioRecordTime(value);
    if (normalized && normalized > nowForRecord) {
      toast.error("记录时间不能晚于当前时间");
      return;
    }
    const minTime = minDatetimeForDate(batchRecordMinDate);
    if (normalized && minTime && normalized < minTime) {
      toast.error(`记录时间不能早于最晚入库日期 ${batchRecordMinDate}`);
      return;
    }
    setBatchRecord((p) => ({ ...p, date: normalized }));
  };

  const openMoveDialog = (ids: string[]) => {
    if (!permission.requirePermission("update")) return;
    const validIds = Array.from(new Set(ids)).filter((id) => {
      const item = stockItem(id);
      return item && isPhysicallyInTank(item, shippedOutStockIds);
    });
    if (validIds.length === 0) return toast.error("请选择要移缸的鱼");
    setMoveItemIds(validIds);
    setMoveNotes("");
    maintenanceTicketRef.current = null;
    setBioOpen(false);
    setMoveOpen(true);
  };

  const submitMove = async () => {
    if (!permission.requirePermission("update")) return;
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (moveItemIds.length === 0) return toast.error("请选择要移缸的鱼");
    if (movingItems.length !== moveItemIds.length || movingItems.some((item) => !isPhysicallyInTank(item, shippedOutStockIds)))
      return toast.error("所选鱼的库存状态已变化，请关闭弹窗并刷新后重新选择");
    if (moveIssue.issueError) return toast.error(moveIssue.issueError);
    const change = {
      mode: "transferIssue" as const,
      ...moveIssue.payload,
      itemIds: movingItems.map((item) => item.id),
      expectedItems: movingItems.map(maintenanceStockExpectedSnapshot),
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
    setMoveOpen(false);
    setSelectedIds(new Set());
    setSelectMode(false);
    notifyStockTransfersChanged();
    toast.success(`已签发 ${moveItemIds.length} 条，等待目标缸签收`);
  };

  const openBatchStatusDialog = (ids: string[]) => {
    if (!permission.requirePermission("update")) return;
    const validIds = Array.from(new Set(ids)).filter((id) => {
      const item = stockItem(id);
      return item && isPhysicallyInTank(item, shippedOutStockIds);
    });
    if (validIds.length === 0) return toast.error("请选择要设置状态的鱼");
    setBatchStatusItemIds(validIds);
    batchStatusBaselineRef.current = validIds.map(id => maintenanceStockExpectedSnapshot(stockItem(id)!));
    setBatchTargetStatus("healthy");
    setBatchFeedingType(""); setBatchDiseaseNote("");
    maintenanceTicketRef.current = null;
    setBioOpen(false);
    setBatchStatusOpen(true);
  };

  const submitBatchStatus = async () => {
    if (!permission.requirePermission("update")) return;
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (batchStatusItems.length === 0) return toast.error("请选择要设置状态的鱼");
    const feedingType = batchFeedingType.trim();
    const diseaseNote = batchDiseaseNote.trim();
    if (diseaseNote.length > 300) return toast.error("疾病备注最多填写 300 个字符");
    if (feedingType.length > 100) return toast.error("开口类型最多填写 100 个字符");
    const statusLabel = batchTargetStatus === "not_feeding" ? "不开口" : batchTargetStatus === "healthy" ? "健康" : statusMeta[batchTargetStatus].label;
    const changedCount = batchStatusItems.filter(item => batchTargetStatus === "feeding"
      ? mobileFishFeeding(item) !== true || !!feedingType && mobileFishFeedingType(item) !== feedingType
      : batchTargetStatus === "not_feeding" ? mobileFishFeeding(item) !== false
      : (item.status === "sick") !== (batchTargetStatus === "sick") || batchTargetStatus === "sick" && !!diseaseNote && mobileFishDiseaseNote(item) !== diseaseNote).length;
    if (changedCount === 0) return toast.error("所选鱼的状态与标注均无变化");
    if (!confirmWrite("批量状态", `将 ${batchStatusItems.length} 条鱼设置为「${statusLabel}」${batchTargetStatus === "feeding" && feedingType ? `，开口类型为「${feedingType}」` : batchTargetStatus === "sick" && diseaseNote ? `，疾病备注为「${diseaseNote}」` : ""}。`)) return;
    const change = {
      mode: "status" as const,
      itemIds: batchStatusItems.map((item) => item.id),
      expectedItems: batchStatusBaselineRef.current,
      ...(batchTargetStatus === "feeding" ? { feeding: true, ...(feedingType ? { feedingType } : {}) }
        : batchTargetStatus === "not_feeding" ? { feeding: false }
        : { healthStatus: batchTargetStatus as "healthy" | "sick", ...(batchTargetStatus === "sick" && diseaseNote ? { diseaseNote } : {}) }),
    };
    const ticket = maintenanceMutationTicket(maintenanceTicketRef.current, change, createMaintenanceClientMutationId);
    maintenanceTicketRef.current = ticket;
    if (!beginMaintenanceRequest(maintenanceRequestInFlightRef)) return;
    setBatchStatusSaving(true);
    let saveResult: MaintenanceSaveResult = { ok: false };
    try {
      saveResult = await saveMaintenanceAction({ ...change, clientMutationId: ticket.clientMutationId });
    } finally {
      finishMaintenanceRequest(maintenanceRequestInFlightRef);
      setBatchStatusSaving(false);
    }
    if (!saveResult.ok) return toast.error(saveResult.error || "状态保存失败，请刷新后重试");
    maintenanceTicketRef.current = null;
    setBatchStatusOpen(false);
    setBatchStatusItemIds([]);
    setSelectedIds(new Set());
    setSelectMode(false);
    toast.success(`已更新状态 ${changedCount} 条`);
  };

  const openBatchRecordDialog = (ids: string[]) => {
    if (!permission.requirePermission("create")) return;
    const validIds = Array.from(new Set(ids)).filter((id) => {
      const item = stockItem(id);
      return item && isPhysicallyInTank(item, shippedOutStockIds);
    });
    if (validIds.length === 0) return toast.error("请选择要维护记录的鱼");
    batchRecordSession.current = uid();
    batchRecordBaseline.current = validIds.map(id => maintenanceStockExpectedSnapshot(stockItem(id)!));
    setBatchRecordItemIds(validIds);
    setBatchRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
    maintenanceTicketRef.current = null;
    setBioOpen(false);
    setBatchRecordOpen(true);
  };

  const submitBatchRecord = async () => {
    if (!permission.requirePermission("create")) return;
    if (batchMediaUploading) return toast.info("请等待照片或视频上传完成");
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (batchRecordItems.length === 0) return toast.error("请选择要维护记录的鱼");
    if (!batchRecord.date) return toast.error("请选择记录时间");
    const recordTime = normalizeBioRecordTime(batchRecord.date);
    if (recordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const minTime = minDatetimeForDate(batchRecordMinDate);
    if (minTime && recordTime < minTime) return toast.error(`记录时间不能早于最晚入库日期 ${batchRecordMinDate}`);
    if (!batchRecord.text.trim() && batchRecord.photos.length === 0 && batchRecord.videos.length === 0) {
      return toast.error("请填写记录内容或上传照片/视频");
    }
    if (!confirmWrite("批量维护", `将给 ${batchRecordItems.length} 条鱼添加同一条观察/治疗记录。`)) return;
    const change = {
      mode: "record" as const,
      itemIds: batchRecordItems.map((item) => item.id),
      expectedItems: batchRecordBaseline.current,
      recordDate: recordTime,
      recordText: batchRecord.text.trim(),
      recordPhotos: batchRecord.photos,
      recordVideos: batchRecord.videos,
    };
    const ticket = maintenanceMutationTicket(maintenanceTicketRef.current, change, createMaintenanceClientMutationId);
    maintenanceTicketRef.current = ticket;
    if (!beginMaintenanceRequest(maintenanceRequestInFlightRef)) return;
    setBatchRecordSaving(true);
    let saveResult: MaintenanceSaveResult = { ok: false };
    try {
      saveResult = await saveMaintenanceAction({ ...change, clientMutationId: ticket.clientMutationId });
    } finally {
      finishMaintenanceRequest(maintenanceRequestInFlightRef);
      setBatchRecordSaving(false);
    }
    if (!saveResult.ok) return toast.error(saveResult.error || "保存失败，请刷新后重试");
    maintenanceTicketRef.current = null;
    setBatchRecordOpen(false);
    setBatchRecordItemIds([]);
    setBatchRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
    setSelectedIds(new Set());
    setSelectMode(false);
    toast.success(`已添加观察/治疗记录 ${batchRecordItems.length} 条`);
  };

  const openLossDialog = (ids: string | string[]) => {
    if (!requireLossPermissions()) return;
    const validIds = Array.from(new Set(Array.isArray(ids) ? ids : [ids])).filter((id) => {
      const item = stockItem(id);
      return item && isPhysicallyInTank(item, shippedOutStockIds);
    });
    if (validIds.length === 0) return toast.error("请选择要报损的鱼");
    setLossItemIds(validIds);
    setLossDate(today);
    setLossReason("");
    setLossProof([]);
    maintenanceTicketRef.current = null;
    setBioOpen(false);
    setLossOpen(true);
  };

  const handleLossProofUpload = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach(async (file) => {
      if (!file.type.startsWith("image/")) { toast.error("请选择图片文件"); return; }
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
    if (!requireLossPermissions()) return;
    if (isMaintenanceRequestInFlight(maintenanceRequestInFlightRef)) return;
    if (lossItems.length === 0) return toast.error("请选择要报损的鱼");
    if (!lossDate) return toast.error("请选择损耗日期");
    if (lossDate > today) return toast.error("损耗日期不能晚于今天");
    if (lossMinDate && lossDate < lossMinDate) return toast.error(`损耗日期不能早于最晚入库日期 ${lossMinDate}`);
    if (lossProof.length === 0) return toast.error("请上传损耗照片凭证");
    const reason = lossReason.trim();
    if (!confirmWrite("登记损耗", `损耗后 ${lossItems.length} 条鱼会从在缸库存中移除，并生成损耗记录。`)) return;
    const change = {
      mode: "loss" as const,
      itemIds: lossItems.map((item) => item.id),
      expectedItems: lossItems.map(maintenanceStockExpectedSnapshot),
      lossDate,
      lossReason: reason,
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
    setLossOpen(false);
    setLossItemIds([]);
    setLossProof([]);
    setSelectedIds(new Set());
    setSelectMode(false);
    if (lossRelatedOrderNos.length > 0) {
      toast.success(`已登记损耗 ${lossItems.length} 条；请到订单 ${lossRelatedOrderNos.join("、")} 里点击退商品并填写退款金额`);
    } else {
      toast.success(`已登记损耗 ${lossItems.length} 条`);
    }
  };

  // Get the display icon URL for a stock item
  const getItemIcon = (itemId: string, productId: string): string => {
    const recs = state.bioRecords
      .filter((r) => r.stockItemId === itemId && r.photos.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (recs.length > 0) {
      const last = recs[recs.length - 1];
      return last.photos[last.photos.length - 1];
    }
    return product(productId)?.imageUrl ?? "";
  };

  // Open bio detail dialog
  const loadBioRecords = async (stockItemId: string) => {
    try {
      const response = await fetch(`/api/bio-records?stockItemId=${encodeURIComponent(stockItemId)}`, { headers: authJsonHeaders() });
      const result = await response.json();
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
    } catch (error) {
      console.error("Failed to load bio records:", error);
      toast.error("养殖记录加载失败，请刷新后重试");
    }
  };

  const openBio = (item: StockItem) => {
    setBioItemId(item.id);
    setConditionFish(null);
    setBioBasePrice(item.basePrice && item.basePrice > 0 ? String(item.basePrice) : "");
    setBioPriceMode(stockPriceMode(item, product(item.productId)));
    setBioPriceChanged(false);
    bioPricingOriginalRef.current = { basePrice: item.basePrice, ...(item.priceMode !== undefined ? { priceMode: item.priceMode } : {}), priceOverridden: item.priceOverridden };
    setBioCode(item.code ?? "");
    setBioNotes(item.notes ?? "");
    setNewRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
    newRecordIdRef.current = uid();
    setEditingRecordId(null);
    setEditingRecordTime("");
    setBioOpen(true);
    void loadBioRecords(item.id);
  };

  // Build timeline for bio detail
  const orderReleaseHistory = useStockOrderReleaseHistory(bioItemId, bioOpen);
  const buildTimeline = (item: StockItem) => {
    const events: Array<
      | StockOrderReleaseEvent
      | { type: "stock_in"; date: string; batchNo: string }
      | {
          type: "record";
          id: string;
          date: string;
          text: string;
          photos: string[];
          videos: string[];
          sourceType?: string;
          publicHidden?: boolean;
          tankGroupName?: string;
          subTankName?: string;
          bucketNo?: string;
          operator?: string;
        }
      | { type: "sold"; date: string; orderId: string; orderNo: string }
      | { type: "shipment"; date: string; orderId: string; orderNo: string; carrier: string; trackingNo: string; status: string; shipMethod?: string }
    > = [];

    const b = batch(item.batchId);
    events.push({ type: "stock_in", date: item.inDate, batchNo: b?.batchNo ?? "—" });
    events.push(...stockOrderReleaseTimelineEvents(orderReleaseHistory.records));

    const recs = state.bioRecords
      .filter((r) => r.stockItemId === item.id)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const r of recs) {
      events.push({
        type: "record",
        id: r.id,
        date: r.date,
        text: r.text,
        photos: r.photos,
        videos: r.videos ?? [],
        sourceType: r.sourceType,
        publicHidden: r.publicHidden,
        tankGroupName: r.tankGroupName,
        subTankName: r.subTankName,
        bucketNo: r.bucketNo,
        operator: r.operator,
      });
    }

    // timeline: 只要有关联的有效订单，就显示销售记录（不依赖 sold 字段）
    const order = timelineOrders.find((o) =>
      o.items.some((i) => i.stockItemId === item.id) && o.status !== "cancelled"
    );
    if (order) {
      events.push({ type: "sold", date: order.date, orderId: order.id, orderNo: order.orderNo });
    }
    for (const shipment of timelineShipments.filter((shipment) =>
      Array.isArray(shipment.itemStockIds) && shipment.itemStockIds.includes(item.id)
    )) {
      const shipmentOrder = timelineOrders.find((order) => order.id === shipment.orderId);
      events.push({
        type: "shipment",
        date: shipment.shipDate,
        orderId: shipment.orderId,
        orderNo: shipmentOrder?.orderNo ?? "—",
        carrier: shipment.carrier,
        trackingNo: shipment.trackingNo,
        status: shipment.status,
        shipMethod: shipment.shipMethod,
      });
    }

    return events.sort((a, b) => a.date.localeCompare(b.date));
  };

  const bioItem = bioItemId ? state.stock.find((s) => s.id === bioItemId) : null;
  // Keep the location where entry began. A deliberate bucket change during
  // editing must be visible before the draft can follow the fish.
  const draftInProgress = bioOpen && (hasBioRecordDraftContent(newRecord) || recordMediaUploading);
  const draftFish = useRef<StockItem | null>(null);
  useEffect(() => {
    if (!draftInProgress) draftFish.current = null;
    else if (bioItem && draftFish.current?.id !== bioItem.id) draftFish.current = bioItem;
  }, [draftInProgress, bioItem]);
  const recordDestination = (item: StockItem) => {
    const previous = draftFish.current;
    const changed = previous && (previous.offTankTreatmentRevision !== item.offTankTreatmentRevision || previous.subTankId !== item.subTankId);
    return changed ? `填写期间位置已变化，请确认这条记录应记在当前位置（${fishLocation(item)}）。`
      : item.offTankTreatment ? `记录位置为${fishLocation(item)}。` : "";
  };
  const bioProduct = bioItem ? product(bioItem.productId) : null;
  const bioPriceLocked = Boolean(bioItem && (bioItem.sold || bioItem.lost || shippedOutStockIds.has(bioItem.id) ||
    timelineOrders.some(order => order.status !== "cancelled" && order.items.some(item => item.stockItemId === bioItem.id && !String(item.inventoryRemovedAt ?? "").trim()))));
  const timeline = bioItem ? buildTimeline(bioItem) : [];
  const editingRecord = editingRecordId
    ? state.bioRecords.find((record) => record.id === editingRecordId) ?? null
    : null;
  const deletingRecord = deletingRecordId
    ? state.bioRecords.find((record) => record.id === deletingRecordId) ?? null
    : null;
  const changeBioRecordDate = (value: string) => {
    const normalized = normalizeBioRecordTime(value);
    if (normalized && normalized > nowForRecord) {
      toast.error("记录时间不能晚于当前时间");
      return;
    }
    const minTime = minDatetimeForDate(bioItem?.inDate);
    if (bioItem && normalized && minTime && normalized < minTime) {
      toast.error("记录时间不能早于入库日期");
      return;
    }
    setNewRecord((p) => ({ ...p, date: normalized }));
  };

  const openFishCondition = (item: StockItem) => {
    if (!permission.requirePermission("update")) return;
    const feeding = mobileFishFeeding(item);
    setConditionFish({ ...item });
    setConditionHealth(item.status === "sick" ? "sick" : "healthy");
    setConditionFeeding(feeding === null ? "unknown" : feeding ? "true" : "false");
    setConditionType(mobileFishFeedingType(item));
    setConditionDiseaseNote(mobileFishDiseaseNote(item));
  };

  const saveFishCondition = async () => {
    if (!conditionFish || conditionSaveLock.current || !permission.requirePermission("update")) return;
    const feedingType = conditionType.trim();
    const diseaseNote = conditionDiseaseNote.trim();
    if (diseaseNote.length > 300) return toast.error("疾病备注最多填写 300 个字符");
    if (feedingType.length > 100) return toast.error("开口类型最多填写 100 个字符");
    const details = {
      healthStatus: conditionHealth,
      diseaseNote: conditionHealth === "sick" ? diseaseNote : "",
      ...(conditionFeeding !== "unknown" ? { feeding: conditionFeeding === "true", feedingType: conditionFeeding === "true" ? feedingType : "" } : {}),
    };
    const requestId = uid();
    const requestContext = conditionContextRef.current;
    conditionSaveLock.current = requestId;
    setConditionSaving(true);
    try {
      const result = await saveBioRecordChange({
        action: "saveDetails", stockItemId: conditionFish.id, expectedSubTankId: conditionFish.subTankId,
        expectedOffTankTreatmentRevision: conditionFish.offTankTreatmentRevision ?? "",
        details,
        expectedDetails: { status: conditionFish.status, feeding: mobileFishFeeding(conditionFish), feedingType: mobileFishFeedingType(conditionFish), diseaseNote: mobileFishDiseaseNote(conditionFish) },
      });
      if (conditionContextRef.current !== requestContext || conditionSaveLock.current !== requestId) return;
      if (!result.ok) return toast.error(result.error || "状态保存失败，请刷新后重试");
      setConditionFish(null);
      setBioHistoryRevision(value => value + 1);
      toast.success("健康与开口状态已保存");
    } catch (error) {
      if (conditionContextRef.current === requestContext && conditionSaveLock.current === requestId) toast.error(error instanceof Error ? error.message : "状态保存失败，请重试");
    } finally {
      if (conditionSaveLock.current === requestId) { conditionSaveLock.current = null; setConditionSaving(false); }
    }
  };

  // Save editable identity, pricing, notes and any pending observation record.
  const saveBio = async () => {
    if (!bioItemId) return;
    if (!permission.requirePermission("update")) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    const savePendingRecord = hasBioRecordDraftContent(newRecord);
    let pendingRecordTime = "";
    if (savePendingRecord) {
      if (!permission.requirePermission("create")) return;
      if (!newRecord.date) return toast.error("请选择记录时间");
      pendingRecordTime = normalizeBioRecordTime(newRecord.date);
      if (pendingRecordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
      const currentItem = stockItem(bioItemId);
      const minTime = minDatetimeForDate(currentItem?.inDate);
      if (currentItem && minTime && pendingRecordTime < minTime) {
        return toast.error("记录时间不能早于入库日期");
      }
    }
    const currentItem = stockItem(bioItemId);
    if (!currentItem) return toast.error("生物不存在，请刷新后重试");
    if (bioPriceChanged && bioPriceLocked) return toast.error("已售、损耗或关联订单的库存不能改价，请重新打开详情核对");
    let pricingPatch;
    try {
      pricingPatch = buildStockPriceDetailsPatch(bioPricingOriginalRef.current ?? currentItem, {
        changed: bioPriceChanged,
        mode: bioPriceMode,
        price: Number(bioPriceMode === "product" ? bioProduct?.defaultPrice : bioBasePrice),
      });
    } catch (error) {
      return toast.error(error instanceof Error ? error.message : "价格信息无效");
    }
    if (!confirmWrite(
      "修改",
      savePendingRecord
        ? `将保存鱼的信息，并新增当前填写的观察/治疗记录及媒体。${recordDestination(currentItem)}`
        : bioPriceChanged ? "将保存鱼的价格来源、售价、编号和备注。" : "将保存鱼的编号和备注，价格保持不变。",
    )) return;
    const pendingRecord = savePendingRecord
      ? bioRecordFromDraft(newRecord, { id: newRecordIdRef.current, stockItemId: bioItemId, date: pendingRecordTime })
      : null;
    setRecordActionSaving(true);
    const result = await saveBioRecordChange({
      action: "saveDetails",
      stockItemId: bioItemId,
      details: {
        ...pricingPatch.details,
        code: bioCode.trim(),
        notes: bioNotes,
      },
      expectedDetails: {
        ...pricingPatch.expectedDetails,
        code: currentItem.code ?? "",
        notes: currentItem.notes ?? "",
      },
      ...(pendingRecord ? {
        expectedSubTankId: currentItem.subTankId,
        expectedOffTankTreatmentRevision: currentItem.offTankTreatmentRevision ?? "",
        record: expectedBioRecord(pendingRecord),
      } : {}),
    });
    setRecordActionSaving(false);
    if (!result.ok) return toast.error(result.error || "保存失败，请重试");
    if (pendingRecord) {
      setNewRecord({ date: nowDatetimeLocal(), text: "", photos: [], videos: [] });
      newRecordIdRef.current = uid();
    }
    setBioOpen(false);
    toast.success(pendingRecord ? "鱼的信息和观察记录已更新" : "鱼的信息已更新");
  };

  // Add bio record
  const addBioRecord = async () => {
    if (!bioItemId) return;
    if (!permission.requirePermission("create")) return;
    if (recordMediaUploading) return toast.info("请等待照片或视频上传完成");
    if (!newRecord.date) return toast.error("请选择记录时间");
    const currentItem = stockItem(bioItemId);
    const recordTime = normalizeBioRecordTime(newRecord.date);
    if (recordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const minTime = minDatetimeForDate(currentItem?.inDate);
    if (currentItem && minTime && recordTime < minTime) return toast.error("记录时间不能早于入库日期");
    if (!newRecord.text.trim() && newRecord.photos.length === 0 && newRecord.videos.length === 0) {
      toast.error("请填写记录内容或上传照片/视频");
      return;
    }
    if (!currentItem) return toast.error("鱼只已移除，请刷新后重试");
    if (!confirmWrite("新增", `将新增一条观察/治疗记录。${recordDestination(currentItem)}`)) return;
    const pendingRecord = bioRecordFromDraft(newRecord, {
      id: newRecordIdRef.current,
      stockItemId: bioItemId,
      date: recordTime,
    });
    setRecordActionSaving(true);
    const result = await saveBioRecordChange({
      action: "create",
      stockItemId: bioItemId,
      expectedSubTankId: currentItem.subTankId,
      expectedOffTankTreatmentRevision: currentItem.offTankTreatmentRevision ?? "",
      record: expectedBioRecord(pendingRecord),
    });
    setRecordActionSaving(false);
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

  const requestBioRecordTimeChange = () => {
    if (!editingRecordId || !bioItemId) return;
    if (!permission.requirePermission("update")) return;
    const recordTime = normalizeBioRecordTime(editingRecordTime);
    if (!recordTime) return toast.error("请选择记录时间");
    if (recordTime > nowForRecord) return toast.error("记录时间不能晚于当前时间");
    const currentItem = stockItem(bioItemId);
    const minTime = minDatetimeForDate(currentItem?.inDate);
    if (currentItem && minTime && recordTime < minTime) return toast.error("记录时间不能早于入库日期");
    if (recordTime === normalizeBioRecordTime(editingRecord?.date ?? "")) {
      return toast.info("记录时间没有变化");
    }
    setConfirmTimeChangeOpen(true);
  };

  const confirmBioRecordTimeChange = async () => {
    if (!editingRecordId || !bioItemId) return;
    const recordTime = normalizeBioRecordTime(editingRecordTime);
    if (!recordTime) return;
    setRecordActionSaving(true);
    if (!editingRecord) {
      setRecordActionSaving(false);
      return toast.error("记录不存在，请刷新后重试");
    }
    const result = await saveBioRecordChange({
      action: "updateTime",
      stockItemId: bioItemId,
      recordId: editingRecordId,
      record: { date: recordTime },
      expectedRecord: expectedBioRecord(editingRecord),
    });
    setRecordActionSaving(false);
    if (!result.ok) return toast.error(result.error || "保存失败，请重试");
    setConfirmTimeChangeOpen(false);
    setEditingRecordId(null);
    setEditingRecordTime("");
    toast.success("记录时间已更新");
  };

  const requestDeleteBioRecord = (recordId: string) => {
    if (!permission.requirePermission("delete")) return;
    setDeletingRecordId(recordId);
  };

  const confirmDeleteBioRecord = async () => {
    if (!deletingRecordId) return;
    if (!bioItemId || !deletingRecord) return toast.error("记录不存在，请刷新后重试");
    setRecordActionSaving(true);
    const result = await saveBioRecordChange({
      action: "delete",
      stockItemId: bioItemId,
      recordId: deletingRecordId,
      expectedRecord: expectedBioRecord(deletingRecord),
    });
    setRecordActionSaving(false);
    if (!result.ok) return toast.error(result.error || "删除失败，请重试");
    if (editingRecordId === deletingRecordId) {
      setEditingRecordId(null);
      setEditingRecordTime("");
    }
    setDeletingRecordId(null);
    toast.success("记录已删除");
  };

  // Log dialog
  const saveLog = async () => {
    if (!editingLog) return;
    if (!permission.requirePermission(editingLog.id ? "update" : "create")) return;
    if (!editingLog.date) return toast.error("请选择记录时间");
    const logTime = normalizeBioRecordTime(editingLog.date);
    if (logTime > nowForRecord) return toast.error("养护日志时间不能晚于当前时间");
    const tankGroupId = logGroupId(editingLog);
    if (!tankGroupId) return toast.error("请选择缸组");
    if (!editingLog.action.trim()) return toast.error("请填写操作内容");
    if (!editingLog.operator) return toast.error("请选择操作员");
    const logToSave: DailyLog = {
      ...editingLog,
      date: logTime,
      id: editingLog.id || uid(),
      tankGroupId,
      subTankId: undefined,
    };
    if (!confirmWrite(editingLog.id ? "修改" : "新增", editingLog.id ? "将保存养护日志的修改。" : "将新增一条养护日志。")) return;
    setLogSaving(true);
    const ok = await saveDailyLog({ log: logToSave });
    setLogSaving(false);
    if (!ok) return toast.error("保存失败，请重试");
    setLogOpen(false);
    toast.success("已记录");
  };

  const editLog = (log: DailyLog) => {
    if (!permission.requirePermission("update")) return;
    setEditingLog({
      ...log,
      date: normalizeBioRecordTime(log.date),
      tankGroupId: logGroupId(log),
      subTankId: undefined,
    });
    setLogOpen(true);
  };

  const deleteLog = async (log: DailyLog) => {
    if (!permission.requirePermission("delete")) return;
    if (!confirmWrite("删除", `将删除 ${formatBioRecordTime(log.date)} 的养护日志，并同步删除鱼历史记录中由这条日志生成的记录。`)) return;
    setLogSaving(true);
    const ok = await saveDailyLog({ deleteId: log.id });
    setLogSaving(false);
    if (!ok) return toast.error("删除失败，请刷新后重试");
    if (editingLog?.id === log.id) {
      setLogOpen(false);
      setEditingLog(null);
    }
    toast.success("养护日志已删除");
  };

  const openNewLogForGroup = (groupId: string) => {
    if (!permission.requirePermission("create")) return;
    setEditingLog({ id: "", date: nowDatetimeLocal(), tankGroupId: groupId, action: "", operator: currentOperator, notes: "" });
    setLogOpen(true);
  };

  const statusMeta: Record<StockStatus, { label: string }> = {
    healthy: { label: "正常" },
    feeding: { label: "开口" },
    sick:    { label: "疾病" },
  };

  const statusFilterMeta: Record<StockStatus, { label: string; active: string; inactive: string }> = {
    healthy: { label: "正常", active: "bg-slate-100 border-slate-600 text-slate-900", inactive: "border-border text-muted-foreground hover:border-slate-300 hover:text-slate-700" },
    feeding: { label: "开口", active: "bg-sky-100 border-sky-400 text-sky-800",     inactive: "border-border text-muted-foreground hover:border-sky-300 hover:text-sky-700" },
    sick:    { label: "疾病", active: "bg-red-100 border-red-500 text-red-800",       inactive: "border-border text-muted-foreground hover:border-red-300 hover:text-red-700" },
  };

  const STATUS_ORDER: StockStatus[] = ["sick", "feeding", "healthy"];

  return (
    <div ref={dailyViewRef} className="fr-daily fr-stack">
      <Tabs value={activeTab} onValueChange={setActiveTab} className="gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2>日常管理</h2>
          <TabsList>
            <TabsTrigger value="visual">缸位视图</TabsTrigger>
            <TabsTrigger value="buckets">治疗桶</TabsTrigger>
            <TabsTrigger value="records">养护与水质</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent ref={tankPanelRef} value="visual" className="flex flex-col gap-3">
          {/* Offset the scroll region's padding in Layout. Leave room for tanks with the keyboard open. */}
          <div
            role="region"
            aria-label="缸位操作与筛选"
            className="fr-daily-tools sticky z-[25] flex max-h-[calc(var(--fishroom-viewport-height,100dvh)*0.55)] shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto rounded-xl border bg-card"
          >
            {canBatchSelect && (
              <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:gap-2">
                <StockTransferPoolButton className="max-sm:flex-1 max-sm:gap-1 max-sm:has-[>svg]:px-1.5" />
                <Button
                  type="button"
                  className="max-sm:flex-1 max-sm:gap-1 max-sm:has-[>svg]:px-1.5"
                  aria-pressed={selectMode}
                  variant={selectMode ? "default" : "outline"}
                  onClick={enterSelectMode}
                >
                  <ListChecks aria-hidden="true" />
                  {selectMode ? "退出批量操作" : "批量操作"}
                </Button>
              </div>
            )}
            <div className="grid w-full min-w-0 grid-cols-[repeat(2,minmax(0,1fr))] items-center gap-1.5 sm:flex sm:flex-[1_1_34rem] sm:flex-wrap sm:gap-2 max-sm:[&>button]:gap-1 max-sm:[&>button]:px-1.5">
              <div className="relative col-span-2 min-w-0 sm:min-w-52 sm:flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="鱼名、缸位、桶号、编号、库存 ID"
                  aria-label="搜索鱼名、缸位、治疗桶号、编号、库存 ID 或备注"
                  className="w-full pl-9"
                />
              </div>
              <FishArchiveSearch initialQuery={q} orders={allOrders} shipments={allShipments} onOpenOrder={onOpenOrder} />
              <Select value={filterPriceMode} onValueChange={(value: "product" | "manual" | "all") => setFilterPriceMode(value)}>
                <SelectTrigger className="w-full sm:w-40" aria-label="筛选价格来源"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">价格来源：全部</SelectItem>
                  <SelectItem value="product">跟随商品价</SelectItem>
                  <SelectItem value="manual">单独定价</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div role="group" aria-label="按鱼只状态筛选" className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:w-full max-sm:[&>button[aria-pressed]]:flex-1 max-sm:[&>button[aria-pressed]]:gap-1 max-sm:[&>button[aria-pressed]]:px-1">
              {STATUS_ORDER.map((st) => {
                const meta = statusFilterMeta[st];
                const active = filterStatuses.has(st);
                return (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleStatusFilter(st)}
                    className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border px-2.5 text-sm font-medium transition-colors select-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[2.65rem]
                      ${active ? meta.active : meta.inactive}`}
                  >
                    <span className={`size-3 rounded border-2 shrink-0 ${statusFrameClass(st)}`} />
                    {meta.label}
                  </button>
                );
              })}
              {/* 已售独立过滤按钮 */}
              <button
                type="button"
                aria-pressed={filterSoldOnly}
                onClick={() => setFilterSoldOnly((v) => !v)}
                className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border px-2.5 text-sm font-medium transition-colors select-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[2.65rem]
                  ${filterSoldOnly
                    ? "bg-amber-100 border-amber-400 text-amber-800"
                    : "border-border text-muted-foreground hover:border-amber-300 hover:text-amber-700"}`}
              >
                <span className={`size-3.5 rounded-full flex items-center justify-center text-[9px] font-bold leading-none shrink-0
                  ${filterSoldOnly ? "bg-amber-400 text-amber-900" : "bg-amber-200 text-amber-700"}`}>
                  ✕
                </span>
                已售
              </button>
              {(filterStatuses.size > 0 || filterSoldOnly) && (
                <button
                  type="button"
                  aria-label="清除状态"
                  title="清除状态"
                  onClick={() => { setFilterStatuses(new Set()); setFilterSoldOnly(false); }}
                  className="flex min-h-10 min-w-10 items-center justify-center gap-1 rounded text-sm text-primary hover:underline sm:px-1.5"
                >
                  <X className="size-4" /><span className="hidden sm:inline">清除状态</span>
                </button>
              )}
            </div>
            {selectMode && (
              <div className="flex w-full flex-wrap items-center gap-1.5 border-t pt-1.5 max-sm:[&>button]:px-1.5 sm:gap-2 sm:pt-3">
                <span className="text-sm font-medium text-primary tabular-nums">已选 {selectedItems.length} 条</span>
                {permission.canCreate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedItems.length === 0}
                    onClick={() => openBatchRecordDialog(Array.from(selectedIds))}
                  >
                    批量维护
                  </Button>
                )}
                {permission.canUpdate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedItems.length === 0}
                    onClick={() => openBatchStatusDialog(Array.from(selectedIds))}
                  >
                    <Check className="hidden size-4 sm:block" />
                    批量改状态
                  </Button>
                )}
                {permission.canUpdate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedItems.length === 0}
                    onClick={() => openMoveDialog(Array.from(selectedIds))}
                  >
                    签发移缸
                  </Button>
                )}
                {canRegisterLoss && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700"
                    disabled={selectedItems.length === 0}
                    onClick={() => openLossDialog(Array.from(selectedIds))}
                  >
                    批量报损
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {visibleGroups.length === 0 && anyFilter && (
              <div className="py-12 text-center text-sm text-muted-foreground">没有符合条件的鱼只或缸位，请调整搜索词或筛选条件。</div>
            )}
            {visibleGroups.map((g) => {
              const groupLogs = logsByGroup.get(g.id) ?? [];
              const latestLog = groupLogs[0];
              const latestWaterValues = waterSummariesByGroup.get(g.id) ?? [];
              const isGroupExpanded = expandedGroupIds.has(g.id);
              const subTanks = visibleSubTanks(g);
              const visibleStockItems = subTanks.flatMap(t => stockBySub(t.id));
              const visibleStockCount = visibleStockItems.length;
              return (
              <Card key={g.id} className="fr-tank-group gap-3 p-3 sm:p-4">
                <div className="grid gap-2.5">
                  <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-start md:justify-between">
                    <button
                      type="button"
                      aria-expanded={isGroupExpanded}
                      aria-controls={`daily-group-${g.id}`}
                      className="flex min-h-10 min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring md:max-w-[28%] md:shrink-0"
                      onClick={() => toggleGroupExpand(g.id)}
                    >
                      <ChevronDown
                        className={`size-4 shrink-0 text-primary transition-transform ${isGroupExpanded ? "rotate-180" : "-rotate-90"}`}
                      />
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <h3 className="truncate text-base">{g.name}</h3>
                          <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                            {visibleStockCount} 条
                          </span>
                        </div>
                        <div className="truncate text-xs text-muted-foreground">{g.location}</div>
                      </div>
                    </button>
                    <TankFishSummary items={visibleStockItems} products={state.products} filtered={anyFilter} groupName={g.name} />
                  </div>
                  <div className="fr-care-grid fr-grid border-t">
                    <button
                      type="button"
                      aria-label={`${g.name}最新养护，查看养护记录${permission.canCreate ? "或录入" : ""}`}
                      aria-haspopup="dialog"
                      className="group flex min-h-11 min-w-0 items-start gap-2 rounded-lg bg-muted/50 p-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(event) => openGroupRecords(g.id, "maintenance", event.currentTarget)}
                    >
                      <Clock className="mt-0.5 size-4 shrink-0 text-primary" />
                      <span className="grid min-w-0 flex-1 gap-1.5 text-xs">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-semibold text-foreground">最新养护</span>
                          {latestLog && <MaintenanceSummaryTime value={latestLog.date} now={summaryNow} />}
                          <span className="ml-auto inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-primary group-hover:underline">
                            {permission.canCreate ? "查看 / 录入" : "查看记录"}
                            <ChevronRight className="size-4" aria-hidden="true" />
                          </span>
                        </span>
                        {latestLog ? (
                          <span className="break-words text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">{latestLog.action?.trim() || latestLog.notes?.trim() || "未填写操作"}</span>
                        ) : (
                          <span className="text-muted-foreground">暂无记录</span>
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${g.name}最新水质，查看水质记录${permission.canCreate ? "或录入" : ""}`}
                      aria-haspopup="dialog"
                      className="group flex min-h-11 min-w-0 items-start gap-2 rounded-lg bg-muted/50 p-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(event) => openGroupRecords(g.id, "water", event.currentTarget)}
                    >
                      <FlaskConical className="mt-0.5 size-4 shrink-0 text-cyan-700" />
                      <span className="grid min-w-0 flex-1 gap-1.5 text-xs">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-semibold text-foreground">最新水质</span>
                          {latestWaterValues.length > 0 && <span className="text-slate-500">各参数最近一次</span>}
                          <span className="ml-auto inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-primary group-hover:underline">
                            {permission.canCreate ? "查看 / 录入" : "查看记录"}
                            <ChevronRight className="size-4" aria-hidden="true" />
                          </span>
                        </span>
                        {latestWaterValues.length > 0 ? (
                          <span className="fr-readings">
                            {latestWaterValues.map(({ measurement, measuredAt }) => (
                              <span key={measurement.parameterId} className="grid min-w-0 content-start gap-0.5 break-words [overflow-wrap:anywhere]">
                                <span>
                                  {measurement.parameterName || measurement.parameterId}{" "}
                                  <span className="text-sm font-semibold text-foreground tabular-nums">{formatWaterQualityValue(measurement.value, measurement.precision)}</span>
                                  {measurement.unit ? ` ${measurement.unit}` : ""}
                                </span>
                                <MaintenanceSummaryTime value={measuredAt} now={summaryNow} />
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">暂无记录</span>
                        )}
                      </span>
                    </button>
                  </div>
                </div>
                {/* 与库存共用子缸网格 */}
                {isGroupExpanded && (
                <div id={`daily-group-${g.id}`} className="fr-tanks">
                  {subTanks.map((t) => {
                    const items = stockBySub(t.id);
                    const allItems = state.stock.filter((s) =>
                      s.subTankId === t.id && isPhysicallyInTank(s, shippedOutStockIds)
                    );
                    const matchedByTank = term.length > 0 && tankMatchesTerm(g, t);
                    const grouped = groupByProduct(items);
                    const total = items.length;
                    const visibleIds = items.map((item) => item.id);
                    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
                    return (
                      <div key={t.id} className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-slate-300 bg-white">
                        {/* 子缸标题行 */}
                        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-2.5 py-1.5">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium">{t.name}</span>
                            {allItems.length > 0 && (
                              <span className="shrink-0 rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-accent-foreground tabular-nums">
                                {anyFilter && total !== allItems.length
                                  ? `${total}/${allItems.length}`
                                  : `${allItems.length}`} 条
                              </span>
                            )}
                          </div>
                          <div className="ml-2 flex items-center gap-2">
                          {permission.canUpdate && <Button type="button" size="sm" variant="ghost" className="min-h-10 px-2 text-sm text-primary" onClick={() => setReceiveTarget({ subTankId: t.id, tankName: `${siteName(state, g.siteId)} / ${g.name} / ${t.name}` })}>签收入缸</Button>}
                          {selectMode && canBatchSelect && total > 0 && (
                            <button
                              type="button"
                              className="min-h-8 rounded px-1 text-sm font-medium text-primary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={() => toggleVisibleSelection(items, "该子缸没有可选择的鱼")}
                            >
                              {allSelected ? "取消" : "全选"}
                            </button>
                          )}
                          </div>
                        </div>

                        {/* 商品分组列表 */}
                        <div className="flex flex-col divide-y divide-slate-200">
                          {items.length === 0 && (
                            <div className="px-2.5 py-2.5 text-xs text-muted-foreground text-center">
                              {anyFilter && !matchedByTank ? "无匹配" : "空缸"}
                            </div>
                          )}
                          {grouped.map(([productId, stockItems]) => {
                            const p = product(productId);
                            const key = `${t.id}-${productId}`;
                            const isExpanded = expandedKeys.has(key);
                            const groupSelected =
                              stockItems.length > 0 && stockItems.every((item) => selectedIds.has(item.id));

                            const counts = stockItems.reduce((acc, s) => {
                              acc[s.status] = (acc[s.status] ?? 0) + 1;
                              return acc;
                            }, {} as Record<string, number>);

                            return (
                              <div key={productId}>
                                <div
                                  role="button"
                                  tabIndex={0}
                                  aria-expanded={isExpanded}
                                  className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                  onClick={() => toggleExpand(key)}
                                  onKeyDown={(e) => {
                                    if (e.target !== e.currentTarget) return;
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      toggleExpand(key);
                                    }
                                  }}
                                >
                                  <div className="size-8 rounded overflow-hidden border bg-muted shrink-0">
                                    {p?.imageUrl ? (
                                      <ImageWithFallback src={p.imageUrl} alt={p?.name ?? ""} className="size-full object-cover" />
                                    ) : (
                                      <div className="size-full flex items-center justify-center">
                                        <Fish className="size-4 text-muted-foreground" />
                                      </div>
                                    )}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="max-w-[7.5rem] truncate text-sm font-medium" title={p?.name ?? productId}>{p?.name ?? productId}</span>
                                      <span className="shrink-0 text-sm font-semibold text-primary tabular-nums">
                                        ×{stockItems.length}
                                      </span>
                                    </div>
                                    {(p?.size || p?.origin) && (
                                      <div className="flex items-center gap-1 mt-0.5">
                                        {p?.size && <span className="rounded bg-muted px-1 text-xs leading-tight text-muted-foreground">{p.size}</span>}
                                        {p?.origin && <span className="truncate text-xs text-muted-foreground" title={p.origin}>{p.origin}</span>}
                                      </div>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {(["healthy","feeding","sick"] as StockStatus[])
                                      .filter((st) => counts[st])
                                      .map((st) => (
                                        <span key={st} className="flex items-center gap-0.5">
                                          <span className={`size-3 rounded shrink-0 border-2 ${statusFrameClass(st)}`} />
                                          <span className="text-xs text-muted-foreground">{counts[st]}</span>
                                        </span>
                                      ))}
                                  </div>
                                  {selectMode && canBatchSelect && (
                                    <button
                                      type="button"
                                      className="shrink-0 rounded border border-sky-200 px-1.5 py-0.5 text-xs font-medium text-sky-600 hover:bg-sky-50 disabled:border-border disabled:text-muted-foreground"
                                      disabled={stockItems.length === 0}
                                      aria-pressed={groupSelected}
                                      title={`${groupSelected ? "取消选择" : "选择"}当前子缸内「${p?.name ?? productId}」本组当前显示的 ${stockItems.length} 条`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleVisibleSelection(stockItems, "该商品分组没有可选择的鱼");
                                      }}
                                    >
                                      {groupSelected ? "取消本组" : "选本组"}
                                    </button>
                                  )}
                                  <ChevronDown
                                    className={`size-3.5 text-muted-foreground shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                                  />
                                </div>

                                {isExpanded && (
                                  <div
                                    className="grid gap-1.5 px-3 pb-2 pt-1 bg-slate-50 border-t"
                                    style={{ gridTemplateColumns: "repeat(auto-fill, 2.25rem)", maxWidth: "27.375rem" }}
                                  >
                                    {stockItems.map((s) => {
                                      const iconUrl = getItemIcon(s.id, s.productId);
                                      const selected = selectedIds.has(s.id);
                                      return (
                                        <button
                                          key={s.id}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (selectMode) toggleSelectItem(s.id);
                                            else openBio(s);
                                          }}
                                          className={`relative size-9 rounded overflow-hidden bg-muted hover:opacity-80 transition-opacity cursor-pointer ${
                                            selected ? "ring-2 ring-emerald-500 ring-offset-2" : statusRingClass(s.status, s.sold)
                                          }`}
                                          title={`${p?.name ?? ""}${s.code ? ` · 编号：${s.code}` : ""} · 售价：¥${Number(s.basePrice ?? 0).toFixed(2)} · ${stockPriceModeLabel(stockPriceMode(s, p))} · ${mobileFishStatusSummary(s.status, mobileFishFeeding(s), mobileFishFeedingType(s), mobileFishDiseaseNote(s))}${s.offTankTreatment ? ` · 缸外治疗：桶 ${s.offTankTreatment.bucketNo}` : ""}${s.notes ? " · " + s.notes : ""}`}
                                        >
                                          {iconUrl ? (
                                            <ImageWithFallback src={iconUrl} alt={p?.name ?? ""} className="size-full object-cover" />
                                          ) : (
                                            <div className="size-full flex items-center justify-center">
                                              <Fish className="size-3 text-muted-foreground" />
                                            </div>
                                          )}
                                          {s.code && (
                                            <span className="absolute inset-x-0 bottom-0 z-20 truncate bg-black/65 px-0.5 text-center text-[9px] font-semibold leading-3 text-white">
                                              {s.code}
                                            </span>
                                          )}
                                          {isSpecialPrice(s) && (
                                            <span className="absolute left-0 top-0 z-20 max-w-full truncate rounded-br bg-amber-400 px-0.5 text-[8px] font-bold leading-3 text-amber-950 shadow-sm">
                                              {priceBadgeText(s)}
                                            </span>
                                          )}
                                          {s.offTankTreatment && <span className="absolute right-0 top-0 z-20 max-w-full truncate rounded-bl bg-violet-100 px-0.5 text-[8px] font-bold leading-3 text-violet-900">桶{s.offTankTreatment.bucketNo}</span>}
                                          <StatusBadge sold={s.sold} />
                                          {selected && (
                                            <div className="absolute inset-0 z-10 bg-emerald-500/35 flex items-center justify-center">
                                              <Check className="size-4 text-white drop-shadow" />
                                            </div>
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="buckets">
          <TreatmentBucketBoard onOpenFish={openBio} />
        </TabsContent>

        <TabsContent value="records" className="flex flex-col gap-4">
          <WaterQualityRecordsPanel
            maintenanceLogs={state.logs ?? []}
            groupFilter={recordGroupFilter}
            onGroupFilterChange={setRecordGroupFilter}
            getMaintenanceGroupId={logGroupId}
            onCreateMaintenance={openNewLogForGroup}
            onEditMaintenance={editLog}
            onDeleteMaintenance={deleteLog}
            maintenanceSaving={logSaving}
          />
        </TabsContent>
      </Tabs>

      {/* Keep tank-context records over the tank view so closing returns to the same position. */}
      <Dialog open={Boolean(viewRecordGroupId) && !logOpen} onOpenChange={(open) => !open && closeGroupRecords()}>
        <DialogContent
          aria-describedby={undefined}
          className="flex max-h-[90dvh] w-[min(96vw,56rem)] max-w-[96vw] flex-col overflow-hidden sm:max-w-4xl"
          data-daily-group-records-dialog
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 text-left">
              {viewRecordType === "water" ? <FlaskConical className="size-5 shrink-0 text-cyan-700" /> : <ClipboardList className="size-5 shrink-0 text-sky-700" />}
              <span>{viewRecordGroup?.name ?? "缸组"} · {viewRecordType === "water" ? "水质记录" : "养护记录"}</span>
            </DialogTitle>
            {viewRecordGroup?.location && (
              <div className="text-left text-sm text-muted-foreground">{viewRecordGroup.location}</div>
            )}
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {viewRecordGroupId && (
              <WaterQualityRecordsPanel
                maintenanceLogs={state.logs ?? []}
                groupFilter={viewRecordGroupId}
                getMaintenanceGroupId={logGroupId}
                onCreateMaintenance={openNewLogForGroup}
                onEditMaintenance={editLog}
                onDeleteMaintenance={deleteLog}
                maintenanceSaving={logSaving}
                viewMode="tank"
                tankRecordType={viewRecordType}
              />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeGroupRecords}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── 生物详情 Dialog ── */}
      <Dialog
        open={bioOpen}
        onOpenChange={(open) => {
          if (!open && (recordMediaUploading || recordActionSaving)) return toast.info("请等待当前保存完成");
          setBioOpen(open);
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="w-[min(96vw,56rem)] max-w-[96vw] sm:max-w-4xl max-h-[92dvh] flex flex-col overflow-hidden"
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
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 text-left">
              {bioProduct?.imageUrl && (
                <MediaPreviewTrigger src={bioProduct.imageUrl} mediaType="image" title={`${bioProduct.name}商品照片`} className="size-11 overflow-hidden rounded border">
                  <ImageWithFallback src={bioProduct.imageUrl} alt="" className="size-full object-cover" />
                </MediaPreviewTrigger>
              )}
              <span>生物详情</span>
              {bioProduct && (
                <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground">
                  — {bioProduct.name}
                  {bioProduct.size && <span className="text-[11px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded">{bioProduct.size}</span>}
                  {bioProduct.origin && <span className="text-[11px] text-muted-foreground">{bioProduct.origin}</span>}
                </span>
              )}
            </DialogTitle>
          </DialogHeader>

          <div className="overflow-y-auto flex-1 min-h-0 flex flex-col gap-5 pr-1">
            {/* 状态 & 备注 */}
            <div className="grid items-start gap-3 p-4 bg-muted/30 rounded-lg border md:grid-cols-4">
              <div className="grid gap-2">
                <Label className="flex items-center gap-2">
                  健康与开口
                  {bioItem?.sold && (
                    <span className="flex items-center gap-1 text-xs text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">
                      <ShoppingBag className="size-3" /> 已售
                    </span>
                  )}
                </Label>
                <Button type="button" variant="outline" className="h-auto min-h-[44px] w-full justify-between gap-2 whitespace-normal px-3 py-2 text-left"
                  aria-label="修改鱼只健康与开口状态" disabled={!bioItem || !permission.canUpdate || recordActionSaving || recordMediaUploading}
                  onClick={() => bioItem && openFishCondition(bioItem)}>
                  <span className="min-w-0 break-words">{bioItem ? mobileFishStatusSummary(bioItem.status, mobileFishFeeding(bioItem), mobileFishFeedingType(bioItem), mobileFishDiseaseNote(bioItem)) : "未记录"}</span>
                  <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
                </Button>
              </div>
              <StockPriceField label="销售默认价（¥）" mode={bioPriceMode} value={bioBasePrice} productPrice={bioProduct?.defaultPrice}
                disabled={bioPriceLocked || !permission.canUpdate || recordActionSaving}
                disabledReason={bioPriceLocked ? "已售、损耗或关联订单的库存保留原价，历史订单价不受影响。" : "当前不能修改价格。"}
                onModeChange={mode => {
                  setBioPriceMode(mode);
                  if ((mode === "product" || bioPriceMode === "product") && Number.isFinite(bioProduct?.defaultPrice) && Number(bioProduct?.defaultPrice) > 0) setBioBasePrice(String(bioProduct?.defaultPrice));
                  setBioPriceChanged(true);
                }}
                onPriceChange={value => { setBioBasePrice(value); setBioPriceMode("manual"); setBioPriceChanged(true); }} />
              <div className="grid gap-2">
                <Label>编号</Label>
                <Input
                  value={bioCode}
                  onChange={(e) => setBioCode(e.target.value)}
                  placeholder="可填写编号..."
                />
              </div>
              <div className="grid gap-2">
                <Label>备注</Label>
                <Input
                  value={bioNotes}
                  onChange={(e) => setBioNotes(e.target.value)}
                  placeholder="可填写备注..."
                />
              </div>
            </div>

            {bioOpen && bioItem && <OffTankTreatmentControl item={bioItem} disabled={recordActionSaving || recordMediaUploading || conditionSaving} onSaved={() => setBioHistoryRevision(value => value + 1)} />}

            {bioOpen && bioItemId && <StockStatusHistoryPanel key={`${bioItemId}:${bioHistoryRevision}`} stockItemId={bioItemId} />}

            {/* 时间轴 */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Clock className="size-4 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">生物时间轴</span>
              </div>
              <StockOrderReleaseLoadState {...orderReleaseHistory} />
              <div className="relative pl-6 flex flex-col gap-0">
                <div className="absolute left-2 top-2 bottom-2 w-px bg-border" />
                {timeline.map((ev, idx) => (
                  <div key={idx} className="relative mb-4">
                    {/* Dot */}
                    <div className={`absolute -left-[18px] size-3 rounded-full border-2 border-white ring-2 ${
                      ev.type === "stock_in" ? "bg-sky-500 ring-sky-300" :
                      ev.type === "sold" ? "bg-yellow-500 ring-yellow-300" :
                      ev.type === "shipment" ? "bg-violet-500 ring-violet-300" :
                      ev.type === "record" && ev.sourceType === "dailyLog" ? "bg-blue-500 ring-blue-300" :
                      "bg-emerald-500 ring-emerald-300"
                    }`} style={{ top: "4px" }} />

                    <div className={`rounded-lg border p-3 text-sm ${
                      ev.type === "sold" ? "border-yellow-200 bg-yellow-50" :
                      ev.type === "stock_in" ? "border-sky-200 bg-sky-50" :
                      ev.type === "shipment" ? "border-violet-200 bg-violet-50" :
                      ev.type === "record" && ev.sourceType === "dailyLog" ? "border-blue-200 bg-blue-50" :
                      "border-border bg-card"
                    }`}>
                      {ev.type === "order_release" ? <StockOrderReleaseDetails record={ev.record} /> : <div className="mb-1 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex flex-wrap items-center gap-2">
                          {ev.type === "stock_in" && <PackageCheck className="size-3.5 text-sky-600" />}
                          {ev.type === "record" && ev.sourceType === "dailyLog" && <ClipboardList className="size-3.5 text-blue-600" />}
                          {ev.type === "record" && (stockTransferRecordLabel(ev.sourceType) || (ev.sourceType === "shipmentCancellation" || ev.sourceType === "offTankTreatment")) && <ArrowRightLeft className="size-3.5 text-emerald-600" />}
                          {ev.type === "record" && ev.sourceType !== "dailyLog" && ev.sourceType !== "shipmentCancellation" && ev.sourceType !== "offTankTreatment" && !stockTransferRecordLabel(ev.sourceType) && <Camera className="size-3.5 text-emerald-600" />}
                          {ev.type === "sold" && <ShoppingBag className="size-3.5 text-yellow-600" />}
                          {ev.type === "shipment" && <Truck className="size-3.5 text-violet-600" />}
                          <span className={`text-xs ${
                            ev.type === "sold" ? "text-yellow-700" :
                            ev.type === "stock_in" ? "text-sky-700" :
                            ev.type === "shipment" ? "text-violet-700" :
                            ev.type === "record" && ev.sourceType === "dailyLog" ? "text-blue-700" :
                            "text-emerald-700"
                          }`}>
                            {ev.type === "stock_in"
                              ? "入库"
                              : ev.type === "sold"
                                ? "销售"
                                : ev.type === "shipment"
                                  ? "物流"
                                  : ev.sourceType === "dailyLog"
                                    ? "缸组养护"
                                    : ev.sourceType === "offTankTreatment" ? "缸外治疗" : ev.sourceType === "stockLoss" ? "损耗记录" : ev.sourceType === "shipmentCancellation" ? "取消出库回缸核对" : stockTransferRecordLabel(ev.sourceType) || "观察/治疗记录"}
                          </span>
                          {ev.type === "record" && ev.sourceType !== "offTankTreatment" && ev.bucketNo && (
                            <span className="rounded bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-800 [overflow-wrap:anywhere]">治疗桶 {ev.bucketNo}</span>
                          )}
                        </div>
                        <span className="text-xs tabular-nums text-muted-foreground">{formatBioRecordTime(ev.date)}</span>
                      </div>}

                      {ev.type === "stock_in" && (
                        <p className="text-muted-foreground text-xs">批次：{ev.batchNo}</p>
                      )}
                      {ev.type === "sold" && (
                        onOpenOrder ? (
                          <button
                            type="button"
                            onClick={() => onOpenOrder(ev.orderId)}
                            className="-mx-2 inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-yellow-800 transition-colors hover:bg-yellow-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-500 focus-visible:ring-offset-2"
                            aria-label={`打开订单 ${ev.orderNo}`}
                          >
                            <span>订单：{ev.orderNo}</span>
                            <ExternalLink className="size-3.5 shrink-0" />
                          </button>
                        ) : (
                          <p className="text-xs text-yellow-700">订单：{ev.orderNo}</p>
                        )
                      )}
                      {ev.type === "shipment" && (
                        <div className="flex flex-col items-start gap-0.5 text-xs text-violet-700 sm:flex-row sm:items-center sm:gap-1">
                          {onOpenOrder ? (
                            <button
                              type="button"
                              onClick={() => onOpenOrder(ev.orderId)}
                              className="-mx-2 inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-2 text-left font-medium text-violet-800 transition-colors hover:bg-violet-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2"
                              aria-label={`打开订单 ${ev.orderNo}`}
                            >
                              <span>订单：{ev.orderNo}</span>
                              <ExternalLink className="size-3.5 shrink-0" />
                            </button>
                          ) : (
                            <span>订单：{ev.orderNo}</span>
                          )}
                          <span>
                            {ev.shipMethod === "pickup" ? "上门自取；" : ""}
                            {ev.carrier ? `${ev.carrier}；` : ""}
                            {ev.trackingNo ? `单号：${ev.trackingNo}；` : ""}
                            {`状态：${ev.status === "delivered" ? "已签收" : ev.status === "outbound" ? "已出库待发货" : ev.status === "shipped" ? "运输中" : ev.status === "damaged" ? "报损" : "待发货"}`}
                          </span>
                        </div>
                      )}
                      {ev.type === "record" && (
                        <>
                          {ev.text && <p className="text-foreground">{ev.text}</p>}
                          {ev.sourceType !== "offTankTreatment" && <div className="mt-2"><MaintenancePublicVisibilityControl kind="bio" recordId={ev.id} hidden={ev.publicHidden} groupRecord={ev.sourceType === "dailyLog"} /></div>}
                          {(stockTransferRecordLabel(ev.sourceType) || (ev.sourceType === "shipmentCancellation" || ev.sourceType === "offTankTreatment")) && <p className="mt-1 text-xs text-muted-foreground">系统留存记录，不可修改或删除{ev.operator ? `；操作员：${ev.operator}` : ""}</p>}
                          {ev.sourceType === "dailyLog" && (
                            <p className="mt-1 text-xs text-blue-700">
                              来自养护日志
                              {ev.tankGroupName ? `；缸组：${ev.tankGroupName}` : ""}
                              {ev.subTankName ? ` / ${ev.subTankName}` : ""}
                              {ev.operator ? `；操作员：${ev.operator}` : ""}
                            </p>
                          )}
                          {ev.photos.length > 0 && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {ev.photos.map((src, pi) => (
                                <MediaPreviewTrigger key={pi} src={src} mediaType="image" title={`养护照片 ${pi + 1}`} filename={`photo-${pi + 1}.jpg`}
                                  ariaLabel={`预览养护照片 ${pi + 1}`} className="size-16 overflow-hidden rounded border">
                                  <ImageWithFallback src={src} alt={`照片${pi + 1}`} className="size-full object-cover" />
                                </MediaPreviewTrigger>
                              ))}
                            </div>
                          )}
                          {(ev.videos ?? []).length > 0 && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {(ev.videos ?? []).map((src, vi) => (
                                <div key={vi} className="w-36 overflow-hidden rounded border bg-card">
                                  <MediaVideo src={src} className="w-full" controls />
                                  <MediaPreviewTrigger src={src} mediaType="video" title={`养护视频 ${vi + 1}`} filename={`video-${vi + 1}.mp4`}
                                    stockItemId={bioItem?.id ?? ""} recordId={ev.id}
                                    className="flex min-h-11 w-full items-center justify-center border-t px-2 text-xs font-medium hover:bg-muted">
                                    放大预览视频
                                  </MediaPreviewTrigger>
                                  <button
                                    type="button"
                                    disabled={Boolean(downloadingMediaKey)}
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      const mediaKey = `${ev.id}:video:${vi}`;
                                      if (downloadingMediaKey) return;
                                      setDownloadingMediaKey(mediaKey);
                                      try {
                                        const result = await downloadMedia(src, `video-${vi + 1}.mp4`, {
                                          mediaType: "video",
                                          stockItemId: bioItem?.id ?? "",
                                          recordId: ev.id,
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
                                    aria-label={`保存第 ${vi + 1} 个视频`}
                                  >
                                    {downloadingMediaKey === `${ev.id}:video:${vi}`
                                      ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                                      : <Download className="size-4" aria-hidden="true" />}
                                    {downloadingMediaKey === `${ev.id}:video:${vi}` ? "准备中…" : "保存视频"}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                          {ev.sourceType !== "dailyLog" && ev.sourceType !== "stockLoss" && ev.sourceType !== "shipmentCancellation" && ev.sourceType !== "offTankTreatment" && !stockTransferRecordLabel(ev.sourceType) && (permission.canUpdate || permission.canDelete) && (
                            editingRecordId === ev.id ? (
                              <div className="mt-3 grid gap-3 border-t pt-3">
                                <div className="grid gap-1.5">
                                  <Label className="text-xs">修改记录时间</Label>
                                  <PreciseDateTimeInput
                                    min={minDatetimeForDate(bioItem?.inDate)}
                                    max={nowForRecord}
                                    value={editingRecordTime}
                                    onChange={setEditingRecordTime}
                                    className="w-full sm:max-w-80"
                                  />
                                </div>
                                <div className="grid grid-cols-2 gap-3 sm:flex sm:justify-end">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11"
                                    onClick={() => { setEditingRecordId(null); setEditingRecordTime(""); }}
                                  >
                                    取消
                                  </Button>
                                  <Button type="button" className="min-h-11" onClick={requestBioRecordTimeChange}>
                                    <Check className="size-4" />
                                    继续修改
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <div className="mt-3 grid grid-cols-2 gap-3 border-t pt-3 sm:flex sm:justify-end">
                                {permission.canUpdate && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="min-h-11 gap-1.5 sm:min-h-9"
                                    disabled={Boolean(editingRecordId)}
                                    onClick={() => startEditBioRecordTime(ev.id, ev.date)}
                                  >
                                    <Pencil className="size-4" />
                                    修改时间
                                  </Button>
                                )}
                                {permission.canDelete && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="min-h-11 gap-1.5 border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 sm:min-h-9"
                                    disabled={Boolean(editingRecordId)}
                                    onClick={() => requestDeleteBioRecord(ev.id)}
                                  >
                                    <Trash2 className="size-4" />
                                    删除记录
                                  </Button>
                                )}
                              </div>
                            )
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}

                {timeline.length === 0 && (
                  <div className="text-sm text-muted-foreground py-2">暂无记录</div>
                )}
              </div>
            </div>

	            {/* 添加记录 */}
	            {permission.canCreate && (
	            <div className="border rounded-lg p-4 flex flex-col gap-3 bg-muted/20">
              <div className="flex items-center gap-2">
                <Plus className="size-4 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">添加观察/治疗记录</span>
                {bioItem?.offTankTreatment && <span className="text-xs font-medium text-violet-800 [overflow-wrap:anywhere]">{fishLocation(bioItem)}</span>}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label className="text-xs">记录时间</Label>
	                  <PreciseDateTimeInput
                      min={minDatetimeForDate(bioItem?.inDate)}
	                    max={nowForRecord}
	                    value={newRecord.date}
	                    onChange={changeBioRecordDate}
	                  />
                </div>
                <div className="grid gap-2">
                  <Label className="text-xs">照片</Label>
                  <div className="flex items-center gap-2">
                    <input
                      ref={photoRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => { void uploadRecordPhotos(e.target.files); e.target.value = ""; }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      disabled={recordMediaUploading || recordActionSaving}
                      title="也可直接粘贴剪贴板中的图片"
                      onClick={() => photoRef.current?.click()}
                    >
                      <Camera className="size-4" /> 上传照片
                    </Button>
                  </div>
                </div>
	                <div className="grid gap-2">
	                  <Label className="text-xs">视频</Label>
	                  <div className="flex items-center gap-2">
	                    <input
	                      ref={videoRef}
	                      type="file"
	                      accept={ORIGINAL_VIDEO_ACCEPT}
	                      multiple
	                      className="hidden"
	                      onChange={(e) => { void uploadRecordVideos(e.target.files); e.target.value = ""; }}
	                    />
	                    <Button
	                      type="button"
	                      variant="outline"
	                      size="sm"
	                      className="flex-1"
	                      disabled={recordMediaUploading || recordActionSaving}
	                      title="也可直接粘贴剪贴板中的视频"
	                      onClick={() => videoRef.current?.click()}
	                    >
	                      <Video className="size-4" /> 上传视频
	                    </Button>
	                  </div>
	                  {recordMediaUploading && <p className="text-xs text-muted-foreground">{recordMediaUploadStatus || "媒体上传中…"}</p>}
	                </div>
              </div>
              <RecordMediaPasteArea onPaste={pasteRecordMedia} onPasteUpload={pasteRecordFromClipboard} dropZoneProps={recordMediaDropZoneProps} disabled={recordActionSaving} busy={recordMediaUploading} status={recordMediaUploadStatus} dragging={recordMediaDragging} />
              {newRecord.photos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {newRecord.photos.map((src, i) => (
                    <div key={i} className="relative size-14 rounded border overflow-hidden">
                      <MediaPreviewTrigger src={src} mediaType="image" title={`待保存照片 ${i + 1}`} className="size-full">
                        <ImageWithFallback src={src} alt={`待保存照片 ${i + 1}`} className="size-full object-cover" />
                      </MediaPreviewTrigger>
                      <button
                        onClick={() => setNewRecord((p) => ({ ...p, photos: p.photos.filter((_, idx) => idx !== i) }))}
                        className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full size-4 flex items-center justify-center text-[10px]"
                      >×</button>
                    </div>
                  ))}
                </div>
              )}
              {newRecord.videos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {newRecord.videos.map((src, i) => (
                    <div key={i} className="relative size-14 rounded border overflow-hidden">
                      <MediaPreviewTrigger src={src} mediaType="video" title={`待保存视频 ${i + 1}`} className="relative flex size-full items-center justify-center bg-muted" allowDownload={false}>
                        <Video className="size-6 text-muted-foreground" aria-hidden="true" />
                      </MediaPreviewTrigger>
                      <button
                        onClick={() => setNewRecord((p) => ({ ...p, videos: p.videos.filter((_, idx) => idx !== i) }))}
                        className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full size-4 flex items-center justify-center text-[10px]"
                      >×</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid gap-2">
                <Label className="text-xs">记录内容</Label>
                <Textarea
                  rows={2}
                  placeholder="填写观察、治疗、用药等内容..."
                  value={newRecord.text}
                  onChange={(e) => setNewRecord((p) => ({ ...p, text: e.target.value }))}
                />
              </div>
              <Button variant="outline" size="sm" onClick={addBioRecord} disabled={recordMediaUploading || recordActionSaving} className="w-full self-end sm:w-auto">
                {recordMediaUploading || recordActionSaving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                {recordMediaUploading ? (recordMediaUploadStatus || "媒体上传中…") : recordActionSaving ? "保存中…" : "添加观察/治疗记录"}
              </Button>
	            </div>
	            )}
	          </div>

		          <DialogFooter className="flex-col pt-3 border-t shrink-0 gap-2 sm:flex-row sm:flex-wrap sm:items-center">
		            <div className="flex w-full flex-wrap items-center gap-2 sm:mr-auto sm:w-auto">
		              {permission.canUpdate && bioItem && (
		                <Button variant="outline" disabled={recordMediaUploading || recordActionSaving} onClick={() => openMoveDialog([bioItem.id])}>
		                  <ArrowRightLeft className="size-4 mr-1" />
		                  签发移缸
		                </Button>
		              )}
		              {canRegisterLoss && bioItem && (
		                <Button
		                  variant="outline"
		                  className="text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700"
		                  disabled={recordMediaUploading || recordActionSaving}
		                  onClick={() => openLossDialog(bioItem.id)}
		                >
		                  <AlertTriangle className="size-4 mr-1" />
		                  损耗
		                </Button>
		              )}
		            </div>
		            <Button variant="outline" disabled={recordMediaUploading || recordActionSaving} onClick={() => setBioOpen(false)}>关闭</Button>
		            {permission.canUpdate && (
                  <Button disabled={recordMediaUploading || recordActionSaving} onClick={saveBio}>
                    {recordActionSaving ? "保存中…" : hasBioRecordDraftContent(newRecord) ? "保存信息和记录" : "保存信息"}
                  </Button>
                )}
		          </DialogFooter>
        </DialogContent>
	      </Dialog>

      <AlertDialog
        open={confirmTimeChangeOpen}
        onOpenChange={(open) => {
          if (!open && !recordActionSaving) setConfirmTimeChangeOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认修改记录时间</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-3 text-left">
                <p>请核对修改前后的时间，确认后将立即更新这条观察/治疗记录。</p>
                <div className="grid gap-2 rounded-md border bg-muted/40 p-3 text-sm tabular-nums text-foreground">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">原时间</span>
                    <span>{formatBioRecordTime(editingRecord?.date ?? "")}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 font-medium">
                    <span className="text-muted-foreground">修改为</span>
                    <span>{formatBioRecordTime(editingRecordTime)}</span>
                  </div>
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="grid grid-cols-2 gap-3 sm:flex sm:justify-end">
            <AlertDialogCancel disabled={recordActionSaving} className="mt-0 min-h-11">返回检查</AlertDialogCancel>
            <AlertDialogAction
              disabled={recordActionSaving}
              className="min-h-11"
              onClick={(event) => {
                event.preventDefault();
                void confirmBioRecordTimeChange();
              }}
            >
              {recordActionSaving ? "修改中…" : "确认修改"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(deletingRecordId)}
        onOpenChange={(open) => {
          if (!open && !recordActionSaving) setDeletingRecordId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除观察/治疗记录</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-3 text-left">
                <p>删除后无法在页面中恢复，请确认你要删除的是下面这条记录。</p>
                <div className="grid gap-1 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-foreground">
                  <span className="font-medium tabular-nums">{formatBioRecordTime(deletingRecord?.date ?? "")}</span>
                  <span className="whitespace-pre-wrap text-muted-foreground">{deletingRecord?.text || "无文字内容"}</span>
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="grid grid-cols-2 gap-3 sm:flex sm:justify-end">
            <AlertDialogCancel disabled={recordActionSaving} className="mt-0 min-h-11">取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={recordActionSaving}
              className="min-h-11 bg-red-600 hover:bg-red-700"
              onClick={(event) => {
                event.preventDefault();
                void confirmDeleteBioRecord();
              }}
            >
              {recordActionSaving ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

	      {/* ── 批量观察/治疗 Dialog ── */}
	      <Dialog open={batchRecordOpen} onOpenChange={value => { if (!value && (batchRecordSaving || batchMediaUploading)) return toast.info("请等待当前上传或保存完成"); setBatchRecordOpen(value); }}>
	        <DialogContent aria-describedby={undefined} className="max-w-2xl max-h-[90vh] flex flex-col overflow-hidden" {...batchMediaDropZoneProps} onPaste={pasteBatchMedia}>
	          <DialogHeader>
	            <DialogTitle>批量维护</DialogTitle>
	          </DialogHeader>
	          <div className="grid gap-4 py-2 overflow-y-auto pr-1">
	            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
	              <div className="font-medium mb-2">本次添加观察/治疗记录 {batchRecordItems.length} 条</div>
	              <div className="flex flex-col gap-1 text-xs text-muted-foreground max-h-32 overflow-y-auto">
	                {batchRecordItems.map((item) => {
	                  const p = product(item.productId);
	                  return (
	                    <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
	                      <span className="truncate">
	                        {p?.name ?? item.productId}{item.code ? ` · ${item.code}` : ""}
	                      </span>
	                      <span className="text-right">{fishLocation(item)}</span>
	                    </div>
	                  );
	                })}
	              </div>
	            </div>
	            <div className="grid gap-3 sm:grid-cols-2">
	              <div className="grid gap-2">
	                <Label>记录时间<span className="text-red-500 ml-0.5">*</span></Label>
	                <PreciseDateTimeInput
	                  min={minDatetimeForDate(batchRecordMinDate)}
	                  max={nowForRecord}
	                  value={batchRecord.date}
	                  onChange={changeBatchRecordDate}
	                />
	              </div>
	              <div className="grid gap-2">
	                <Label>附件</Label>
	                <div className="grid gap-2 sm:grid-cols-2">
	                  <input
	                    ref={batchPhotoRef}
	                    type="file"
	                    accept="image/*"
	                    multiple
	                    className="hidden"
	                    onChange={(e) => { void handleBatchPhotoUpload(e.target.files); e.target.value = ""; }}
	                  />
	                  <Button type="button" variant="outline" size="sm" disabled={batchMediaUploading || batchRecordSaving} onClick={() => batchPhotoRef.current?.click()}>
	                    <Camera className="size-4" /> 上传照片
	                  </Button>
		                  <input
		                    ref={batchVideoRef}
		                    type="file"
		                    accept={ORIGINAL_VIDEO_ACCEPT}
		                    multiple
		                    className="hidden"
	                    onChange={(e) => { void handleBatchVideoUpload(e.target.files); e.target.value = ""; }}
	                  />
	                  <Button type="button" variant="outline" size="sm" disabled={batchMediaUploading || batchRecordSaving} onClick={() => batchVideoRef.current?.click()}>
	                    <Video className="size-4" /> 上传视频
	                  </Button>
	                </div>
	                {batchMediaUploading && <p className="text-xs text-muted-foreground">{batchMediaUploadStatus || "媒体上传中…"}</p>}
		              </div>
	            </div>
	            <RecordMediaPasteArea onPaste={pasteBatchMedia} onPasteUpload={pasteBatchFromClipboard} dropZoneProps={batchMediaDropZoneProps} disabled={batchRecordSaving || !permission.canCreate} busy={batchMediaUploading} status={batchMediaUploadStatus} dragging={batchMediaDragging} />
            {batchRecord.photos.length > 0 && (
	              <div className="flex flex-wrap gap-2">
	                {batchRecord.photos.map((src, i) => (
	                  <div key={i} className="relative size-14 rounded border overflow-hidden">
	                    <MediaPreviewTrigger src={src} mediaType="image" title={`批量养护照片 ${i + 1}`} className="size-full">
	                      <ImageWithFallback src={src} alt={`批量养护照片 ${i + 1}`} className="size-full object-cover" />
	                    </MediaPreviewTrigger>
	                    <button
	                      type="button"
	                      onClick={() => setBatchRecord((p) => ({ ...p, photos: p.photos.filter((_, idx) => idx !== i) }))}
	                      className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full size-4 flex items-center justify-center text-[10px]"
	                    >×</button>
	                  </div>
	                ))}
	              </div>
	            )}
	            {batchRecord.videos.length > 0 && (
	              <div className="flex flex-wrap gap-2">
	                {batchRecord.videos.map((src, i) => (
	                  <div key={i} className="relative size-14 rounded border overflow-hidden">
	                    <MediaPreviewTrigger src={src} mediaType="video" title={`批量养护视频 ${i + 1}`} className="relative flex size-full items-center justify-center bg-muted" allowDownload={false}>
	                      <Video className="size-6 text-muted-foreground" aria-hidden="true" />
	                    </MediaPreviewTrigger>
	                    <button
	                      type="button"
	                      onClick={() => setBatchRecord((p) => ({ ...p, videos: p.videos.filter((_, idx) => idx !== i) }))}
	                      className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full size-4 flex items-center justify-center text-[10px]"
	                    >×</button>
	                  </div>
	                ))}
	              </div>
	            )}
	            <div className="grid gap-2">
	              <Label>记录内容</Label>
	              <Textarea
	                rows={4}
	                placeholder="填写观察、治疗、用药等内容..."
	                value={batchRecord.text}
	                onChange={(e) => setBatchRecord((p) => ({ ...p, text: e.target.value }))}
	              />
	            </div>
	          </div>
	          <DialogFooter className="pt-2 border-t shrink-0">
	            <Button variant="outline" onClick={() => setBatchRecordOpen(false)} disabled={batchRecordSaving || batchMediaUploading}>取消</Button>
	            <Button onClick={submitBatchRecord} disabled={batchRecordSaving || batchMediaUploading}>
	              {batchMediaUploading ? (batchMediaUploadStatus || "媒体上传中…") : batchRecordSaving ? "保存中…" : "确认添加"}
	            </Button>
	          </DialogFooter>
	        </DialogContent>
	      </Dialog>

      <Dialog open={!!conditionFish} onOpenChange={open => { if (!open && !conditionSaving) setConditionFish(null); }}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogHeader><DialogTitle>健康与开口状态</DialogTitle></DialogHeader>
          <div className="grid gap-4 py-2">
            <p className="text-sm text-muted-foreground">{conditionFish ? product(conditionFish.productId)?.name || conditionFish.productId : ""}{conditionFish?.code ? ` · ${conditionFish.code}` : ""}</p>
            {conditionFish?.offTankTreatment && <p className="text-sm text-violet-800 [overflow-wrap:anywhere]">{fishLocation(conditionFish)} · 修改状态不会自动回缸。</p>}
            <div className="grid gap-2"><Label htmlFor="fish-health-status">健康状态</Label>
              <Select value={conditionHealth} disabled={conditionSaving} onValueChange={(value: "healthy" | "sick") => setConditionHealth(value)}>
                <SelectTrigger id="fish-health-status" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="healthy">健康</SelectItem><SelectItem value="sick">疾病</SelectItem></SelectContent>
              </Select>
            </div>
            {conditionHealth === "sick" ? <div className="grid gap-2"><Label htmlFor="fish-disease-note">疾病备注 <span className="font-normal text-muted-foreground">（选填）</span></Label>
              <Textarea id="fish-disease-note" maxLength={300} rows={3} value={conditionDiseaseNote} onChange={event => setConditionDiseaseNote(event.target.value)} disabled={conditionSaving} placeholder="例如：体表白点、擦缸、鳍部破损" />
              <p className="text-xs text-muted-foreground">可记录症状或补充说明，不填也能标记疾病。</p></div> : conditionFish?.status === "sick" && <p className="text-sm text-muted-foreground">恢复健康后清空当前疾病备注，历史记录仍保留。</p>}
            <div className="grid gap-2"><Label htmlFor="fish-feeding-status">开口状态</Label>
              <Select value={conditionFeeding} disabled={conditionSaving} onValueChange={(value: "true" | "false" | "unknown") => setConditionFeeding(value)}>
                <SelectTrigger id="fish-feeding-status" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                <SelectContent>{conditionFish && mobileFishFeeding(conditionFish) === null && <SelectItem value="unknown">未记录</SelectItem>}<SelectItem value="true">开口</SelectItem><SelectItem value="false">不开口</SelectItem></SelectContent>
              </Select>
            </div>
            {conditionFeeding === "true" && <div className="grid gap-2"><Label htmlFor="fish-feeding-type">开口类型 <span className="font-normal text-muted-foreground">（选填）</span></Label>
              <Input id="fish-feeding-type" className="min-h-[44px]" maxLength={100} value={conditionType} onChange={event => setConditionType(event.target.value)} disabled={conditionSaving} placeholder="例如：颗粒、虾肉、海苔" />
            </div>}
            {conditionFeeding === "false" && <p className="text-sm text-muted-foreground">当前开口类型会清空，历史记录仍保留。</p>}
          </div>
          <DialogFooter><Button type="button" className="min-h-[44px]" variant="outline" disabled={conditionSaving} onClick={() => setConditionFish(null)}>取消</Button><Button type="button" className="min-h-[44px]" disabled={conditionSaving} onClick={() => void saveFishCondition()}>{conditionSaving ? "保存中…" : "保存状态"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

	      {/* ── 批量状态 Dialog ── */}
	      <Dialog open={batchStatusOpen} onOpenChange={setBatchStatusOpen}>
	        <DialogContent aria-describedby={undefined} className="max-w-lg max-h-[86vh] flex flex-col overflow-hidden">
	          <DialogHeader>
	            <DialogTitle>批量设置状态</DialogTitle>
	          </DialogHeader>
	          <div className="grid gap-4 py-2 overflow-y-auto pr-1">
	            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
	              <div className="font-medium mb-2">本次设置状态 {batchStatusItems.length} 条</div>
	              <div className="flex flex-col gap-1 text-xs text-muted-foreground max-h-36 overflow-y-auto">
	                {batchStatusItems.map((item) => {
	                  const p = product(item.productId);
	                  return (
	                    <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
	                      <span className="truncate">
	                        {p?.name ?? item.productId}{item.code ? ` · ${item.code}` : ""}
	                      </span>
	                      <Badge variant="outline" className="max-w-[18rem] justify-self-end whitespace-normal break-words text-right [overflow-wrap:anywhere]">{mobileFishStatusSummary(item.status, mobileFishFeeding(item), mobileFishFeedingType(item), mobileFishDiseaseNote(item))}</Badge>
	                      <span className="text-right">{fishLocation(item)}</span>
	                    </div>
	                  );
	                })}
	              </div>
	            </div>
	            <div className="grid gap-2">
	              <Label>目标状态<span className="text-red-500 ml-0.5">*</span></Label>
	              <Select
	                value={batchTargetStatus}
	                onValueChange={(value: StockStatus | "not_feeding") => setBatchTargetStatus(value)}
	              >
	                <SelectTrigger>
	                  <SelectValue placeholder="选择目标状态" />
	                </SelectTrigger>
	                <SelectContent>
	                  <SelectItem value="healthy">健康</SelectItem>
	                  <SelectItem value="sick">疾病</SelectItem>
	                  <SelectItem value="feeding">开口</SelectItem>
	                  <SelectItem value="not_feeding">不开口</SelectItem>
	                </SelectContent>
	              </Select>
	            </div>
                {batchTargetStatus === "sick" && <div className="grid gap-2">
                  <Label htmlFor="batch-disease-note">疾病备注 <span className="font-normal text-muted-foreground">（选填）</span></Label>
                  <Textarea id="batch-disease-note" maxLength={300} rows={3} value={batchDiseaseNote} onChange={event => setBatchDiseaseNote(event.target.value)} placeholder="例如：体表白点、擦缸、鳍部破损" disabled={batchStatusSaving} />
                  <p className="text-xs leading-5 text-muted-foreground">填写后统一设置；留空保留各条鱼已有的疾病备注。</p>
                </div>}
                {batchTargetStatus === "feeding" && <div className="grid gap-2">
                  <Label htmlFor="batch-feeding-type">开口类型 <span className="font-normal text-muted-foreground">（选填）</span></Label>
                  <Input id="batch-feeding-type" maxLength={100} value={batchFeedingType} onChange={event => setBatchFeedingType(event.target.value)} placeholder="例如：颗粒、虾肉、海苔" disabled={batchStatusSaving} />
                  <p className="text-xs leading-5 text-muted-foreground">填写后统一设置；留空保留各条鱼已有的开口类型。</p>
                </div>}
                <p className="text-xs leading-5 text-muted-foreground">健康与开口分别修改；恢复健康会清空当前疾病备注，改为不开口会清空当前类型，历史仍保留。</p>
	          </div>
	          <DialogFooter className="pt-2 border-t shrink-0">
	            <Button variant="outline" onClick={() => setBatchStatusOpen(false)} disabled={batchStatusSaving}>取消</Button>
	            <Button onClick={submitBatchStatus} disabled={batchStatusSaving}>
	              {batchStatusSaving ? "保存中…" : "确认设置"}
	            </Button>
	          </DialogFooter>
	        </DialogContent>
	      </Dialog>

	      {/* ── 移缸 Dialog ── */}
	      <StockTransferDialog open={!!receiveTarget} onOpenChange={(open) => { if (!open) setReceiveTarget(undefined); }} target={receiveTarget} />
	      <TransferSlipDialog no={issuedSlipNo} onClose={() => setIssuedSlipNo("")} />
          <Dialog open={moveOpen} onOpenChange={(open) => { if (!moveSaving) setMoveOpen(open); }}>
	        <DialogContent data-order-operation="" aria-describedby={undefined} className="flex min-w-0 max-h-[90dvh] flex-col gap-3 overflow-hidden sm:max-w-[36rem]">
	          <DialogHeader className="shrink-0">
	            <DialogTitle>签发移缸</DialogTitle>
	          </DialogHeader>
	          <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto overscroll-contain px-1 py-1">
	            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
	              <div className="font-medium mb-2">本次签发 {movingItems.length} 条</div>
	              <div className="flex flex-col gap-1 text-xs text-muted-foreground max-h-28 overflow-y-auto">
	                {movingItems.map((item) => {
	                  const p = product(item.productId);
	                  return (
	                    <div key={item.id} className="flex items-center justify-between gap-2">
	                      <span className="break-all">{p?.name ?? item.productId}{item.code ? ` · ${item.code}` : ""}</span>
	                      <span>{fishLocation(item)}</span>
	                    </div>
	                  );
	                })}
	              </div>
	            </div>
                <TransferIssueFields issue={moveIssue} disabled={moveSaving} />
            <p className="text-xs leading-relaxed text-muted-foreground">签发后鱼只进入在途，暂停对外展示和新订单选鱼。到达后在目标缸签收。已关联订单的鱼也可在订单中直接出库。误签可签回原缸。</p>
	            <div className="grid gap-2">
	              <Label>移缸备注</Label>
	              <Textarea
	                rows={2}
	                value={moveNotes}
	                disabled={moveSaving}
	                onChange={(e) => setMoveNotes(e.target.value)}
	                placeholder="选填，如隔离、配对、调整密度等"
	              />
	              <p className="text-xs text-muted-foreground">备注会显示在全场地在途列表，请勿填写客户、订单或金额等敏感信息。</p>
	            </div>
	          </div>
	          <DialogFooter className="shrink-0 border-t pt-3">
            <Button variant="outline" onClick={() => setMoveOpen(false)} disabled={moveSaving}>取消</Button>
            <Button onClick={submitMove} disabled={moveSaving || !!moveIssue.issueError}>{moveSaving ? "签发中…" : moveIssue.cross && moveIssue.draft.busy ? "照片上传中…" : moveIssue.cross ? "确认签发并出单" : "确认签发"}</Button>
	          </DialogFooter>
	        </DialogContent>
	      </Dialog>

	      {/* ── 损耗 Dialog ── */}
	      <Dialog open={lossOpen} onOpenChange={setLossOpen}>
	        <DialogContent aria-describedby={undefined} className="max-w-lg">
	          <DialogHeader>
	            <DialogTitle>登记损耗</DialogTitle>
	          </DialogHeader>
	          {lossItems.length > 0 && (
	            <div className="grid gap-4 py-2">
	              <div className="rounded-lg border border-red-100 bg-red-50/70 p-3 text-sm text-red-800">
	                损耗后所选鱼会从缸位视图和可售库存中移除，但原始库存记录、损耗凭证和时间轴记录会保留。
	              </div>
	              {lossRelatedOrderNos.length > 0 && (
	                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
	                  这批鱼中有 {lossRelatedOrderNos.length} 个关联销售订单：{lossRelatedOrderNos.join("、")}。确认损耗后会在订单商品上标记「损耗」，对应商品不可发货；需要到订单详情里点击退商品，手动填写退款金额后再完成退款记录。
	                </div>
	              )}
	              <div className="rounded-lg border p-3 text-sm">
	                <div className="font-medium mb-2">本次报损 {lossItems.length} 条</div>
	                <div className="flex flex-col gap-1 text-xs text-muted-foreground max-h-32 overflow-y-auto">
	                  {lossItems.map((item) => {
	                    const p = product(item.productId);
	                    return (
	                      <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
	                        <span className="truncate">
	                          {p?.name ?? item.productId}{item.code ? ` · ${item.code}` : ""}
	                        </span>
	                        <span className="text-right">{fishLocation(item)}</span>
	                      </div>
	                    );
	                  })}
	                </div>
	              </div>
	              <div className="grid gap-3 sm:grid-cols-2">
	                <div className="grid gap-2">
		                  <Label>损耗日期<span className="text-red-500 ml-0.5">*</span></Label>
		                  <Input
		                    type="date"
		                    min={lossMinDate || undefined}
		                    max={today}
		                    value={lossDate}
		                    onChange={(e) => changeLossDate(e.target.value)}
		                  />
	                </div>
	              </div>
	              <div className="grid gap-2">
	                <Label>损耗原因</Label>
	                <Textarea
	                  rows={3}
	                  value={lossReason}
	                  onChange={(e) => setLossReason(e.target.value)}
	                  placeholder="选填，如死亡原因、发现时间、处理方式等"
	                />
	              </div>
	              <div className="grid gap-2">
	                <Label>照片凭证<span className="text-red-500 ml-0.5">*</span></Label>
	                <input
	                  ref={lossPhotoRef}
	                  type="file"
	                  accept="image/*"
	                  multiple
	                  className="hidden"
	                  onChange={(e) => { handleLossProofUpload(e.target.files); e.target.value = ""; }}
	                />
	                <div className="flex flex-wrap gap-2">
	                  {lossProof.map((src, index) => (
	                    <div key={index} className="relative size-16 rounded border overflow-hidden">
	                      <MediaPreviewTrigger src={src} mediaType="image" title={`损耗凭证 ${index + 1}`} className="size-full">
	                        <ImageWithFallback src={src} alt={`损耗凭证 ${index + 1}`} className="size-full object-cover" />
	                      </MediaPreviewTrigger>
	                      <button
	                        type="button"
	                        onClick={() => setLossProof((prev) => prev.filter((_, i) => i !== index))}
	                        className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full size-4 flex items-center justify-center text-[10px]"
	                      >
	                        ×
	                      </button>
	                    </div>
	                  ))}
	                  <button
	                    type="button"
	                    onClick={() => lossPhotoRef.current?.click()}
	                    className="size-16 rounded border border-dashed flex items-center justify-center text-muted-foreground hover:bg-muted"
	                  >
	                    <Camera className="size-5" />
	                  </button>
	                </div>
	              </div>
	            </div>
	          )}
	          <DialogFooter>
            <Button variant="outline" onClick={() => setLossOpen(false)} disabled={lossSaving}>取消</Button>
            <Button variant="destructive" onClick={submitLoss} disabled={lossSaving}>{lossSaving ? "保存中…" : "确认损耗"}</Button>
	          </DialogFooter>
	        </DialogContent>
	      </Dialog>

	      {/* ── 养护日志 Dialog ── */}
      <Dialog open={logOpen} onOpenChange={setLogOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader><DialogTitle>{editingLog?.id ? "编辑日志" : "新增养护日志"}</DialogTitle></DialogHeader>
          {editingLog && (
            <div className="grid gap-4 py-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
	                  <Label>记录时间</Label>
	                  <PreciseDateTimeInput
	                    max={nowForRecord}
	                    value={editingLog.date}
	                    onChange={(inputValue) => {
	                      const value = normalizeBioRecordTime(inputValue);
	                      if (value && value > nowForRecord) {
	                        toast.error("养护日志时间不能晚于当前时间");
	                        return;
	                      }
	                      setEditingLog({ ...editingLog, date: value });
	                    }}
	                  />
                </div>
                <div className="grid gap-2">
                  <Label>缸组<span className="text-red-500 ml-0.5">*</span></Label>
                  <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm">
                    {groupName(logGroupId(editingLog))}
                  </div>
                </div>
              </div>
              <div className="grid gap-2">
                <Label>操作（如：换水/投喂/下药）</Label>
                <Input value={editingLog.action} onChange={(e) => setEditingLog({ ...editingLog, action: e.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label>操作员<span className="text-red-500 ml-0.5">*</span></Label>
                <Select value={editingLog.operator} onValueChange={(v) => setEditingLog({ ...editingLog, operator: v })}>
                  <SelectTrigger><SelectValue placeholder="请选择操作员" /></SelectTrigger>
                  <SelectContent>
                    {operatorOptions.map((person) => (
                      <SelectItem key={person.value} value={person.value}>{person.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>备注</Label>
                <Textarea rows={2} value={editingLog.notes} onChange={(e) => setEditingLog({ ...editingLog, notes: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setLogOpen(false)} disabled={logSaving}>取消</Button>
            <Button onClick={saveLog} disabled={logSaving}>{logSaving ? "保存中…" : "保存"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
