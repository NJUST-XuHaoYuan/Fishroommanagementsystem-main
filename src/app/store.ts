import { createContext, useContext } from "react";
import type { PublicCatalogPolicy } from "./utils/publicCatalogPolicy";
import type { NewCustomerApprovalRecord } from "./utils/notificationCenter";
import type { ShipmentPickingSlip } from "./utils/shipmentPickingSlip";
import { copyPublicCatalogPolicy } from "./utils/publicCatalogPolicy";

export type { PublicCatalogPolicy } from "./utils/publicCatalogPolicy";

export type Role = "admin" | "staff" | "finance";

export type User = {
  username: string;
  role: Role;
  visibleSiteIds?: string[];
  /** 当前登录账号的最小权限摘要，仅存在于前端会话，不进入业务状态持久化。 */
  account?: AuthAccountPermissionSummary;
} | null;

export type PermissionAction = "create" | "update" | "delete";

export type PermissionModule =
  | "species"
  | "products"
  | "tankGroups"
  | "batches"
  | "stockIn"
  | "daily"
  | "lossRecords"
  | "customers"
  | "orders"
  | "finance"
  | "accounts";

export type ModulePermission = Record<PermissionAction, boolean>;

export type PermissionSet = Record<PermissionModule, ModulePermission>;

export type AuthAccountPermissionSummary = {
  inventoryOnly?: boolean;
  personnelId: string;
  username: string;
  accessRole: Role;
  accountEnabled: boolean;
  permissions: PermissionSet;
};

export type Species = {
  id: string;
  name: string;
  scientificName: string;
  category: string;
  commonNames: string[];
  description: string;
  imageUrl: string;
};

export type SpeciesMajorCategoryKey = "marineFish" | "coral" | "invertebrate" | "consumable";

export const SPECIES_MAJOR_CATEGORIES: ReadonlyArray<{
  key: SpeciesMajorCategoryKey;
  label: string;
}> = [
  { key: "marineFish", label: "海水鱼" },
  { key: "coral", label: "珊瑚" },
  { key: "invertebrate", label: "无脊椎" },
  { key: "consumable", label: "耗材" },
];

export function isSpeciesMajorCategoryKey(value: unknown): value is SpeciesMajorCategoryKey {
  return SPECIES_MAJOR_CATEGORIES.some((category) => category.key === value);
}

export function speciesMajorCategoryLabel(value: SpeciesMajorCategoryKey): string {
  return SPECIES_MAJOR_CATEGORIES.find((category) => category.key === value)?.label ?? "海水鱼";
}

export function inferSpeciesMajorCategory(categoryName: string): SpeciesMajorCategoryKey {
  const name = String(categoryName ?? "").trim();
  if (/鱼科$|海马科$|虾虎/u.test(name)) return "marineFish";
  if (/耗材|器材|用品|药剂|海盐|饲料|滤材|测试|设备|工具|添加剂|包装/u.test(name)) return "consumable";
  if (/珊瑚|硬骨|脑珊瑚|榔头|火柴头|纽扣|菇珊瑚|飞盘|SPS|LPS/iu.test(name)) return "coral";
  if (/无脊椎|虾|蟹|螺|海星|海胆|海参|贝|管虫|海葵/u.test(name)) return "invertebrate";
  return "marineFish";
}

export function normalizeSpeciesCategoryMajorMap(
  categories: string[] | undefined,
  value: unknown
): Record<string, SpeciesMajorCategoryKey> {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return Object.fromEntries(
    (categories ?? [])
      .map((category) => String(category ?? "").trim())
      .filter(Boolean)
      .map((category) => [
        category,
        isSpeciesMajorCategoryKey(source[category])
          ? source[category]
          : inferSpeciesMajorCategory(category),
      ])
  );
}

export type Product = {
  id: string;
  speciesId: string;
  name: string;
  size: string;
  origin: string;
  imageUrl: string;
  defaultPrice: number;
  /** 商品最低回厂价，订单商品折后金额必须高于该价格合计。 */
  minReturnPrice?: number;
  /** 旧字段兼容：历史版本曾用百分比计算销售提成。 */
  commissionRate?: number;
  /** 停用商品继续保留供历史库存和订单展示，但不能用于新增业务。 */
  archivedAt?: string;
  archivedBy?: string;
  notes: string;
};

export function isProductArchived(product: Product | undefined | null): boolean {
  return Boolean(product?.archivedAt);
}

export type ProductDeleteResult = {
  ok: boolean;
  error?: string;
  mode?: "deleted" | "archived";
  message?: string;
  references?: {
    stockCount: number;
    orderCount: number;
  };
};

export type SubTank = {
  id: string;
  name: string;
  row?: number;
  col?: number;
};

export type TankGroup = {
  id: string;
  /** 仅由迁移写入的原房间历史引用，不代表当前水体。 */
  legacyRoomId?: string;
  legacyRoomName?: string;
  siteId?: string;
  name: string;
  location: string;
  rows?: number;
  cols?: number;
  /** 该缸组日常测量时关注的水质参数。旧数据未设置时使用默认鱼缸参数。 */
  waterQualityParameterIds?: string[];
  subTanks: SubTank[];
};

export type PurchaseBatch = {
  /** 新批次先登记到货，随后核算成本。 */
  intakeMode?: "direct";
  costPending?: boolean;
  id: string;
  siteId?: string;
  /** 服务端记录的批次创建时间，用于超时补录审批。 */
  createdAt?: string;
  batchNo: string;
  supplier: string;
  arrivalDate: string;
  /** 小程序公开展示日期；未设置或空值时跟随实际到货日期。 */
  publicArrivalDate?: string;
  /** 分级展示日期仅对本批次有效，键为品种、商品或库存 ID。 */
  publicArrivalOverrides?: Partial<Record<"species" | "product" | "fish", Record<string, string>>>;
  bioFee: number;
  shippingFee: number;
  /** 服务端确认的全费用采购成本；历史批次无此字段时沿用原两项费用。 */
  totalCost?: number;
  costingRevision?: number;
  /** 接收后仅管理员修改采购资料；服务端接收或修订时记录。 */
  receivedEditAdminOnly?: boolean;
  receiving?: { schemaVersion: 1; revision: number; receipts: import("./utils/batchReceiving").BatchReceipt[]; packingSchemaVersion?: 1; packingSummary?: { total: number; assigned: number; unassigned: number }; packingAssignments?: Record<string, { boxId: string; itemId: string }> };
  arrivalLossCount?: number;
  procurement?: import("./utils/purchaseBatchTypes").PurchaseProcurement;
  stockedCount: number;
  lossCount: number;
  lossProof: string[];
  /** 旧字段兼容：历史版本曾用批次系数计算销售提成。 */
  commissionMultiplier?: number;
  /** 旧字段兼容：上一版曾用它表示批次默认提成比例，现不再作为最终提成比例使用。 */
  defaultCommissionRate?: number;
  notes: string;
};

export type StockStatus = "healthy" | "sick" | "feeding";
export type StockPriceMode = "product" | "manual" | "legacy";

/** Latest transfer snapshot; the full issue/receipt/dispatch history lives in bioRecords. */
export type StockTankTransfer = {
  slipNo?: string;
  plannedSiteId?: string;
  plannedSiteName?: string;
  toSiteName?: string;
  id: string;
  status: "in_transit" | "received" | "dispatched";
  issuedAt: string;
  issuedBy: string;
  fromSiteId: string;
  fromSubTankId: string;
  fromTankName: string;
  notes: string;
  receivedAt?: string;
  receivedBy?: string;
  toSiteId?: string;
  toSubTankId?: string;
  toTankName?: string;
  dispatchedAt?: string;
  dispatchedBy?: string;
  dispatchSiteId?: string;
  dispatchSiteName?: string;
  orderId?: string;
  shipmentId?: string;
};

/** Safe cross-site projection, not a StockItem or an order/customer record. */
export type StockTransferListItem = {
  slipNo?: string;
  plannedSiteId?: string;
  plannedSiteName?: string;
  stockItemId: string;
  transferId: string;
  productId: string;
  productName: string;
  size: string;
  origin: string;
  imageUrl: string;
  code: string;
  status: StockStatus;
  sold: boolean;
  fromSiteId: string;
  fromSiteName: string;
  fromSubTankId: string;
  fromTankName: string;
  issuedAt: string;
  issuedBy: string;
  notes: string;
};

/** Safe completed-transfer projection; deliberately excludes order/customer/money data. */
export type StockTransferHistoryItem = StockTransferListItem & {
  transferStatus: "received" | "dispatched";
  completedAt: string;
  completedBy: string;
  toSiteId?: string;
  toSiteName?: string;
  toSubTankId?: string;
  toTankName?: string;
  dispatchSiteId?: string;
  dispatchSiteName?: string;
};

