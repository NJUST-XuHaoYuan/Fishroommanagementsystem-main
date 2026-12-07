import { batchPublicArrivalDate } from "./batch-public-arrival.mjs";

// Only dates and batch identity are needed by the public projection. Do not
// transfer supplier, cost, packing or receipt data into the catalog builder.
export const PUBLIC_BATCH_ARRIVALS_SQL = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object(
    'id', batch_item ->> 'id',
    'arrivalDate', batch_item ->> 'arrivalDate',
    'publicArrivalDate', batch_item ->> 'publicArrivalDate'
  ))
  FROM jsonb_array_elements(COALESCE(data -> 'batches', '[]'::jsonb)) AS batch_rows(batch_item)
), '[]'::jsonb)`;

// inDate is the existing public API field consumed by released Mini Programs.
// Override only this detached public copy; inventory and all internal dates stay
// unchanged. Resolve against the global batches so moved fish keep their batch
// display date even after arriving at another site.
export function publicCatalogStockWithArrivalDates(stock = [], batches = []) {
  const byId = new Map(batches.filter(batch => batch && String(batch.id ?? "").trim())
    .map(batch => [String(batch.id), batch]));
  return stock.map(item => ({
    ...item,
    inDate: batchPublicArrivalDate(byId.get(String(item?.batchId ?? ""))) || String(item?.inDate ?? ""),
  }));
}
