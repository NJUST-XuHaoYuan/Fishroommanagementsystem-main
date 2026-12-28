import assert from "node:assert/strict";
import { test } from "node:test";
import { clientErrorText, createRuntimeMetrics, diagnosticCode, metricPath } from "./runtime-metrics.mjs";

test("client errors preserve business explanations but not SQL, system, JSON or runtime details", () => {
  const conflict = Object.assign(new Error("档案已更新，请重新查看"), { statusCode: 409, code: "CUSTOMER_PROFILE_CONFLICT" });
  assert.equal(clientErrorText(conflict), conflict.message);
  assert.equal(clientErrorText(new Error("请先选择商品")), "请先选择商品");
  for (const error of [new TypeError("private"), new SyntaxError("private"), new ReferenceError("private"),
    { message: "private", severity: "ERROR" }, ...["23505", "42P01", "ENOENT", "ECONNREFUSED", "UND_ERR_SOCKET"].map(code => ({ code, message: "private" }))]) {
    assert.ok(clientErrorText(error));
    assert.doesNotMatch(clientErrorText(error), /private/);
  }
});

test("runtime aggregates close each window and never retain untrusted URL parts or exception messages", () => {
  const stats = createRuntimeMetrics();
  for (let i = 1; i <= 100; i++) stats.record("/api/orders/create?example=private", i <= 3 ? 500 : i <= 5 ? 400 : 200, i, i*2, 7);
  stats.record("/uploads/SENSITIVE_PATH", 200, 100, 500);
  for (let i = 0; i < 6000; i++) stats.record("/api/mini/private-path-" + i, 200, 2, 200);
  const rows = stats.drain();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { path: "/api/orders/create", n: 100, sample: 100, maxMs: 100, p50Ms: 50, p95Ms: 95,
    errors4xx: 2, errors5xx: 3, maxBytes: 200, maxPoolWaiting: 7 });
  assert.equal(rows[1].sample, 2048);
  assert.equal(rows[1].n, 6000);
  assert.doesNotMatch(JSON.stringify(rows), /private|SENSITIVE/);
  assert.deepEqual(stats.drain(), []);
  assert.equal(metricPath("/api/anything/secret"), "/api/other");
  assert.equal(metricPath("/api/public/catalog?siteId=private"), "/api/public/catalog");
  assert.equal(diagnosticCode({ message: "sensitive", code: "unexpected path" }), "UNEXPECTED");
  assert.equal(diagnosticCode({ code: "ECONNREFUSED", message: "sensitive" }), "ECONNREFUSED");
});