export type OffTankTreatment = {
  id: string;
  revision: string;
  bucketNo: string;
  siteId: string;
  originSubTankId: string;
  startedAt: string;
  operator: string;
};

export type OffTankBucketOccupant = { stockItemId: string; code: string; productName: string };

export type OffTankTreatmentChange = {
  stockItemId: string;
  action: "start" | "changeBucket" | "end";
  bucketNo?: string;
  expectedRevision: string;
  expectedSubTankId: string;
  clientMutationId: string;
  acknowledgedOccupantIds?: string[];
};

export type OffTankTreatmentSaveResult = {
  ok: boolean;
  error?: string;
  code?: string;
  conflict?: boolean;
  occupants?: OffTankBucketOccupant[];
  stockItem?: StockItem;
};

export type StockItem = {
  id: string;
  siteId?: string;
  productId: string;
  batchId: string;
  /** 接收入库后固定的采购及装箱来源，不随移缸或后续损耗变化。 */
  procurementSource?: { receiptId: string; lineId: string; boxId: string; itemId: string; ordinal: number };
  entryDisposition?: "stocked" | "arrival_dead";
  neverEnteredTank?: boolean;
  subTankId: string;
  status: StockStatus;
  /** 独立开口状态；null 表示历史记录未登记，缺失时兼容原 status。 */
  feeding?: boolean | null;
  /** 已开口时可选填的食物类型；未填为空，历史数据不推测。 */
  feedingType?: string;
  /** 疾病状态的可选说明；恢复健康时清空当前标注，历史仍保留。 */
  diseaseNote?: string;
  /** 临时治疗位置，保留原缸位。仅专用接口可修改。 */
  offTankTreatment?: OffTankTreatment;
  /** 治疗结束后仍保留版本，防止过期页面重新占桶。 */
  offTankTreatmentRevision?: string;
  tankTransfer?: StockTankTransfer;
  /** 是否已售（由销售模块写入，与健康状态独立） */
  sold?: boolean;
  /** 是否已损耗。损耗后保留记录，但不再显示为在缸库存。 */
  lost?: boolean;
  lossDate?: string;
  lossReason?: string;
  lossProof?: string[];
  inDate: string;
  /** 这条鱼进入销售订单时默认带出的售价。 */
  basePrice: number;
  /** product 跟随商品价；manual 单独定价；legacy 仅兼容历史审批快照，现存库存按 product 处理。 */
  priceMode?: StockPriceMode;
  /** 是否在日常管理中手工改过单条售价。 */
  priceOverridden?: boolean;
  /** 旧字段兼容：历史版本曾用百分比计算销售提成。 */
  commissionRate?: number;
  /** 店内给单条鱼手工标记的展示编号。 */
  code?: string;
  notes: string;
};

export type TreatmentBucketTarget = {
  siteId: string;
  bucketNo: string;
  scope: "all" | "selected";
  kind: "维护" | "观察";
};

export type BatchTreatmentTarget = {
  siteId: string;
  scope: "batch";
  kind: "治疗";
  buckets: (Pick<TreatmentBucketTarget, "bucketNo" | "scope"> & { itemIds: string[] })[];
};

export type BioRecord = {
  bucketRecordId?: string;
  bucketRecordKind?: TreatmentBucketTarget["kind"] | BatchTreatmentTarget["kind"];
  bucketRecordScope?: TreatmentBucketTarget["scope"];
  id: string;
  /** 仅控制小程序展示，内部记录和附件仍保留。 */
  publicHidden?: boolean;
  siteId?: string;
  stockItemId: string;
  date: string;
  text: string;
  photos: string[];
  videos?: string[];
  /** 保存时的治疗桶快照。历史记录不根据鱼只当前所在桶回填。 */
  bucketNo?: string;
  treatmentId?: string;
  originSubTankId?: string;
  offTankTreatmentRevision?: string;
  /** dailyLog 表示由缸组养护日志同步进来的系统记录。 */
  sourceType?: "dailyLog" | "manual" | string;
  sourceLogId?: string;
  sourceLossRecordId?: string;
  tankGroupId?: string;
  tankGroupName?: string;
  subTankId?: string;
  subTankName?: string;
  tankLocation?: string;
  operator?: string;
};

export type BioRecordExpectedSnapshot = Pick<
  BioRecord,
  "id" | "stockItemId" | "date" | "text" | "photos" | "videos"
>;

export type BioDetailsPatch = Partial<Pick<StockItem, "status" | "feeding" | "feedingType" | "diseaseNote" | "basePrice" | "priceMode" | "code" | "notes">> & { healthStatus?: "healthy" | "sick" };

export type BioRecordSaveChange =
  | { action: "create"; stockItemId: string; expectedSubTankId?: string; expectedOffTankTreatmentRevision?: string; record: BioRecordExpectedSnapshot }
  | { action: "updateTime"; stockItemId: string; recordId: string; record: { date: string }; expectedRecord: BioRecordExpectedSnapshot }
  | { action: "delete"; stockItemId: string; recordId: string; expectedRecord: BioRecordExpectedSnapshot }
  | {
      action: "saveDetails";
      stockItemId: string;
      expectedSubTankId?: string;
      expectedOffTankTreatmentRevision?: string;
      details: BioDetailsPatch;
      expectedDetails: BioDetailsPatch;
      record?: BioRecordExpectedSnapshot;
    };

export type BioRecordSaveResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
};

export type MaintenanceSaveResult = {
  transferSlipNo?: string;
  ok: boolean;
  lossRecord?: StockLossRecord;
  error?: string;
  code?: string;
  conflict?: boolean;
};

/**
 * The stock fields that maintenance actions use as a compare-and-swap guard.
 * Keeping this deliberately small lets the server reject stale moves, status
 * edits, and loss registrations without accepting a client-owned stock row.
 */
export type MaintenanceStockExpectedSnapshot = Pick<
  StockItem,
  "id" | "subTankId" | "status"
> & { lost: boolean; tankTransferId?: string; offTankTreatmentRevision?: string; feeding?: boolean | null; feedingType?: string; diseaseNote?: string };

export type MaintenanceSaveChange =
  | {
      mode: "transferIssue";
      plannedSiteId: string;
      transferPhotoIds?: string[];
      clientMutationId: string;
      itemIds: string[];
      expectedItems: MaintenanceStockExpectedSnapshot[];
      moveNotes?: string;
    }
  | {
      mode: "transferReceive";
      clientMutationId: string;
      items: { stockItemId: string; transferId: string }[];
      targetSubTankId: string;
    }
  | {
      mode: "record";
      treatmentBucket?: TreatmentBucketTarget | BatchTreatmentTarget;
      clientMutationId: string;
      itemIds: string[];
      expectedItems: MaintenanceStockExpectedSnapshot[];
      recordDate: string;
      recordText?: string;
      recordPhotos: string[];
      recordVideos: string[];
    }
  | {
      mode: "status";
      clientMutationId: string;
      itemIds: string[];
      expectedItems: MaintenanceStockExpectedSnapshot[];
      /** targetStatus 兼容旧客户端；新界面独立修改健康或开口。 */
      targetStatus?: StockStatus;
      healthStatus?: "healthy" | "sick";
      feeding?: boolean;
      feedingType?: string;
      diseaseNote?: string;
    }
  | {
      mode: "loss";
      clientMutationId: string;
      stockItemId?: string;
      itemIds?: string[];
      expectedItems: MaintenanceStockExpectedSnapshot[];
      lossDate: string;
      lossReason?: string;
      lossProof: string[];
    };

export type DailyLog = {
  id: string;
  /** 隐藏时，该日志同步到单鱼的维护记录也不对外展示。 */
  publicHidden?: boolean;
  siteId?: string;
  /** 本地记录时间，精确到秒；兼容历史 YYYY-MM-DD 日期值。 */
  date: string;
  tankGroupId?: string;
  /** 所有缸位维护归整个缸组；subTank 仅兼容迁移前数据。 */
  scope?: "group" | "subTank";
  /** 历史字段，升级后只保留为原登记位置。 */
  subTankId?: string;
  /** 兼容旧记录的原登记位置，不代表独立水体。 */
  recordedFromSubTankId?: string;
  /** 旧房间记录的一对多历史关联；原记录不复制，不代表新测量。 */
  inheritedTankGroupIds?: string[];
  scopeMigration?: { id: string; originalTankGroupId: string; originalSubTankId?: string; originalScope?: string; verifiedHistoricalLocation?: { subTankId: string; tankGroupId: string; evidence: string } };
  action: string;
  operator: string;
  notes: string;
  photos?: string[];
  videos?: string[];
  /** 首次记录人，由服务端写入；编辑日志不改变归属。 */
  createdBy?: string;
  /** 已同步到哪些鱼的个体历史，避免后续移缸后旧日志跟着新鱼走。 */
  syncedStockItemIds?: string[];
  syncedAt?: string;
};

