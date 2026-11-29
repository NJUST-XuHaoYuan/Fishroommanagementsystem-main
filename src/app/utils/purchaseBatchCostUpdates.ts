import type { PurchaseBatch, StockItem } from "../store";

type CostSnapshot = Record<string, number>;
export type BatchStockCostUpdate = {
  id: string; batchId: string; siteId: string;
  expectedProcurementCostSnapshot?: CostSnapshot;
  procurementCostSnapshot: CostSnapshot;
};
const site = (value?: string) => value || "nanjing";
const snapshotKey = (value?: CostSnapshot) => value === undefined ? "undefined" :
  JSON.stringify(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));

/** Only update existing cost snapshots; the batch API cannot add stock or alter fish identity/status. */
export function applyBatchStockCostUpdates(stock: StockItem[], batch: PurchaseBatch, updates: BatchStockCostUpdate[] = []): StockItem[] {
  const byId = new Map(updates.filter(update => update.batchId === batch.id)
    .map(update => [update.id, update]));
  let changed = false;
  const next = stock.map(item => {
    const update = byId.get(item.id);
    if (!update || item.batchId !== batch.id || site(item.siteId) !== site(update.siteId)) return item;
    const previous = (item as StockItem & { procurementCostSnapshot?: CostSnapshot }).procurementCostSnapshot;
    if (Object.hasOwn(update, "expectedProcurementCostSnapshot") &&
      snapshotKey(previous) !== snapshotKey(update.expectedProcurementCostSnapshot)) return item;
    if (snapshotKey(previous) === snapshotKey(update.procurementCostSnapshot)) return item;
    changed = true;
    return { ...item, procurementCostSnapshot: { ...update.procurementCostSnapshot } };
  });
  return changed ? next : stock;
}
