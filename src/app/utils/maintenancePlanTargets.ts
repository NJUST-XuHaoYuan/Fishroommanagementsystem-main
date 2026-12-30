import type { Store, StockItem, TankGroup } from "../store";
import { getInventoryOutStockIds, isPhysicallyInTank } from "./inventory";
import { matchesSite } from "./sites";

export type PlanTarget = { targetType: "group" | "fish"; tankId: string; stockItemId?: string };
export const GROUP_PLAN_TYPES = ["inspection", "feeding", "water_change", "measurement", "treatment", "other"] as const;
export const FISH_PLAN_TYPES = ["inspection", "treatment", "media", "other"] as const;
export function maintenanceTypeAllowed(targetType: PlanTarget["targetType"], type: string): boolean {
  return (targetType === "fish" ? FISH_PLAN_TYPES : GROUP_PLAN_TYPES).includes(type as never);
}
export function maintenanceRecordAction(type: string, targetType: PlanTarget["targetType"]): string {
  return ({ inspection: "观察", feeding: "喂食", water_change: "换水", measurement: "水质", treatment: targetType === "fish" ? "治疗" : "下药", media: "拍照／视频", other: "其他" } as Record<string, string>)[type] || "其他";
}
export function maintenanceOperationLabel(type: string, targetType: PlanTarget["targetType"]): string {
  return type === "measurement" ? "测水质" : type === "treatment" && targetType === "group" ? "水体下药" : maintenanceRecordAction(type, targetType);
}
export function maintenanceTargetKey(target: PlanTarget): string { return `${target.targetType}:${target.targetType === "fish" ? target.stockItemId : target.tankId}`; }
export function maintenancePlanTargets(state: Store, siteId: string, batchId = ""): { groups: TankGroup[]; fish: StockItem[] } {
  const outIds = getInventoryOutStockIds(state);
  const groups = state.tankGroups.filter(group => matchesSite(group, siteId));
  const subIds = new Set(groups.flatMap(group => group.subTanks.map(sub => sub.id)));
  const fish = state.stock.filter(item => matchesSite(item, siteId) && subIds.has(item.subTankId) && isPhysicallyInTank(item, outIds) && (!batchId || item.batchId === batchId));
  const occupied = new Set(fish.map(item => item.subTankId));
  return { groups: batchId ? groups.filter(group => group.subTanks.some(sub => occupied.has(sub.id))) : groups, fish };
}
type TargetOption = { target: PlanTarget; key: string; label: string; groupName: string; search: string };

/** Keep the searchable text outside the target. Only identifiers belong in a write. */
export function maintenanceTargetOptions(
  state: Store, siteId: string, batchId: string, targetType: PlanTarget["targetType"],
): TargetOption[] {
  const { groups, fish } = maintenancePlanTargets(state, siteId, batchId);
  const option = (target: PlanTarget, label: string, groupName: string, extra = "") => ({
    target, key: maintenanceTargetKey(target), label, groupName,
    search: `${label} ${groupName} ${extra}`.toLowerCase(),
  });
  if (targetType === "group") return groups.map(group =>
    option({ targetType, tankId: group.id }, `${group.name || "原缸组"} · 整个缸组`, group.name));
  const products = new Map(state.products.map(product => [product.id, product.name]));
  const locations = new Map<string, { group: TankGroup; subName: string } | null>();
  for (const group of groups) for (const sub of group.subTanks) {
    // The server rejects ambiguous locations. Never guess between two tanks.
    locations.set(sub.id, locations.has(sub.id) ? null : { group, subName: sub.name || sub.id });
  }
  const options: TargetOption[] = [];
  for (const item of fish) {
    const location = locations.get(item.subTankId);
    if (!location) continue;
    const { group, subName } = location;
    const bucket = item.offTankTreatment?.bucketNo;
    const label = `${products.get(item.productId) || "鱼只"} · ${item.code || item.id}${bucket ? ` · 治疗桶 ${bucket}` : ""}`;
    options.push(option({ targetType, stockItemId: item.id, tankId: group.id }, label, group.name, subName));
  }
  return options;
}

export function pendingMaintenanceCompletionState(tasks: import("./maintenanceWorkbench").MaintenanceTask[], pending: { taskId: string; completion: import("./maintenanceWorkbench").MaintenanceCompletion }): "resolved" | "retry" | "unavailable" {
  const task = tasks.find(task => task.id === pending.taskId);
  if (task?.status === "completed" && task.completion?.kind === pending.completion.kind && task.completion?.recordId === pending.completion.recordId) return "resolved";
  if (!task || !["pending", "in_progress"].includes(task.status) || task.targetUnavailable) return "unavailable";
  return "retry";
}