export type WaterQualityParameterSetting = {
  id: string;
  name: string;
  unit: string;
  /** 小数点后保留位数，范围 0-4。 */
  precision: number;
  /** 测试方法选填；不配置时不预置试剂或仪器。 */
  testMethods: string[];
};

export const DEFAULT_WATER_QUALITY_PARAMETERS: WaterQualityParameterSetting[] = [
  { id: "salinity", name: "盐度", unit: "ppt", precision: 1, testMethods: [] },
  { id: "temperature", name: "温度", unit: "°C", precision: 1, testMethods: [] },
  { id: "ph", name: "pH", unit: "pH", precision: 2, testMethods: [] },
  { id: "dissolved-oxygen", name: "溶解氧", unit: "mg/L", precision: 1, testMethods: [] },
  { id: "orp", name: "ORP", unit: "mV", precision: 0, testMethods: [] },
  { id: "ammonia", name: "氨氮", unit: "PPM", precision: 3, testMethods: [] },
  { id: "nitrite", name: "亚硝酸盐", unit: "mg/L", precision: 3, testMethods: [] },
  { id: "nitrate", name: "硝酸盐", unit: "mg/L", precision: 1, testMethods: [] },
  { id: "calcium", name: "钙", unit: "mg/L", precision: 0, testMethods: [] },
  { id: "magnesium", name: "镁", unit: "mg/L", precision: 0, testMethods: [] },
  { id: "alkalinity", name: "KH", unit: "dKH", precision: 1, testMethods: [] },
  { id: "phosphate", name: "磷酸盐", unit: "mg/L", precision: 3, testMethods: [] },
];

export const DEFAULT_FISH_WATER_QUALITY_PARAMETER_IDS = [
  "temperature",
  "salinity",
  "ph",
  "ammonia",
  "nitrite",
  "nitrate",
] as const;

export type WaterQualityMeasurement = {
  parameterId: string;
  value: number;
  /** 保存时固化配置快照，避免以后改名、单位或精度影响历史记录。 */
  parameterName: string;
  unit: string;
  precision: number;
  testMethod?: string;
};

export type WaterQualityRecord = {
  id: string;
  siteId?: string;
  measuredAt: string;
  tankGroupId: string;
  scope?: "group";
  /** 历史字段，仅表示原登记位置；所有水质记录均属于缸组水体。 */
  subTankId?: string;
  recordedFromSubTankId?: string;
  inheritedTankGroupIds?: string[];
  scopeMigration?: { id: string; originalTankGroupId: string; originalSubTankId?: string; originalScope?: string; verifiedHistoricalLocation?: { subTankId: string; tankGroupId: string; evidence: string } };
  values: WaterQualityMeasurement[];
  operator: string;
  notes: string;
  photos?: string[];
  videos?: string[];
  createdBy?: string;
};

export type WaterQualityRecordSaveChange = { record?: WaterQualityRecord; deleteId?: string; createOnly?: boolean };

/** Save responses may contain a partial site history. Only the requested record
 * is authoritative; replacing a whole array can erase another loaded scope. */
export function mergeWaterQualityRecordSave(current: WaterQualityRecord[], result: {
  changedRecord?: WaterQualityRecord; deletedRecordId?: string; waterQualityRecords?: WaterQualityRecord[];
}, change: WaterQualityRecordSaveChange): WaterQualityRecord[] {
  const targetId = change.deleteId || change.record?.id;
  if (!targetId) return current;
  if (change.deleteId) {
    if (result.deletedRecordId === targetId || Array.isArray(result.waterQualityRecords) && !result.waterQualityRecords.some(record => record.id === targetId)) {
      return current.filter(record => record.id !== targetId);
    }
    return current;
  }
  const saved = result.changedRecord?.id === targetId ? result.changedRecord
    : result.waterQualityRecords?.find(record => record.id === targetId);
  return saved ? [saved, ...current.filter(record => record.id !== targetId)] : current;
}

export type WaterQualityTankGroupAssignment = {
  groupId: string;
  parameterIds: string[];
};

export type InventoryCheck = {
  id: string;
  siteId?: string;
  date: string;
  subTankId: string;
  systemCount: number;
  actualCount: number;
  diff: number;
  operator: string;
  notes: string;
};

export type InventoryAdjustmentLine = {
  id: string;
  subTankId: string;
  productId: string;
  batchId: string;
  direction: "add" | "remove";
  quantity: number;
};

export type InventoryAdjustmentAddition = {
  id: string;
  subTankId: string;
  productId: string;
  batchId: string;
  quantity: number;
  status: StockStatus;
  inDate: string;
  basePrice: number;
  priceMode?: StockPriceMode;
  priceOverridden?: boolean;
  code?: string;
  notes?: string;
};

export type InventoryAdjustmentDraft = {
  version?: string;
  id: string;
  siteId: string;
  /** 精确记录待减少的库存，避免按数量自动选择错误个体。 */
  removeStockIds: string[];
  additions: InventoryAdjustmentAddition[];
  activeSubTankId?: string;
  /** 兼容旧版盘库草稿；新版保存后不再写入。 */
  lines?: InventoryAdjustmentLine[];
  notes: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  createdByName?: string;
};

export type StockChangeRequest = {
  upsert?: StockItem[];
  deleteIds?: string[];
  /** Snapshot CAS: every requested ID must keep the operation and before value
   * that the user actually reviewed. The server rejects stale forms instead of
   * silently overwriting maintenance or another user's change. */
  expectedOperations: Record<string, "create" | "update" | "delete">;
  expectedBefore: Record<string, StockItem>;
  adjustmentContext?: {
    kind: "inventory_adjustment";
    draftId?: string;
    draftVersion?: string;
    siteId?: string;
    removeStockIds?: string[];
    additionStockIds?: string[];
    lines?: InventoryAdjustmentLine[];
  };
  confirmDuplicate?: boolean;
};

export type StockChangeResult = {
  ok: boolean;
  error?: string;
  pendingApproval?: boolean;
  approvalRequestId?: string;
  message?: string;
  duplicateConfirmationRequired?: boolean;
  duplicate?: {
    requestId?: string;
    createdAt?: string;
    status?: string;
    title?: string;
  };
};

export type LossReasonSaveChange = {
  recordId: string;
  reason: string;
  expectedReason: string;
};

export type StockLossRecord = {
  id: string;
  siteId?: string;
  stockItemId: string;
  date: string;
  reason: string;
  proofPhotos: string[];
  operator: string;
  createdAt?: string;
  sourceBioRecordId?: string;
  reasonUpdatedBy?: string;
  reasonUpdatedAt?: string;
  fishCode?: string;
  productName?: string;
  bucketNo?: string;
  /** 损耗发生时的缸位快照，避免后续移缸/删缸后记录显示为未知。 */
  subTankId?: string;
  tankGroupId?: string;
  tankGroupName?: string;
  subTankName?: string;
  tankLocation?: string;
  tankName?: string;
};

export type OrderStatus = "pending" | "confirmed" | "shipped" | "completed" | "cancelled" | "damaged";
export const ORDER_SOURCE_OPTIONS = ["平台下单", "闲鱼平台", "微拍堂平台", "私域线上", "线下", "批发"] as const;
export type OrderSource = typeof ORDER_SOURCE_OPTIONS[number];

/** 逐鱼记录的 Care 备忘，不参与订单金额或履约计算。 */
export type OrderCare = {
  fee?: number | null;
  expiresOn?: string;
  replacementFees?: (number | null)[];
  used?: number | null;
  note?: string;
};

export type OrderItem = {
  care?: OrderCare;
  stockItemId: string;
  /** 成交时的缸位场地和补发前原鱼。均由服务端保存。 */
  saleSiteId?: string;
  saleStockItemId?: string;
  /** 下单时固化的鱼只编码，库存记录删除后仍用于订单检索。 */
  fishCode?: string;
  productId: string;
  price: number;
  /** 下单时固化的商品最低回厂价。 */
  minReturnPrice?: number;
  /** 下单时为疾病状态，可不受最低回厂价限制；保留原最低回厂价用于历史价格追溯。 */
  minReturnPriceExempt?: boolean;
  minReturnPriceExemptReason?: "sick";
  /** 旧字段兼容：历史版本曾用百分比计算销售提成。 */
  commissionRate?: number;
  plannedShipDate?: string;
  /** 库存记录删除后保留订单商品快照，避免丢失订单和收款历史。 */
  inventoryRemovedAt?: string;
  inventoryRemovedBy?: string;
};

export type PaymentType = "deposit" | "balance" | "shipping_fee" | "refund" | "other";

