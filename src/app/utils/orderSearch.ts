import type { Shipment } from "../store";

export type OrderSearchableRow = {
  searchText?: unknown;
  fishSearchCodes?: readonly unknown[];
  orderNo?: unknown;
};

export const ORDER_SEARCH_NO_MATCH = Number.POSITIVE_INFINITY;

/** Replaced fish no longer appear in order.items, but retain their shipment history. */
export function shipmentFishReferences(shipments: readonly Shipment[]) {
  return shipments.flatMap(shipment => [
    ...(shipment.itemStockIds ?? []).map(stockItemId => ({ stockItemId, fishCode: "" })),
    ...(shipment.damageItemStockIds ?? []).map(stockItemId => ({ stockItemId, fishCode: "" })),
    ...[...(shipment.damageReplacements ?? []), ...(shipment.damageEvents ?? []).flatMap(event => event.replacements ?? [])]
      .flatMap(item => [
        { stockItemId: item.originalStockItemId, fishCode: item.originalFishCode || "" },
        { stockItemId: item.replacementStockItemId, fishCode: item.replacementFishCode || "" },
      ]),
  ]);
}

/** Never restrict historical order lookup to living/available stock. */
export function orderFishSearchCodes(
  items: readonly { stockItemId: string; fishCode?: string }[],
  stockById: ReadonlyMap<string, { code?: string }>,
  shipments: readonly Shipment[] = [],
): string[] {
  return Array.from(new Set([...items, ...shipmentFishReferences(shipments)].flatMap(item => [item.stockItemId, stockById.get(item.stockItemId)?.code, item.fishCode])
    .map(code => String(code ?? "").trim()).filter(Boolean)));
}

export function normalizeOrderSearchText(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[－–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeOrderFishCode(value: unknown): string {
  return normalizeOrderSearchText(value).replace(/[\s\-_]/g, "");
}

export function orderSearchRank(row: OrderSearchableRow, query: string): number {
  const term = normalizeOrderSearchText(query);
  if (!term) return 0;

  const fishTerm = normalizeOrderFishCode(query);
  const fishCodes = (row.fishSearchCodes ?? [])
    .map(normalizeOrderFishCode)
    .filter(Boolean);

  if (fishTerm) {
    if (fishCodes.some((code) => code === fishTerm)) return 0;
    if (fishCodes.some((code) => code.startsWith(fishTerm))) return 1;
    if (fishCodes.some((code) => code.includes(fishTerm))) return 2;
  }

  const orderNo = normalizeOrderSearchText(row.orderNo);
  if (orderNo === term) return 3;
  if (orderNo.includes(term)) return 4;

  return normalizeOrderSearchText(row.searchText).includes(term)
    ? 5
    : ORDER_SEARCH_NO_MATCH;
}

export function rankOrderSearchRows<T extends OrderSearchableRow>(
  rows: readonly T[],
  query: string
): T[] {
  if (!normalizeOrderSearchText(query)) return [...rows];

  return rows
    .map((row, index) => ({ row, index, rank: orderSearchRank(row, query) }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ row }) => row);
}
