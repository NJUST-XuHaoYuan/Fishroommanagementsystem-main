import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { crossSiteFulfillmentFixture, FULFILLMENT_TEST_PASSWORD } from "./test-support/cross-site-fulfillment-fixture.mjs";

test("picking PDF is an authorized, read-only attachment and keeps the JSON/mobile workflow", async t => {
  const fixture = crossSiteFulfillmentFixture();
  fixture.state.shipments = [
    { id: "pdf-one", orderId: "moved-order", siteId: "nanjing", shipMethod: "express", carrier: "顺丰", status: "outbound", itemStockIds: ["moved-fish"] },
    { id: "pdf-hidden", orderId: "hidden-order", siteId: "jiangyin", status: "outbound", itemStockIds: ["moved-fish"] },
  ];
  fixture.state.orders.push({ ...fixture.state.orders[0], id: "hidden-order", siteId: "jiangyin", orderNo: "SO-HIDDEN" });
  fixture.state.orders[0].orderNo = "SO-测试/123";
  const s = await startMutableRouteServer(fixture); t.after(s.stop);
  const editor = await s.login("pricing-editor", FULFILLMENT_TEST_PASSWORD);
  const viewer = await s.login("pricing-viewer", FULFILLMENT_TEST_PASSWORD);
  const pdf = (id, token = editor) => fetch(`${s.baseUrl}/api/shipments/picking-slip.pdf?shipmentId=${encodeURIComponent(id)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const before = await s.readPersistedState();
  const response = await pdf("pdf-one");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition"), /^attachment; filename="picking-slip\.pdf"; filename\*=UTF-8''/);
  assert.ok(response.headers.get("content-disposition").includes(encodeURIComponent("出库单-SO-测试_123.pdf")));
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal(Number(response.headers.get("content-length")), bytes.length);
  assert.doesNotMatch(bytes.toString("latin1"), /\/Subtype\s*\/Image\b|\/URI\b/);
  assert.equal((await pdf("pdf-one", "")).status, 401);
  assert.equal((await pdf("pdf-one", viewer)).status, 403);
  assert.equal((await pdf("pdf-hidden")).status, 403);
  const forOrder = (orderId) => fetch(`${s.baseUrl}/api/shipments/picking-slip.pdf?orderId=${orderId}`,
    { headers: { Authorization: `Bearer ${editor}` } });
  assert.equal((await forOrder("hidden-order")).status, 403);
  assert.equal((await forOrder("missing")).status, 404);
  assert.equal((await forOrder("moved-order")).status, 200);
  assert.equal((await pdf("missing")).status, 404);
  const json = await s.request("/api/shipments/picking-slip?shipmentId=pdf-one", { token: editor });
  assert.equal(json.response.status, 200);
  assert.equal(json.body.pickingSlip.items[0].stockItemId, "moved-fish");
  assert.deepEqual(await s.readPersistedState(), before);
  await s.patchTestPersonnel("pricing-editor", { permissions: {} });
  assert.equal((await pdf("pdf-one")).status, 403);
  assert.equal((await forOrder("moved-order")).status, 403);
});