export const PAYMENT_CHANNEL_OPTIONS = [
  { value: "wechat", label: "微信" },
  { value: "alipay", label: "支付宝" },
  { value: "douyin", label: "抖音" },
  { value: "xianyu", label: "闲鱼" },
  { value: "weipaitang", label: "微拍堂" },
  { value: "bank", label: "银行卡" },
  { value: "cash", label: "现金" },
] as const;
export type PaymentChannel = typeof PAYMENT_CHANNEL_OPTIONS[number]["value"];
export type PaymentMethodSetting = {
  id: string;
  name: string;
  channel: PaymentChannel;
  account: string;
  enabled: boolean;
};
export type ShippingCarrierSetting = {
  id: string;
  name: string;
  enabled: boolean;
};
export const DEFAULT_SHIPPING_CARRIER_SETTINGS: ShippingCarrierSetting[] = [
  { id: "carrier-high-speed-rail", name: "高铁", enabled: true },
  { id: "carrier-sf", name: "顺丰", enabled: true },
  { id: "carrier-jd", name: "京东", enabled: true },
];
export const DEFAULT_PAYMENT_METHOD_SETTINGS: PaymentMethodSetting[] = [
  { id: "pm-wechat", name: "微信", channel: "wechat", account: "", enabled: false },
  { id: "pm-alipay", name: "支付宝", channel: "alipay", account: "", enabled: false },
  { id: "pm-douyin", name: "抖音", channel: "douyin", account: "抖店账户", enabled: true },
  { id: "pm-xianyu", name: "闲鱼", channel: "xianyu", account: "闲鱼账户", enabled: true },
  { id: "pm-weipaitang", name: "微拍堂", channel: "weipaitang", account: "微拍堂账户", enabled: true },
  { id: "pm-bank", name: "银行卡", channel: "bank", account: "", enabled: false },
  { id: "pm-cash", name: "现金", channel: "cash", account: "现金", enabled: true },
];
export type PaymentVerificationStatus = "pending" | "verified";
export type PaymentRecordSource = "order" | "finance" | "platform" | "statement" | "stored_value";
export type RefundMethod = "platform" | "account";

export function paymentChannelLabel(channel?: string): string {
  if (channel === "stored_value") return "储值抵扣";
  return PAYMENT_CHANNEL_OPTIONS.find((option) => option.value === channel)?.label ?? String(channel || "未登记");
}

/** Historical payment records predate verification states and remain verified. */
export function isPaymentVerified(payment?: Pick<PaymentRecord, "verificationStatus"> | null): boolean {
  return payment?.verificationStatus !== "pending";
}

export type PaymentRecord = {
  id: string;
  time: string;       // ISO datetime "2026-04-22T10:30"
  type: PaymentType;
  amount: number;     // always positive; "refund" type = outflow
  /** 本笔收款中明确归属于运费的金额，新结算订单由服务端核定。 */
  shippingAmount?: number;
  /** 运费退差额独立于商品退款和物流报损。 */
  refundCategory?: "shipping_fee";
  paymentMethodId?: string;
  paymentMethodName?: string;
  /** 仅由储值审批生成，不作为普通收款或退款渠道。 */
  channel?: PaymentChannel | "stored_value";
  storedValueRequestId?: string;
  account?: string;
  externalTransactionNo?: string;
  /** 导入收款账单的原始流水记录，用于防止重复认领和核销。 */
  statementId?: string;
  /** 经财务核验的付款图片申报，原收款记录不可直接改写。 */
  paymentProofClaimId?: string;
  /** 账单与订单的关联方式。 */
  matchMethod?: "auto" | "owner" | "finance";
  /** 退款流水关联前的原记录，用于解除关联时恢复退款申请。 */
  statementOriginal?: {
    time?: string;
    externalTransactionNo?: string;
    recordSource?: PaymentRecordSource;
    notes?: string;
  };
  verificationStatus?: PaymentVerificationStatus;
  recordSource?: PaymentRecordSource;
  refundMethod?: RefundMethod;
  /** 初次退款登记时的业务阶段和时间，财务核销及流水关联不改写。 */
  refundStage?: "before_shipment" | "after_shipment";
  refundOccurredAt?: string;
  refundShipmentId?: string;
  refundItems?: { stockItemId: string; productId: string; fishCode: string; salePrice: number }[];
  recordedBy?: string;
  verifiedAt?: string;
  verifiedBy?: string;
  proof: string[];    // base64 dataURL images
  notes: string;
};

export type CreditSaleApproval = {
  /** 管理员或订单负责人同意在未核销情况下先行发货的金额。 */
  amount: number;
  confirmedAt: string;
  confirmedBy: string;
  confirmedByName?: string;
  note?: string;
  requestId?: string;
  requestedBy?: string;
  requestedByName?: string;
  approverUsernames?: string[];
};

export type OrderOwnerAssignment = {
  requestId: string;
  version?: number;
  status: "pending" | "accepted" | "rejected" | "cancelled";
  fromPersonnelId: string;
  fromName: string;
  toPersonnelId: string;
  toUsername: string;
  toName: string;
  requestedBy: string;
  requestedByPersonnelId: string;
  requestedByName: string;
  requestedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  note?: string;
};

/** Immutable snapshots. Items here are historical and never count toward inventory or totals. */
export type OrderItemHistory = {
  id: string;
  kind: "return" | "remove" | "cancel_outbound";
  time: string;
  items: Array<{
    stockItemId?: string;
    productId?: string;
    name: string;
    fishCode?: string;
    price?: number;
    size?: string;
  }>;
  itemCount?: number;
  source?: "archive" | "log" | "stock" | "audit" | "order";
  /** Amount registered at the time of return, not confirmation of a disbursement. */
  refundAmount?: number;
};

export type Order = {
  id: string;
  siteId?: string;
  orderNo: string;
  orderItemHistory?: OrderItemHistory[];
  createdAt?: string;
  /** 订单完成时由服务器写入，用于新版自动积分。 */
  loyaltyCompletedAt?: string;
  /** 分步下单、独立收银流程；历史订单未设置。 */
  orderFormSchemaVersion?: 4;
  /** 下单原成交金额；旧单首次变更前留存当前原值，后续退款单列。 */
  salesAmountSnapshot?: { amount: number; capturedAt: string; source: "created" | "legacy" };
  /** 当前成交额：正常加鱼/改价更新，售后退款单独统计。 */
  salesAmountCurrent?: {
    amount: number; revision: number; updatedAt: string;
    source: "created" | "legacy" | "order_edit" | "historical_repair";
    legacy: boolean;
    itemPrices: Array<{ stockItemId: string; price: number; saleSiteId?: string }>;
  };
  salesAmountRevisions?: Array<{
    revision: number; source: "order_edit" | "historical_repair"; changedAt: string; operator: string;
    beforeAmount: number; afterAmount: number; delta: number; reason?: string; evidence?: unknown;
    itemChanges?: Array<{ stockItemId: string; change: string; beforePrice: number | null; afterPrice: number | null; delta: number }>;
    feeChanges?: Array<{ field: string; beforeAmount: number; afterAmount: number; delta: number }>;
    unclampedDelta?: number;
  }>;
  salesAmountReview?: { status: "pending" | "resolved"; reason: string; checkedAt: string; evidenceHash?: string; resolvedAt?: string };
  customerId: string;
  date: string;
  source?: OrderSource | string;
  /** 闲鱼、抖音、微拍堂等第三方平台的订单编号。 */
  platformOrderNo?: string;
  /** 抖店对账兼容字段，仅抖音订单使用。 */
  douyinOrderNo?: string;
  /** 订单选择的付款方式；实际到账由财务核销。 */
  paymentChannel?: PaymentChannel;
  /** 创建订单时使用的付款方式配置及名称快照。 */
  paymentMethodId?: string;
  paymentMethodName?: string;
  /** 创建订单时使用的后台收款账户快照。 */
  paymentAccount?: string;
  /** 历史兼容字段；外部交易标识由财务流水维护。 */
  paymentReference?: string;
  shippingAddress?: string;
  plannedShipDate?: string;
  /** 下单时计划使用的快递公司，出库时仍可调整。 */
  plannedCarrier?: string;
  /** Stable personnel reference for the order owner. `contactPerson` remains the saved display-name snapshot. */
  contactPersonnelId?: string;
  contactPerson?: string;
  /** 负责人转交由接收账号本人确认；确认前 contactPersonnelId 仍为当前有效负责人。 */
  ownerAssignment?: OrderOwnerAssignment | null;
  items: OrderItem[];
  /** 物流订单的运费承担方式；历史订单未设置时按寄付处理。 */
  shippingFeeMode?: ShippingFeeMode;
  /** 未设置为历史计费规则；新寄付订单明确约定运费结算时点。 */
  shippingSettlementTiming?: ShippingSettlementTiming;
  /** 新结算流程标记，切换包邮/到付时保留，历史订单不自动迁移。 */
  shippingSettlementVersion?: 1;
  shippingFee: number;
  packagingFee: number;
  /** 合计优惠，已包含后端核定的抵扣券。 */
  discount: number;
  voucher?: { id: string; amount: number };
  status: OrderStatus;
  notes: string;
  /** 历史获新标记，仅供追溯，不作为新规则提成依据。 */
  isAcquisitionOrder?: boolean;
  /** 新客首单提成审批：仅由专用服务端审批接口写入。 */
  newCustomerApproval?: NewCustomerApprovalRecord | null;
  /** 获新标记最近一次修改的服务端审计信息。 */
  acquisitionOrderUpdatedAt?: string;
  acquisitionOrderUpdatedBy?: string;
  acquisitionOrderUpdatedByName?: string;
  /** 批发订单不计提成，不改变客户类型、金额或履约流程。 */
  isWholesaleOrder?: boolean;
  wholesaleOrderUpdatedAt?: string;
  wholesaleOrderUpdatedBy?: string;
  wholesaleOrderUpdatedByName?: string;
  /** 已停用的历史提成配置；新规则由服务端固定费率计算。 */
  commissionRate?: number;
  /** 管理员或订单负责人审批的赊销额度；订单金额、渠道或负责人变化后由服务端清除。 */
  creditSaleApproval?: CreditSaleApproval;
  payments: PaymentRecord[];
  /** 负责人付款图片申报；财务核验通过前不计入已确认到账。 */
  paymentClaims?: import("./utils/orderPaymentProof").PaymentProofClaim[];
};

