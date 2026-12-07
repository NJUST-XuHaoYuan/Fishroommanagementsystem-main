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

export function batchPublicArrivalDate(batch = {}) {
  const display = typeof batch?.publicArrivalDate === "string" ? batch.publicArrivalDate.trim() : "";
  if (validDate(display)) return display;
  const actual = typeof batch?.arrivalDate === "string" ? batch.arrivalDate.trim() : "";
  return validDate(actual) ? actual : "";
}
