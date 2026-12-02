import type { OperationLog, PurchaseBatch } from "../store";

export type BatchPackingFish = {
  stockItemId: string; receiptId: string; lineId: string; productId: string; productName: string;
  size: string; origin: string; code: string; date: string; entryDisposition: "live" | "stocked" | "arrival_dead";
  retained: boolean; sold: boolean; lost: boolean; subTankId: string; tankLocation: string; boxId: string; boxNo: string;
};
export type BatchPackingSnapshot = {
  ok: true; batch: PurchaseBatch; revision: number; costingRevision: number;
  canAssign: boolean; blockedReason: string;
  boxes: { boxId: string; boxNo: string; weightKg?: number; quantity: number }[];
  fish: BatchPackingFish[]; summary: { total: number; assigned: number; unassigned: number; deleted: number };
  operationLog?: OperationLog;
};
export type BatchPackingFilter = { query: string; productId: string; location: string; assignment: "all" | "unassigned" | "assigned" };
export function filterPackingFish(fish: BatchPackingFish[], filter: BatchPackingFilter) {
  const query = filter.query.trim().toLocaleLowerCase();
  return fish.filter(row => (!filter.productId || row.productId === filter.productId)
    && (!filter.location || row.tankLocation === filter.location)
    && (filter.assignment === "all" || (filter.assignment === "assigned" ? Boolean(row.boxId) : !row.boxId))
    && (!query || [row.productName, row.size, row.origin, row.code, row.stockItemId, row.tankLocation, row.boxNo, row.date].join(" ").toLocaleLowerCase().includes(query)));
}
export function packingFishStatus(row: BatchPackingFish) {
  return row.entryDisposition === "arrival_dead" ? "到货死亡" : !row.retained ? "原接收记录" : row.lost ? "已损耗" : row.sold ? "已售" : "在库";
}
export function packingSelectionError(snapshot: BatchPackingSnapshot, ids: string[], boxNo: string, unassign = false) {
  if (!snapshot.canAssign) return snapshot.blockedReason || "当前批次不可修改分箱。";
  if (!ids.length) return "请先选中要分箱的具体鱼只。";
  if (ids.length > 500) return "每次最多选择 500 条，请分次处理。";
  const available = new Set(snapshot.fish.map(row => row.stockItemId));
  if (ids.some(id => !available.has(id))) return "鱼只清单已变化，请刷新后重新选择。";
  if (!unassign && (!boxNo.trim() || boxNo.trim().length > 120)) return "请选择或填写箱号，最多 120 字。";
  return "";
}

export function batchUnassignedFishCount(batch: PurchaseBatch) {
  if (batch.receiving?.packingSchemaVersion !== 1) return 0;
  if (batch.receiving.packingSummary) return batch.receiving.packingSummary.unassigned;
  return (batch.receiving.receipts || []).reduce((total, receipt) => total + receipt.entries.reduce((count, entry) => count + [...(entry.stockItemIds || []), ...(entry.lossStockItemIds || [])].filter(id => { const assignment = batch.receiving?.packingAssignments?.[id]; return assignment ? !assignment.boxId : !entry.boxId; }).length, 0), 0);
}