export type ShippingFeeMode = "collect" | "prepaid" | "free";
export type ShippingSettlementTiming = "before_shipping" | "after_shipping";

export type ShipmentStatus = "preparing" | "outbound" | "shipped" | "delivered" | "damaged";

export type ShipmentDamageReplacement = {
  originalStockItemId: string;
  replacementStockItemId: string;
  originalFishCode?: string;
  replacementFishCode?: string;
  originalProductId?: string;
  replacementProductId?: string;
  originalProductName?: string;
  replacementProductName?: string;
  originalTankName?: string;
  replacementTankName?: string;
  /** 补发时补发鱼的有效售价，不随商品后续调价变化。 */
  replacementSalePrice?: number;
};

export type ShipmentFulfillmentCorrection = {
  version: number;
  shippingTimeStatus: "known" | "unknown";
  actualShippedAt?: string;
  receiptStatus: "received" | "not_received" | "unknown";
  actualDeliveredAt?: string;
  reason: string;
  updatedAt: string;
  operator: string;
  operatorName: string;
};

export type ShipmentFulfillmentCorrectionHistory = {
  id: string;
  time: string;
  from: ShipmentFulfillmentCorrection | null;
  to: ShipmentFulfillmentCorrection;
  operator: string;
  operatorName: string;
  reason: string;
};

export type Shipment = {
  transferDispatch?: import("./utils/orderOutbound").OutboundTransferDispatch;
  id: string;
  siteId?: string;
  orderId: string;
  /** 点击出库保存时的操作时间，精确到分钟。 */
  createdAt?: string;
  outboundDate?: string;
  shippedAt?: string;
  deliveredAt?: string;
  /** 实际履约核对独立保存，历史流程状态及原登记日期保留。 */
  fulfillmentCorrection?: ShipmentFulfillmentCorrection;
  fulfillmentCorrectionHistory?: ShipmentFulfillmentCorrectionHistory[];
  shipDate: string;
  carrier: string;
  trackingNo: string;
  status: ShipmentStatus;
  notes: string;
  shipMethod?: "express" | "pickup";
  actualShippingFee?: number;
  /** 明确补录时间；有此标记的 0 元表示已确认免运费，而非待补录。 */
  actualShippingFeeRecordedAt?: string;
  itemStockIds?: string[]; // stock item IDs included in this shipment
  damageResolution?: "refund" | "reship";
  /** 物流报损的登记时间。 */
  damagedAt?: string;
  /** 报损补发时的原鱼与补发鱼对应关系及业务快照。 */
  damageReplacements?: ShipmentDamageReplacement[];
  /** 逐次报损/补发事件；历史缺少售价的事件不补造金额。 */
  damageEvents?: {
    id: string;
    time: string;
    resolution: "refund" | "reship";
    replacements: ShipmentDamageReplacement[];
    replacementSaleAmount?: number;
    legacy?: boolean;
  }[];
  /** 物流报损退款实际涉及的鱼，可小于本发货单商品数。 */
  damageItemStockIds?: string[];
  /** 报损业务金额快照：退款为应收调减额，补发为原商品售价。 */
  damageAmount?: number;
  /** 物流报损造成的应收调整金额，和资金记录里的退款金额对应。 */
  damageRefundAmount?: number;
  /** 物流报损凭证，不代表已经实际退款。 */
  damageProof?: string[];
  /** 出库后、真正发货前上传的打包凭证。 */
  packingProof?: string[];
  /** 自提时在打包前拍摄的鱼只视频。 */
  packingVideos?: string[];
  packingWorkflowVersion?: 1;
  pickingSlip?: ShipmentPickingSlip;
  packingProofUpdatedAt?: string;
  packingProofUpdatedBy?: string;
  packingProofUpdatedByName?: string;
};

export type CustomerSource = "抖音" | "微信" | "线下" | "鱼友介绍";
export type CustomerType = "" | "B" | "C";

export type Customer = {
  id: string;
  name: string;
  customerType?: CustomerType;
  addedDate: string;
  phone: string;
  wechat: string;
  douyin: string;
  source: string;
  address: string;
  notes: string;
};

export type PersonnelProfileAttachmentKind =
  | "id_card_front"
  | "id_card_back"
  | "education_proof";

export type PersonnelProfileAttachment = {
  id: string;
  kind: PersonnelProfileAttachmentKind;
  originalName?: string;
  mime?: string;
  size?: number;
  uploadedAt?: string;
};

export type PersonnelEducationLevel =
  | "high_school_or_below"
  | "college"
  | "bachelor"
  | "master"
  | "doctorate";

export type PersonnelSelfProfileForm = {
  name: string;
  gender: "" | "male" | "female" | "other";
  nativePlace: string;
  birthMonth: string;
  educationLevel: "" | PersonnelEducationLevel;
  idCardNo: string;
  idCardFrontAttachment: PersonnelProfileAttachment | null;
  idCardBackAttachment: PersonnelProfileAttachment | null;
  educationProofAttachment: PersonnelProfileAttachment | null;
  phone: string;
  email: string;
  wechat: string;
  address: string;
  bankAccountName: string;
  bankAccountNo: string;
  bankName: string;
};

export type PersonnelEmploymentSummary = {
  personnelNo?: string;
  department?: string;
  role?: string;
  hireDate?: string;
  siteIds?: string[];
  employmentStatus?: "active" | "resigned";
};

export type PersonnelAccountSummary = {
  personnelId?: string;
  username?: string;
  accountEnabled?: boolean;
  accessRole?: Role;
};

export type PersonnelProfileRequestStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "superseded"
  | "cancelled";

export type PersonnelProfileRequest = {
  id: string;
  status: PersonnelProfileRequestStatus;
  createdAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  resolutionNote?: string;
  changedFields?: string[];
};

export type PersonnelSelfProfile = PersonnelSelfProfileForm & {
  personnelNo?: string;
  employment: PersonnelEmploymentSummary;
  account: PersonnelAccountSummary;
  profileRevision: string;
  missingFields?: string[];
};

export type Personnel = {
  inventoryOnly?: boolean;
  id: string;
  personnelNo?: string;
  name: string;
  username: string;
  password: string;
  accountEnabled?: boolean;
  accessRole: Role;
  visibleSiteIds?: string[];
  permissions?: PermissionSet;
  employmentStatus?: "active" | "resigned";
  resignedAt?: string;
  gender?: "" | "male" | "female" | "other";
  nativePlace?: string;
  birthMonth?: string;
  educationLevel?: "" | PersonnelEducationLevel;
  /** 仅由受保护的人员敏感档案接口按需填充，普通人员列表不得携带。 */
  idCardFrontAttachment?: PersonnelProfileAttachment | null;
  /** 仅由受保护的人员敏感档案接口按需填充，普通人员列表不得携带。 */
  idCardBackAttachment?: PersonnelProfileAttachment | null;
  /** 仅由受保护的人员敏感档案接口按需填充，普通人员列表不得携带。 */
  educationProofAttachment?: PersonnelProfileAttachment | null;
  profileComplete?: boolean;
  missingProfileFields?: string[];
  birthDate?: string;
  department?: string;
  role: string;
  hireDate?: string;
  siteIds?: string[];
  phone: string;
  email?: string;
  wechat?: string;
  address?: string;
  emergencyContact?: string;
  emergencyPhone?: string;
  idCardNo?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
  bankName?: string;
  /** 编辑敏感档案时由服务端签发的并发版本，只在当前编辑会话中使用。 */
  sensitiveRevision?: string;
  notes: string;
};

