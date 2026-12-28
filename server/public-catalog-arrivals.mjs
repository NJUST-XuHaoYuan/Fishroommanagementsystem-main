import { resolvePublicArrivalDate } from "./batch-public-arrival.mjs";

// Only dates and batch identity are needed by the public projection. Do not
// transfer supplier, cost, packing or receipt data into the catalog builder.
export function publicBatchArrivalsSql(projected = false) {
  return `COALESCE((
  SELECT jsonb_agg(jsonb_build_object(
    'id', batch_item ->> 'id',
    'arrivalDate', batch_item ->> 'arrivalDate',
    'publicArrivalDate', batch_item ->> 'publicArrivalDate',
    'publicArrivalOverrides', batch_item -> 'publicArrivalOverrides'
  ))
  FROM jsonb_array_elements(COALESCE(${projected ? "fields.batches" : "data -> 'batches'"}, '[]'::jsonb)) AS batch_rows(batch_item)
), '[]'::jsonb)`;
}

export const PUBLIC_BATCH_ARRIVALS_SQL = publicBatchArrivalsSql();

function byId(rows) {
  return new Map(rows.filter(row => String(row?.id ?? "").trim()).map(row => [String(row.id), row]));
}

// inDate is the existing public API field consumed by released Mini Programs.
// Override only this detached public copy; inventory and all internal dates stay
// unchanged. Resolve against the global batches so moved fish keep their batch
// display date even after arriving at another site.
export function publicCatalogStockWithArrivalDates(stock = [], batches = [], products = []) {
  const batchById = byId(batches), productById = byId(products);
  return stock.map(item => ({
    ...item,
    inDate: resolvePublicArrivalDate(
      batchById.get(String(item?.batchId ?? "")), item, productById.get(String(item?.productId ?? ""))
    ).date,
  }));
}
