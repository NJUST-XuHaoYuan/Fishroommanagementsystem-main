import type { Order, Shipment, StockItem } from "../store";
import { isPhysicallyInTank } from "./inventory.ts";
import { normalizeOrderFishCode, normalizeOrderSearchText, shipmentFishReferences } from "./orderSearch.ts";

export type FishArchiveScope = "all" | "available" | "sold" | "lost";

export function matchesFishArchiveScope(item: StockItem, scope: FishArchiveScope, outIds: Set<string>): boolean {
  if (scope === "available") return !item.sold && isPhysicallyInTank(item, outIds);
  if (scope === "sold") return Boolean(item.sold);
  if (scope === "lost") return Boolean(item.lost);
  return true;
}

/** Sales and physical presence are independent: sold fish may still be in a tank. */
export function fishArchiveLabels(item: StockItem, outIds: Set<string>): string[] {
  const labels: string[] = [];
  if (item.sold) labels.push("已售");
  if (item.lost) labels.push("已报损");
  else if (item.tankTransfer?.status === "in_transit") labels.push("移缸在途");
  else if (outIds.has(String(item.id).trim())) labels.push("已出库");
  else labels.push(item.sold ? "仍在缸" : "在库未售");
  return labels;
}

/** Keep historical/cancelled order links: this is an archive, not an available-stock selector. */
export function buildFishArchiveRelations(orders: readonly Order[], shipments: readonly Shipment[] = []) {
  const orderMap = new Map(orders.map(order => [order.id, order]));
  const relations = new Map<string, { orders: Order[]; historicalCodes: string[] }>();
  const add = (stockItemId: string, order: Order, fishCode?: string) => {
    if (!stockItemId) return;
    const relation = relations.get(stockItemId) || { orders: [], historicalCodes: [] };
    if (!relation.orders.some(item => item.id === order.id)) relation.orders.push(order);
    if (fishCode && !relation.historicalCodes.includes(fishCode)) relation.historicalCodes.push(fishCode);
    relations.set(stockItemId, relation);
  };
  for (const order of orders) for (const item of order.items) add(item.stockItemId, order, item.fishCode);
  for (const shipment of shipments) {
    const order = orderMap.get(shipment.orderId);
    if (order) for (const item of shipmentFishReferences([shipment])) add(item.stockItemId, order, item.fishCode);
  }
  for (const relation of relations.values()) relation.orders.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return relations;
}

export function matchesFishArchiveQuery(item: StockItem, query: string, text: string, orders: readonly Order[] = [], historicalCodes: readonly string[] = []): boolean {
  const term = normalizeOrderSearchText(query);
  if (!term) return true;
  const codeTerm = normalizeOrderFishCode(query);
  const codes = [item.id, item.code, ...historicalCodes, ...orders.flatMap(order => order.items.filter(row => row.stockItemId === item.id).map(row => row.fishCode))];
  return Boolean(codeTerm && codes.some(code => normalizeOrderFishCode(code).includes(codeTerm)))
    || normalizeOrderSearchText([text, item.notes, item.lossReason, ...orders.flatMap(order => [order.orderNo, order.contactPerson])].join(" ")).includes(term);
}