export function isPersonnelResigned(person?: Pick<Personnel, "employmentStatus" | "resignedAt"> | null): boolean {
  return person?.employmentStatus === "resigned" || Boolean(person?.resignedAt);
}

export function hasPersonnelAccount(person?: Pick<Personnel, "username"> | null): boolean {
  return Boolean(String(person?.username ?? "").trim());
}

export function isPersonnelAccountEnabled(
  person?: Pick<Personnel, "username" | "accountEnabled" | "employmentStatus" | "resignedAt"> | null
): boolean {
  return hasPersonnelAccount(person) && person?.accountEnabled !== false && !isPersonnelResigned(person);
}

export type OperationLog = {
  id: string;
  time: string;
  operator: string;
  module: string;
  action: string;
  detail: string;
  /** Bounded server-owned maintenance idempotency metadata; never a full delta. */
  clientMutationId?: string;
  mutationDigest?: string;
  maintenanceDeltaIds?: {
    stockUpdateIds: string[];
    batchUpdateIds: string[];
    bioRecordUpdateIds: string[];
    lossRecordUpdateIds: string[];
  };
};

export type Site = {
  id: string;
  name: string;
};

export const DEFAULT_FISH_LIST_FOOTER_TEXT = `【包装费运费规则】
江浙沪皖满三件包邮
包装费统一 15 元
满 500 免包装费，满 1000 包邮

【一般生物收货、报损规则】
亲爱的顾客，感谢您的支持，下单即默认同意以下报损规则，请知悉！
【快递说明】本工作室会根据默认要求进行打包，包装费统一 15 元。若有更高规格运输需求，请提前联系，我们会加收一部分打包费。可以陆运次日达的发顺丰标快，其他地区发顺丰特快，运费实发实收。
【报损规则】一、运输包损承诺：我们承诺在揽收至签收≤36 小时内的运输安全。超出此时限或到店自提离店后，不再承担包损责任。
二、收货验收要求：签收后请立即录制开箱视频。从未拆封外箱开始连续拍摄，不得中断，清晰展示完整面单、密封袋完好性和生物实际状态。如需报损或到货状态不好，请在签收 5 小时内向客服提交视频，逾期不受理。
三、赔付标准：运输时长≤24 小时赔付 100% 货值；运输时长 24-48 小时赔付 50% 货值；运输时长≥48 小时不予赔付。死亡确认需提供鱼类剪尾视频或珊瑚开水浇灌视频。
四、特别说明：仅赔付生物货值，不含运费及包装费；仅支持退款，不支持退货。轻微运输损伤属正常现象，不在赔付范围。活动赠品及标注“不包损”商品不参与报损。
温馨提示：收到活体后请尽快过温过水，妥善安置。我们与您的共同目标是让每一个生物安全到家，感谢您的理解与配合！
【挑鱼规则】挑鱼需要额外增加费用，费用高低根据品种有所不同，详情咨询客服。`;

export type SystemSettings = {
  fishListFooterText: string;
  /** 已停用的历史配置，不参与 2026 年 10 月起的新提成规则。 */
  financeDefaultCommissionRate?: number;
  /** 后台配置的可用付款方式及默认收款账户。 */
  paymentMethods?: PaymentMethodSetting[];
  /** 后台配置的发货承运方；发货时只能选择启用项。 */
  shippingCarriers?: ShippingCarrierSetting[];
  /** 新建订单统一使用的包装费，订单创建后保留当时的金额快照。 */
  orderPackagingFee?: number;
  /** 后台统一维护的水质参数名称、单位和显示精度。 */
  waterQualityParameters?: WaterQualityParameterSetting[];
};

export const DEFAULT_ORDER_PACKAGING_FEE = 15;

export function configuredOrderPackagingFee(settings?: SystemSettings | null): number {
  const value = Number(settings?.orderPackagingFee ?? DEFAULT_ORDER_PACKAGING_FEE);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_ORDER_PACKAGING_FEE;
  return Number(value.toFixed(2));
}

export function normalizeShippingCarrierSettings(settings?: SystemSettings | null): ShippingCarrierSetting[] {
  const source = Array.isArray(settings?.shippingCarriers)
    ? settings.shippingCarriers
    : DEFAULT_SHIPPING_CARRIER_SETTINGS;
  const usedIds = new Set<string>();
  return source.flatMap((carrier, index) => {
    const name = String(carrier?.name ?? "").trim();
    if (!name) return [];
    const fallbackId = `carrier-${index + 1}`;
    let id = String(carrier?.id ?? "").trim() || fallbackId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${fallbackId}-${suffix++}`;
    usedIds.add(id);
    return [{ id, name, enabled: carrier?.enabled === true }];
  });
}

export function configuredShippingCarriers(settings?: SystemSettings | null): ShippingCarrierSetting[] {
  return normalizeShippingCarrierSettings(settings).filter((carrier) => carrier.enabled);
}

export function normalizeWaterQualityParameters(settings?: SystemSettings | null): WaterQualityParameterSetting[] {
  const source = Array.isArray(settings?.waterQualityParameters)
    ? settings.waterQualityParameters
    : DEFAULT_WATER_QUALITY_PARAMETERS;
  const usedIds = new Set<string>();
  return source.flatMap((parameter, index) => {
    const name = String(parameter?.name ?? "").trim();
    const unit = String(parameter?.unit ?? "").trim();
    let id = String(parameter?.id ?? "").trim() || `water-parameter-${index + 1}`;
    let suffix = 2;
    while (usedIds.has(id)) id = `${id}-${suffix++}`;
    if (!name || !unit) return [];
    usedIds.add(id);
    return [{
      id,
      name,
      unit,
      precision: Math.max(0, Math.min(4, Math.trunc(Number(parameter?.precision ?? 0)))),
      testMethods: [...new Set((Array.isArray(parameter?.testMethods) ? parameter.testMethods : []).map(method => String(method).trim()).filter(Boolean))],
    }];
  });
}

export function waterQualityTestMethodsError(methods: string[]): string {
  const names = methods.map(method => method.trim()).filter(Boolean);
  if (names.length > 20) return "测试方法最多设置20项";
  if (names.some(method => method.length > 80)) return "每个测试方法不能超过80字";
  if (new Set(names.map(method => method.toLocaleLowerCase("zh-CN"))).size !== names.length) return "测试方法不能重复（不区分大小写）";
  return "";
}

export function waterQualityParameterIdsForGroup(
  group: Pick<TankGroup, "waterQualityParameterIds"> | null | undefined,
  parameters: WaterQualityParameterSetting[]
): string[] {
  const validIds = new Set(parameters.map((parameter) => parameter.id));
  const source = Array.isArray(group?.waterQualityParameterIds)
    ? group.waterQualityParameterIds
    : DEFAULT_FISH_WATER_QUALITY_PARAMETER_IDS;
  return [...new Set(source.map(String))].filter((id) => validIds.has(id));
}

export function normalizePaymentMethodSettings(settings?: SystemSettings | null): PaymentMethodSetting[] {
  if (!Array.isArray(settings?.paymentMethods)) {
    return DEFAULT_PAYMENT_METHOD_SETTINGS.map((method) => ({ ...method }));
  }
  const usedIds = new Set<string>();
  const normalized = settings.paymentMethods.flatMap((item) => {
    const channel = PAYMENT_CHANNEL_OPTIONS.find((option) => option.value === item?.channel)?.value;
    if (!channel) return [];
    const fallbackId = `pm-${channel}`;
    let id = String(item?.id ?? "").trim() || fallbackId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${fallbackId}-${suffix++}`;
    usedIds.add(id);
    return [{
      id,
      name: String(item?.name ?? "").trim() || paymentChannelLabel(channel),
      channel,
      account: String(item?.account ?? "").trim(),
      enabled: item?.enabled === true,
    }];
  });
  const requiredPlatformDefaults = DEFAULT_PAYMENT_METHOD_SETTINGS.filter((method) =>
    method.channel === "xianyu" || method.channel === "weipaitang"
  );
  for (const fallback of requiredPlatformDefaults) {
    if (normalized.some((method) => method.channel === fallback.channel)) continue;
    let id = fallback.id;
    let suffix = 2;
    while (usedIds.has(id)) id = `${fallback.id}-${suffix++}`;
    usedIds.add(id);
    normalized.push({ ...fallback, id });
  }
  return normalized;
}

export function configuredPaymentMethods(settings?: SystemSettings | null): PaymentMethodSetting[] {
  return normalizePaymentMethodSettings(settings).filter((method) => method.enabled && method.account.trim());
}

export function configuredPaymentMethod(
  settings: SystemSettings | null | undefined,
  idOrChannel?: string
): PaymentMethodSetting | undefined {
  const selector = String(idOrChannel ?? "").trim();
  const methods = configuredPaymentMethods(settings);
  return methods.find((method) => method.id === selector) ?? methods.find((method) => method.channel === selector);
}

