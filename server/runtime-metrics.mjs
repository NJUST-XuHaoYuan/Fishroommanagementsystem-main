// Only fixed route names and aggregate timings reach the performance log.
// Values from URLs, payloads, sessions and exception messages are not labels.
const routes = new Set([
  "/api/auth/login", "/api/state/version", "/api/state/slice", "/api/state/patch",
  "/api/orders/create", "/api/orders/update", "/api/orders/refund", "/api/orders/payment-proof/evidence",
  "/api/orders/payment-proof/detail", "/api/orders/payment-proof/submit", "/api/orders/payment-proof/review",
  "/api/shipments/outbound", "/api/shipments/packing-proof", "/api/shipments/confirm", "/api/shipments/deliver",
  "/api/shipments/picking-slip.pdf", "/api/shipping-workbench", "/api/bio-records/save",
  "/api/daily-logs/save", "/api/maintenance/save", "/api/maintenance-workbench", "/api/media/upload", "/api/water-quality-records/save",
  "/api/stock/adjustment-draft", "/api/stock/save", "/api/shipments/cancel-preview", "/api/shipments/cancel",
  "/api/stock/off-tank-treatment", "/api/stock-loss-records/reason", "/api/maintenance/treatment-buckets",
  "/api/schedule", "/api/notifications", "/api/notifications/read", "/api/notifications/detail", "/api/mini/login", "/api/mini/config",
  "/api/public/catalog", "/api/public/bio-records", "/api/mini/session", "/api/mini/membership",
  "/api/mini/check-in", "/api/mini/points-history", "/api/mini/fish-analysis", "/api/mini/fish-analysis/delete",
  "/api/fish-analysis/settings", "/api/fish-analysis/trial", "/api/mini/fish-analysis/offer",
  "/api/mini/profile", "/api/mini/points-shop", "/api/mini/service-contact", "/api/dashboard-summary", "/api/dashboard-focus",
]);
export function metricPath(raw) {
  const path = String(raw ?? "").split("?", 1)[0];
  if (routes.has(path)) return path;
  if (path.startsWith("/uploads/")) return "/uploads/other";
  if (!path.startsWith("/api/")) return "/static/other";
  const group = /^\/api\/(public|mini|orders|shipments|dashboard|finance|customers|personnel|mobile-maintenance|stock|notifications|products|batches)\//.exec(path)?.[1];
  return group ? "/api/" + group + "/other" : "/api/other";
}

export function diagnosticCode(error) {
  const code = String(error?.code ?? "");
  return /^[0-9A-Z_]{2,48}$/.test(code) ? code : "UNEXPECTED";
}

// Route validation uses plain Error and explicit business codes. Do not
// reflect parser excerpts, SQL details, storage paths or runtime internals.
export function clientErrorText(error) {
  if (error instanceof SyntaxError) return "提交的数据格式不正确，请检查后重试";
  const code = String(error?.code || "");
  if (error instanceof TypeError || error instanceof RangeError || error instanceof URIError ||
      error instanceof ReferenceError || error?.routine || error?.severity ||
      /^(?:[0-9A-Z]{5}|ERR_.*|ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ENOSPC|ENOTFOUND|ECONN.*|ETIMEDOUT|EAI_AGAIN|EPIPE|ENET.*|EHOST.*|UND_ERR_.*)$/.test(code)) {
    return "服务暂时不可用，请稍后重试";
  }
  return error?.message;
}

export function createRuntimeMetrics() {
  const groups = new Map();
  // Bound retained timings even during an extended traffic burst. Counts,
  // error counts and maxima include all requests in the window.
  const keep = 2048;
  return {
    record(raw, status, ms, bytes, queued = 0) {
      const path = metricPath(raw);
      if (!path.startsWith("/api/") || !Number.isFinite(ms)) return;
      let row = groups.get(path);
      if (!row) {
        row = { path, n: 0, errors5xx: 0, errors4xx: 0, maxMs: 0, maxBytes: 0, maxPoolWaiting: 0, timings: [] };
        groups.set(path, row);
      }
      row.timings[row.n++ % keep] = Math.round(ms);
      if (status >= 500) row.errors5xx++;
      else if (status >= 400) row.errors4xx++;
      row.maxMs = Math.max(row.maxMs, Math.round(ms));
      row.maxBytes = Math.max(row.maxBytes, bytes);
      row.maxPoolWaiting = Math.max(row.maxPoolWaiting, queued);
    },
    drain() {
      const result = [];
      for (const { timings, ...row } of groups.values()) {
        timings.sort((a,b) => a-b);
        const percentile = p => timings[Math.ceil(p * timings.length) - 1];
        result.push({ ...row, sample: timings.length, p50Ms: percentile(0.50), p95Ms: percentile(0.95) });
      }
      groups.clear();
      return result;
    },
  };
}
