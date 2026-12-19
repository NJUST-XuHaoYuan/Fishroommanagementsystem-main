const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// Empty means follow the actual batch arrival date. This display-only date does
// not inherit the inventory rule that an arrival cannot be in the future.
export function normalizePublicArrivalDate(value) {
  if (typeof value !== "string") {
    throw Object.assign(new Error("小程序展示到货日期须为有效日期，留空可恢复默认"), {
      statusCode: 400, code: "BATCH_PUBLIC_ARRIVAL_INVALID",
    });
  }
  const date = value.trim();
  if (date && !validDate(date)) {
    throw Object.assign(new Error("小程序展示到货日期须为有效日期，留空可恢复默认"), {
      statusCode: 400, code: "BATCH_PUBLIC_ARRIVAL_INVALID",
    });
  }
  return date;
}

function storedDate(value) {
  const date = typeof value === "string" ? value.trim() : "";
  return validDate(date) ? date : "";
}

function overrideDate(dates, id) {
  return dates && id && Object.hasOwn(dates, id) ? storedDate(dates[id]) : "";
}

// Resolve each level against this batch only. Keeping the source alongside the
// date lets the admin preview distinguish an explicit date from an inherited one.
export function resolvePublicArrivalDate(batch, item, product) {
  const overrides = batch?.publicArrivalOverrides;
  const fishDate = overrideDate(overrides?.fish, item?.id);
  if (fishDate) return { date: fishDate, scope: "fish" };
  const productDate = overrideDate(overrides?.product, item?.productId);
  if (productDate) return { date: productDate, scope: "product" };
  const speciesDate = overrideDate(overrides?.species, product?.speciesId);
  if (speciesDate) return { date: speciesDate, scope: "species" };
  const batchDate = storedDate(batch?.publicArrivalDate);
  if (batchDate) return { date: batchDate, scope: "batch" };
  return { date: storedDate(batch?.arrivalDate) || String(item?.inDate ?? ""), scope: "actual" };
}

export function batchPublicArrivalDate(batch = {}) {
  return resolvePublicArrivalDate(batch).date;
}