export type Store = {
  user: User;
  /** 服务端生成的只读批次编辑限制，不属于持久化业务状态。 */
  batchEditLocks?: string[];
  /** 服务端在权限裁剪前生成的只读库存履约投影，不属于可持久化业务状态。 */
  inventoryProjection?: {
    outStockIds: string[];
    outDateByStockId?: Record<string, string>;
  };
  systemSettings: SystemSettings;
  sites: Site[];
  personnel: Personnel[];
  operationLogs: OperationLog[];
  species: Species[];
  speciesCategories: string[];
  /** 现有分类均作为小类，通过名称映射到固定的四个商品大类。 */
  speciesCategoryMajorMap: Record<string, SpeciesMajorCategoryKey>;
  /** 小程序公开鱼单的全局隐藏与单商品展示数量规则。 */
  publicCatalogPolicy: PublicCatalogPolicy;
  products: Product[];
  productOrigins: string[];
  tankGroups: TankGroup[];
  batches: PurchaseBatch[];
  stock: StockItem[];
  lossRecords: StockLossRecord[];
  logs: DailyLog[];
  waterQualityRecords: WaterQualityRecord[];
  checks: InventoryCheck[];
  bioRecords: BioRecord[];
  orders: Order[];
  shipments: Shipment[];
  customers: Customer[];
  customerSources: string[];
};

export type StoreContextType = {
  state: Store;
  activeSiteId: string;
  setActiveSiteId: React.Dispatch<React.SetStateAction<string>>;
  setState: React.Dispatch<React.SetStateAction<Store>>;
  savePatch: (patch: Partial<Omit<Store, "user">>) => Promise<boolean>;
  saveProduct: (product: Product, expectedDefaultPrice?: number) => Promise<boolean>;
  deleteProduct: (productId: string) => Promise<ProductDeleteResult>;
  saveStockChange: (change: StockChangeRequest) => Promise<StockChangeResult>;
  saveLossReason: (change: LossReasonSaveChange) => Promise<MaintenanceSaveResult>;
  saveMaintenanceAction: (change: MaintenanceSaveChange) => Promise<MaintenanceSaveResult>;
  saveBioRecordChange: (change: BioRecordSaveChange) => Promise<BioRecordSaveResult>;
  saveOffTankTreatment: (change: OffTankTreatmentChange) => Promise<OffTankTreatmentSaveResult>;
  saveMaintenancePublicVisibility: (change: { kind: "bio" | "daily"; recordId: string; hidden: boolean; expectedHidden: boolean }) => Promise<BioRecordSaveResult>;
  saveTankGroupChange: (change: {
    mode: "upsertGroup" | "deleteGroup" | "upsertSubTank" | "deleteSubTank";
    group?: TankGroup;
    groupId?: string;
    subTank?: SubTank;
    subTankId?: string;
  }) => Promise<boolean>;
  saveDailyLog: (change: { log?: DailyLog; deleteId?: string; createOnly?: boolean }) => Promise<boolean>;
  saveWaterQualitySettings: (change: {
    parameters: WaterQualityParameterSetting[];
    assignments: WaterQualityTankGroupAssignment[];
  }) => Promise<boolean>;
  saveWaterQualityRecord: (change: WaterQualityRecordSaveChange) => Promise<boolean>;
  saveShipmentOutbound: (change: {
    orderId: string;
    selectedItemIds: string[];
    shipMethod: "express" | "pickup";
    carrier?: string;
    shipDate: string;
    actualShippingFee?: number;
    notes?: string;
  }) => Promise<boolean>;
  refreshOrderCashier?: () => Promise<boolean>;
  saveOrderPaymentChange: (change: {
    orderId: string;
    action: "add" | "update" | "delete";
    payment?: PaymentRecord;
    paymentId?: string;
  }) => Promise<boolean>;
  savePersonnelAccount: (personnel: Personnel) => Promise<boolean>;
  resignPersonnelAccount: (id: string) => Promise<boolean>;
  deletePersonnelAccount: (id: string) => Promise<boolean>;
  savePersonnelPermissions: (id: string, permissions: PermissionSet) => Promise<boolean>;
  changePersonnelPassword: (change: { targetId?: string; oldPassword?: string; newPassword: string }) => Promise<boolean>;
  saveStateTransform: (
    transform: (latest: Omit<Store, "user">) => Omit<Store, "user">,
    onCustomerProfileConflict?: (refreshed: boolean) => void,
  ) => Promise<boolean>;
};

export const uid = () => Math.random().toString(36).slice(2, 10);

export const fullPermissions = (): PermissionSet => ({
  species: { create: true, update: true, delete: true },
  products: { create: true, update: true, delete: true },
  tankGroups: { create: true, update: true, delete: true },
  batches: { create: true, update: true, delete: true },
  stockIn: { create: true, update: true, delete: true },
  daily: { create: true, update: true, delete: true },
  lossRecords: { create: true, update: true, delete: true },
  customers: { create: true, update: true, delete: true },
  orders: { create: true, update: true, delete: true },
  finance: { create: true, update: true, delete: true },
  accounts: { create: true, update: true, delete: true },
});

export const emptyPermissions = (): PermissionSet => ({
  species: { create: false, update: false, delete: false },
  products: { create: false, update: false, delete: false },
  tankGroups: { create: false, update: false, delete: false },
  batches: { create: false, update: false, delete: false },
  stockIn: { create: false, update: false, delete: false },
  daily: { create: false, update: false, delete: false },
  lossRecords: { create: false, update: false, delete: false },
  customers: { create: false, update: false, delete: false },
  orders: { create: false, update: false, delete: false },
  finance: { create: false, update: false, delete: false },
  accounts: { create: false, update: false, delete: false },
});

export const initialState: Store = {
  user: null,
  systemSettings: {
    fishListFooterText: DEFAULT_FISH_LIST_FOOTER_TEXT,
    paymentMethods: DEFAULT_PAYMENT_METHOD_SETTINGS.map((method) => ({ ...method })),
    shippingCarriers: DEFAULT_SHIPPING_CARRIER_SETTINGS.map((carrier) => ({ ...carrier })),
    orderPackagingFee: DEFAULT_ORDER_PACKAGING_FEE,
    waterQualityParameters: DEFAULT_WATER_QUALITY_PARAMETERS.map((parameter) => ({ ...parameter })),
  },
  sites: [
    { id: "jiangyin", name: "江阴" },
    { id: "nanjing", name: "南京" },
    { id: "beijing", name: "北京" },
  ],
  personnel: [
    { id: "person-admin", personnelNo: "RY-0001", name: "admin", username: "admin", password: "", accountEnabled: true, accessRole: "admin", permissions: fullPermissions(), employmentStatus: "active", role: "管理员", phone: "", notes: "系统默认管理员账户" },
    { id: "person-staff", personnelNo: "RY-0002", name: "staff", username: "staff", password: "", accountEnabled: true, accessRole: "staff", permissions: fullPermissions(), employmentStatus: "active", role: "店员", phone: "", notes: "系统默认店员账户" },
    { id: "person-a", personnelNo: "RY-0003", name: "店员A", username: "staff-a", password: "", accountEnabled: true, accessRole: "staff", permissions: fullPermissions(), employmentStatus: "active", role: "养护", phone: "", notes: "" },
  ],
  operationLogs: [],
  speciesCategories: [
    "刺尾鱼科", "雀鲷科", "蝴蝶鱼科", "神仙鱼科", "隆头鱼科",
    "鳞鲀科", "炮弹鱼科", "虾虎鱼科", "海马科", "狮子鱼科",
    "石斑鱼科", "笛鲷科", "鲈科",
  ],
  speciesCategoryMajorMap: {
    刺尾鱼科: "marineFish",
    雀鲷科: "marineFish",
    蝴蝶鱼科: "marineFish",
    神仙鱼科: "marineFish",
    隆头鱼科: "marineFish",
    鳞鲀科: "marineFish",
    炮弹鱼科: "marineFish",
    虾虎鱼科: "marineFish",
    海马科: "marineFish",
    狮子鱼科: "marineFish",
    石斑鱼科: "marineFish",
    笛鲷科: "marineFish",
    鲈科: "marineFish",
  },
  publicCatalogPolicy: copyPublicCatalogPolicy(undefined),
  productOrigins: [
    "印尼", "菲律宾", "马来西亚", "斯里兰卡", "夏威夷",
    "澳大利亚", "马尔代夫", "红海", "坦桑尼亚", "巴西",
    "人工繁殖", "国内养殖",
  ],
  customerSources: ["抖音", "微信", "线下", "鱼友介绍"],
  species: [
    { id: "s1", name: "小丑鱼", scientificName: "Amphiprioninae", category: "雀鲷科", commonNames: ["公子小丑", "尼莫"], description: "常见入门海水鱼", imageUrl: "https://images.unsplash.com/photo-1535591273668-578e31182c4f?w=200" },
    { id: "s2", name: "蓝倒吊", scientificName: "Paracanthurus hepatus", category: "刺尾鱼科", commonNames: ["蓝唐王鱼", "多利"], description: "需大缸饲养", imageUrl: "https://images.unsplash.com/photo-1524704654690-b56c05c78a00?w=200" },
    { id: "s3", name: "黄金吊", scientificName: "Zebrasoma flavescens", category: "刺尾鱼科", commonNames: ["黄三角吊"], description: "鲜艳的黄色", imageUrl: "https://images.unsplash.com/photo-1583212292454-1fe6229603b7?w=200" },
  ],
  products: [
    { id: "p1", speciesId: "s1", name: "公子小丑(M)", size: "M", origin: "印尼", imageUrl: "https://images.unsplash.com/photo-1535591273668-578e31182c4f?w=200", defaultPrice: 80, minReturnPrice: 0, commissionRate: 0, notes: "" },
    { id: "p2", speciesId: "s2", name: "蓝倒吊(S)", size: "S", origin: "菲律宾", imageUrl: "https://images.unsplash.com/photo-1524704654690-b56c05c78a00?w=200", defaultPrice: 280, minReturnPrice: 0, commissionRate: 0, notes: "" },
    { id: "p3", speciesId: "s3", name: "黄金吊(M)", size: "M", origin: "夏威夷", imageUrl: "https://images.unsplash.com/photo-1583212292454-1fe6229603b7?w=200", defaultPrice: 350, minReturnPrice: 0, commissionRate: 0, notes: "" },
  ],
  tankGroups: [
    {
      id: "g1",
      siteId: "nanjing",
      name: "A组主缸",
      location: "前厅左侧",
      rows: 2,
      cols: 2,
      waterQualityParameterIds: [...DEFAULT_FISH_WATER_QUALITY_PARAMETER_IDS],
      subTanks: [
        { id: "t1", name: "A-1", row: 0, col: 0 },
        { id: "t2", name: "A-2", row: 0, col: 1 },
        { id: "t3", name: "A-3", row: 1, col: 0 },
        { id: "t4", name: "A-4", row: 1, col: 1 },
      ],
    },
    {
      id: "g2",
      siteId: "nanjing",
      name: "B组隔离缸",
      location: "后厅",
      rows: 1,
      cols: 2,
      waterQualityParameterIds: [...DEFAULT_FISH_WATER_QUALITY_PARAMETER_IDS],
      subTanks: [
        { id: "t5", name: "B-1", row: 0, col: 0 },
        { id: "t6", name: "B-2", row: 0, col: 1 },
      ],
    },
  ],
  batches: [
    { id: "b1", siteId: "nanjing", batchNo: "PO-2026-001", supplier: "海洋之星水族", arrivalDate: "2026-04-10", bioFee: 5200, shippingFee: 600, stockedCount: 3, lossCount: 0, lossProof: [], commissionMultiplier: 100, notes: "首批春季货" },
    { id: "b2", siteId: "nanjing", batchNo: "PO-2026-002", supplier: "蓝海贸易", arrivalDate: "2026-04-20", bioFee: 2800, shippingFee: 400, stockedCount: 3, lossCount: 0, lossProof: [], commissionMultiplier: 100, notes: "" },
  ],
  stock: [
    { id: "i1", siteId: "nanjing", productId: "p1", batchId: "b1", subTankId: "t1", status: "healthy", inDate: "2026-04-11", basePrice: 60, notes: "" },
    { id: "i2", siteId: "nanjing", productId: "p1", batchId: "b1", subTankId: "t1", status: "feeding", inDate: "2026-04-11", basePrice: 60, notes: "已开口" },
    { id: "i3", siteId: "nanjing", productId: "p2", batchId: "b1", subTankId: "t2", status: "sick", inDate: "2026-04-11", basePrice: 220, notes: "白点观察" },
    { id: "i4", siteId: "nanjing", productId: "p3", batchId: "b2", subTankId: "t3", status: "healthy", inDate: "2026-04-21", basePrice: 280, notes: "" },
    { id: "i5", siteId: "nanjing", productId: "p3", batchId: "b2", subTankId: "t3", status: "healthy", sold: true, inDate: "2026-04-21", basePrice: 280, notes: "" },
    { id: "i6", siteId: "nanjing", productId: "p2", batchId: "b2", subTankId: "t5", status: "healthy", inDate: "2026-04-21", basePrice: 220, notes: "" },
  ],
  lossRecords: [],
  logs: [
    { id: "l1", siteId: "nanjing", date: "2026-04-25", subTankId: "t1", action: "投喂", operator: "店员A", notes: "丰年虾" },
    { id: "l2", siteId: "nanjing", date: "2026-04-25", subTankId: "t2", action: "换水", operator: "店员A", notes: "20%" },
  ],
  waterQualityRecords: [],
  checks: [
    { id: "c1", siteId: "nanjing", date: "2026-04-24", subTankId: "t1", systemCount: 2, actualCount: 2, diff: 0, operator: "管理员", notes: "" },
  ],
  bioRecords: [
    { id: "br1", siteId: "nanjing", stockItemId: "i1", date: "2026-04-13", text: "入缸适应良好，开始摄食冰冻丰年虾", photos: [] },
    { id: "br2", siteId: "nanjing", stockItemId: "i1", date: "2026-04-18", text: "与配鱼关系融洽，体色鲜艳，已正常进食颗粒料", photos: [] },
    { id: "br3", siteId: "nanjing", stockItemId: "i3", date: "2026-04-12", text: "发现白点症状，已转移至隔离缸，开始下药治疗", photos: [] },
    { id: "br4", siteId: "nanjing", stockItemId: "i5", date: "2026-04-21", text: "入缸状态良好", photos: [] },
  ],
  orders: [
    {
      id: "o1",
      siteId: "nanjing",
      orderNo: "SO-2026-001",
      customerId: "c1",
      date: "2026-04-22",
      source: "线下",
      plannedShipDate: "2026-04-25",
      contactPerson: "admin",
      items: [{ stockItemId: "i5", productId: "p3", price: 350, minReturnPrice: 0, commissionRate: 0 }],
      shippingFee: 25,
      packagingFee: 15,
      discount: 0,
      status: "shipped",
      notes: "买家要求充氧打包",
      payments: [
        { id: "pay1", time: "2026-04-22T10:00", type: "deposit", amount: 200, proof: [], notes: "微信转账定金" },
        { id: "pay2", time: "2026-04-23T15:30", type: "balance", amount: 190, proof: [], notes: "支付尾款" },
      ],
    },
  ],
  shipments: [
    {
      id: "sh1",
      siteId: "nanjing",
      orderId: "o1",
      shipDate: "2026-04-23",
      carrier: "顺丰速运",
      trackingNo: "SF1234567890",
      status: "shipped",
      notes: "",
      shipMethod: "express",
      actualShippingFee: 25,
      itemStockIds: ["i5"],
    },
  ],
  customers: [
    {
      id: "c1",
      name: "李四",
      customerType: "C",
      addedDate: "2026-04-20",
      phone: "13900139001",
      wechat: "lisi123",
      douyin: "lisi_douyin",
      source: "微信",
      address: "北京市朝阳区",
      notes: "长期客户",
    },
  ],
};

// StoreContext uses initialState as default so components render safely in isolation
export const StoreContext = createContext<StoreContextType>({
  state: initialState,
  activeSiteId: "nanjing",
  setActiveSiteId: () => {},
  setState: () => {},
  savePatch: async () => false,
  saveProduct: async () => false,
  deleteProduct: async () => ({ ok: false, error: "删除商品功能尚未初始化" }),
  saveStockChange: async () => ({ ok: false }),
  saveLossReason: async () => ({ ok: false, error: "损耗原因保存功能尚未初始化" }),
  saveMaintenanceAction: async () => ({ ok: false, error: "维护保存功能尚未初始化" }),
  saveBioRecordChange: async () => ({ ok: false, error: "生物记录保存功能尚未初始化" }),
  saveOffTankTreatment: async () => ({ ok: false, error: "缸外治疗功能尚未初始化" }),
  saveMaintenancePublicVisibility: async () => ({ ok: false, error: "展示设置尚未初始化" }),
  saveTankGroupChange: async () => false,
  saveDailyLog: async () => false,
  saveWaterQualitySettings: async () => false,
  saveWaterQualityRecord: async () => false,
  saveShipmentOutbound: async () => false,
  saveOrderPaymentChange: async () => false,
  savePersonnelAccount: async () => false,
  resignPersonnelAccount: async () => false,
  deletePersonnelAccount: async () => false,
  savePersonnelPermissions: async () => false,
  changePersonnelPassword: async () => false,
  saveStateTransform: async () => false,
});

export const useStore = () => useContext(StoreContext);
