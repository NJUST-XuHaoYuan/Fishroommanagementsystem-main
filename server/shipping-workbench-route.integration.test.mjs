import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { crossSiteFulfillmentFixture, FULFILLMENT_TEST_PASSWORD } from "./test-support/cross-site-fulfillment-fixture.mjs";
import { writePackingMedia } from "./test-support/packing-media.mjs";

const photos = ["/uploads/packing-one.jpg", "/uploads/packing-two.jpg"];
const videos = ["/uploads/pickup.mp4"];
const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
async function setup(t, { method = "express", destination = "nanjing", customize = () => {} } = {}) {
  const fixture = crossSiteFulfillmentFixture({ method, destination });
  fixture.state.orders[0].items.push({ ...fixture.state.orders[0].items[0], stockItemId: "unrelated-fish" });
  fixture.state.stock[1].sold = true;
  customize(fixture.state);
  const s = await startMutableRouteServer(fixture); t.after(s.stop);
  await writePackingMedia(s.uploadDir, [...photos, ...videos]);
  const tokens = {};
  for (const role of ["pricing-admin", "pricing-editor", "pricing-viewer", "dual-editor"]) tokens[role] = await s.login(role, FULFILLMENT_TEST_PASSWORD);
  const req = (path, body, role = "pricing-editor") => s.request(path, { token: tokens[role], ...(body === undefined ? {} : { body }) });
  const outbound = async (ids = ["moved-fish"], role = "pricing-editor") => {
    const result = await req("/api/shipments/outbound", { orderId: "moved-order", selectedItemIds: ids, shipMethod: method, shipDate: "2026-12-06", carrier: "顺丰",
      pickingSlip: { items: [{ location: "伪造位置", productName: "伪造鱼只" }] }, packingProof: photos, packingVideos: videos }, role);
    ok(result); return result.body.shipment;
  };
  return { ...s, req, outbound, tokens };
}

test("outbound persists an authoritative partial picking slip; reads are safe, bounded and preserve historical facts", async t => {
  const s = await setup(t); const shipment = await s.outbound();
  assert.equal(shipment.status, "outbound"); assert.equal(shipment.packingWorkflowVersion, 1);
  assert.deepEqual(shipment.packingProof, []);
  assert.equal(shipment.pickingSlip.items.length, 1); assert.equal(shipment.pickingSlip.items[0].location, "南京 / 南京测试缸 / N1");
  assert.equal(shipment.pickingSlip.createdBy, "pricing-editor");
  const reopened = await s.req(`/api/shipments/picking-slip?shipmentId=${shipment.id}`); ok(reopened);
  const { orderInfo, ...savedSnapshot } = reopened.body.pickingSlip;
  assert.deepEqual(savedSnapshot, shipment.pickingSlip);
  assert.equal(orderInfo.ownerName, "价格测试admin");
  assert.equal(orderInfo.customerName, "抖音订单 MOVED-PLATFORM");
  assert.doesNotMatch(JSON.stringify(reopened.body), /basePrice|payments|discount|actualShippingFee|commission/);
  assert.equal((await s.readPersistedState()).shipments[0].pickingSlip.items[0].fishCode, "MOVED-001");
  const second = await s.outbound(["unrelated-fish"]);
  const page = await s.req("/api/shipping-workbench?siteId=nanjing&limit=1"); ok(page);
  assert.equal(page.body.total, 2); assert.equal(page.body.items.length, 1); assert.equal(page.body.hasMore, true);
  const found = await s.req("/api/shipping-workbench?siteId=nanjing&search=OTHER-001"); ok(found);
  assert.equal(found.body.items[0].shipment.id, second.id);
  const duplicate = await s.req("/api/shipments/outbound", { orderId: "moved-order", selectedItemIds: ["moved-fish"], shipMethod: "express", shipDate: "2026-12-06", carrier: "顺丰" });
  assert.equal(duplicate.response.status, 400); assert.equal((await s.readPersistedState()).shipments.length, 2);
});

test("the order slip follows partial outbound and shipping, with read-only per-fish PDF notes and a fresh list at download", async t => {
  const s = await setup(t);
  const path = "/api/shipments/picking-slip?orderId=moved-order";
  const print = (body, role = "pricing-editor", query = "orderId=moved-order") =>
    fetch(`${s.baseUrl}/api/shipments/picking-slip.pdf?${query}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(role && { Authorization: `Bearer ${s.tokens[role]}` }) },
      body: JSON.stringify(body),
    });
  const batch = (shipment, note) => ({ shipmentId: shipment.id, status: "outbound",
    items: shipment.itemStockIds.map(stockItemId => ({ stockItemId, note })) });
  assert.equal((await s.req(path)).body.code, "PICKING_LIST_EMPTY");
  const first = await s.outbound();
  const firstOnly = { batches: [batch(first, "本次单独装袋")] };
  const one = await s.req(path); ok(one);
  assert.deepEqual(one.body.entries.map(e => e.pickingSlip.items.map(item => item.stockItemId)), [["moved-fish"]]);
  const second = await s.outbound(["unrelated-fish"]);
  const before = await s.readPersistedState();
  const both = { batches: [...firstOnly.batches, batch(second, "标记第二箱")] };
  const scope = await s.req(path); ok(scope);
  assert.deepEqual(scope.body.entries.map(e => e.shipment.id).sort(), [first.id, second.id].sort());
  assert.doesNotMatch(JSON.stringify(scope.body), /packingProof|packingVideos|actualShippingFee|payments|discount|commission/);
  assert.match(scope.response.headers.get("cache-control"), /no-store/);
  assert.equal((await s.req(path, undefined, "pricing-viewer")).response.status, 403);
  assert.equal((await print(both, "")).status, 401);
  assert.equal((await print(both, "pricing-viewer")).status, 403);
  assert.equal((await print(both, "pricing-editor", "orderId=moved-order&shipmentId=" + first.id)).status, 400);
  assert.equal((await print(firstOnly)).status, 409);
  assert.equal((await print({ batches: [batch(first, "错".repeat(201)), batch(second)] })).status, 400);
  assert.equal((await print({ batches: [batch(first), batch(first)] })).status, 409);
  const wrongFish = structuredClone(both);
  wrongFish.batches[0].items[0].stockItemId = "unrelated-fish";
  assert.equal((await print(wrongFish)).status, 409);
  for (const res of [await print(both), await print(firstOnly, "pricing-editor", "shipmentId=" + first.id)]) {
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  }
  assert.deepEqual(await s.readPersistedState(), before);
  assert.deepEqual((await s.req(path)).body, scope.body);
  assert.doesNotMatch(s.output, /本次单独装袋|标记第二箱/);
  const ship = async shipment => ok(await s.req("/api/shipments/confirm", { shipmentId: shipment.id,
    expectedPackingProof: [], expectedPackingVideos: [], packingProof: photos, packingVideos: [] }));
  await ship(first);
  const stale = await print(both);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "PICKING_LIST_CHANGED");
  assert.equal((await print(firstOnly, "pricing-editor", "shipmentId=" + first.id)).status, 409);
  assert.deepEqual((await s.req(path)).body.entries.map(e => e.shipment.id), [second.id]);
  const last = await print({ batches: [batch(second, "标记第二箱")] });
  assert.equal(last.status, 200);
  await last.arrayBuffer();
  await ship(second);
  assert.equal((await s.req(path)).body.code, "PICKING_LIST_EMPTY");
  assert.equal((await print(both)).status, 409);
  ok(await s.req("/api/shipments/picking-slip?shipmentId=" + first.id));
});

test("packing draft persists/reopens, rejects stale and false evidence, and confirms idempotently without waiting for finance", async t => {
  const s = await setup(t); const shipment = await s.outbound(); const shipmentId = shipment.id;
  for (const payload of [{ packingProof: [] }, { packingProof: [photos[0]] }, { packingProof: [photos[0], photos[0]] },
    { packingProof: [photos[0], "/uploads/missing.jpg"] }, { packingProof: [photos[0], videos[0]] }]) {
    const r = await s.req("/api/shipments/confirm", { shipmentId, expectedPackingProof: [], expectedPackingVideos: [], ...payload }); assert.equal(r.response.status, 400, JSON.stringify(r.body));
  }
  await copyFile(join(s.uploadDir, "packing-one.jpg"), join(s.uploadDir, "same-picture-other-path.jpg"));
  const samePicture = await s.req("/api/shipments/confirm", { shipmentId, packingProof: [photos[0], "/uploads/same-picture-other-path.jpg"], expectedPackingProof: [], expectedPackingVideos: [] });
  assert.equal(samePicture.body.code, "PACKING_MEDIA_DUPLICATED");
  const first = await s.req("/api/shipments/packing-proof", { shipmentId, packingProof: [photos[0]], expectedPackingProof: [], expectedPackingVideos: [] }); ok(first);
  const detail = await s.req(`/api/shipments/picking-slip?shipmentId=${shipmentId}`); ok(detail);
  assert.deepEqual(detail.body.shipment.packingProof, [photos[0]]); assert.equal(detail.body.shipment.status, "outbound");
  const stale = await s.req("/api/shipments/packing-proof", { shipmentId, packingProof: photos, expectedPackingProof: [], expectedPackingVideos: [] });
  assert.equal(stale.response.status, 409); assert.equal(stale.body.code, "PACKING_PROOF_CONFLICT");
  ok(await s.req("/api/shipments/packing-proof", { shipmentId, packingProof: photos, expectedPackingProof: [photos[0]], expectedPackingVideos: [] }));
  const before = await s.readPersistedState();
  const staleConfirm = await s.req("/api/shipments/confirm", { shipmentId, expectedPackingProof: [photos[0]], expectedPackingVideos: [] });
  assert.equal(staleConfirm.response.status, 409); assert.equal(staleConfirm.body.code, "PACKING_PROOF_CONFLICT");
  assert.deepEqual(await s.readPersistedState(), before);
  const shipped = await s.req("/api/shipments/confirm", { shipmentId, expectedPackingProof: photos, expectedPackingVideos: [] }); ok(shipped);
  assert.equal(shipped.body.shipment.status, "shipped");
  const after = await s.readPersistedState(); assert.deepEqual(after.orders[0].payments, before.orders[0].payments); assert.deepEqual(after.stock, before.stock);
  assert.deepEqual(shipped.body.shipment.pickingSlip, shipment.pickingSlip);
  const replay = await s.req("/api/shipments/confirm", { shipmentId }); ok(replay); assert.equal(replay.body.idempotent, true);
  assert.deepEqual(await s.readPersistedState(), after);
});

test("pickup stays outbound across state reads and requires a real prepacking video before delivered", async t => {
  const s = await setup(t, { method: "pickup", customize: state => { state.orders[0].items = [state.orders[0].items[0]]; } }); const shipment = await s.outbound();
  await s.req("/api/state"); assert.equal((await s.readPersistedState()).shipments[0].status, "outbound");
  const premature = await s.req("/api/orders/complete", { orderId: "moved-order" }, "pricing-admin");
  assert.equal(premature.response.status, 400); assert.match(premature.body.error, /未签收/);
  assert.equal((await s.req("/api/shipments/confirm", { shipmentId: shipment.id, packingProof: photos, expectedPackingProof: [], expectedPackingVideos: [] })).body.code, "PACKING_VIDEO_REQUIRED");
  assert.equal((await s.req("/api/shipments/deliver", { shipmentId: shipment.id })).response.status, 409);
  await writeFile(join(s.uploadDir, "fake.mp4"), Buffer.from("not an actual video"));
  assert.equal((await s.req("/api/shipments/confirm", { shipmentId: shipment.id, packingVideos: ["/uploads/fake.mp4"], expectedPackingProof: [], expectedPackingVideos: [] })).body.code, "PACKING_VIDEO_INVALID");
  ok(await s.req("/api/shipments/packing-proof", { shipmentId: shipment.id, packingVideos: videos, expectedPackingProof: [], expectedPackingVideos: [] }));
  const done = await s.req("/api/shipments/confirm", { shipmentId: shipment.id }); ok(done);
  assert.equal(done.body.shipment.status, "delivered"); assert.ok(done.body.shipment.deliveredAt); assert.equal(done.body.shipment.actualShippingFee, 0);
  const unpaid = await s.req("/api/orders/complete", { orderId: "moved-order" }, "pricing-admin");
  assert.equal(unpaid.response.status, 409); assert.equal(unpaid.body.code, "ORDER_COMPLETION_FINANCE_REQUIRED");
});

test("authorized colleagues can fulfill while viewers, hidden order sites and forged snapshots cannot", async t => {
  const s = await setup(t, { destination: "jiangyin" });
  const shipment = await s.outbound(["moved-fish"], "dual-editor");
  const singleSite = await s.req(`/api/shipments/picking-slip?shipmentId=${shipment.id}`); ok(singleSite);
  assert.equal(singleSite.body.pickingSlip.items[0].location, "其他场地（无缸位查看权限）");
  assert.doesNotMatch(JSON.stringify(singleSite.body), /PRIVATE_JY_TANK|J1/);
  const bootstrap = await s.req("/api/state"); ok(bootstrap);
  assert.doesNotMatch(JSON.stringify(bootstrap.body), /PRIVATE_JY_TANK/);
  for (const route of ["/api/shipping-workbench", `/api/shipments/picking-slip?shipmentId=${shipment.id}`]) {
    assert.equal((await s.req(route, undefined, "pricing-viewer")).response.status, 403);
  }
  assert.equal((await s.req("/api/shipping-workbench?siteId=jiangyin")).response.status, 403);
  const before = await s.readPersistedState();
  for (const changes of [{ pickingSlip: { ...shipment.pickingSlip, carrier: "伪造" } }, { packingProof: photos }, { status: "shipped", packingProof: photos }]) {
    const r = await s.req("/api/state/patch", { basePatch: { shipments: before.shipments }, patch: { shipments: before.shipments.map(item => ({ ...item, ...changes })) } }, "pricing-admin");
    assert.equal(r.response.status, 409, JSON.stringify(r.body));
  }
  assert.deepEqual(await s.readPersistedState(), before);
  await s.patchTestPersonnel("dual-editor", { permissions: {} });
  assert.equal((await s.req("/api/shipments/packing-proof", { shipmentId: shipment.id, packingProof: photos, expectedPackingProof: [] }, "dual-editor")).response.status, 403);
});

test("legacy history produces a clearly labelled fallback and never persists an invented original picking location", async t => {
  const s = await setup(t, { customize: state => { state.shipments = [{ id: "old", orderId: "moved-order", siteId: "nanjing", shipMethod: "pickup", status: "delivered", itemStockIds: ["moved-fish"], createdAt: "2026-01-01" }]; } });
  const before = await s.readPersistedState(); const r = await s.req("/api/shipments/picking-slip?shipmentId=old"); ok(r);
  assert.equal(r.body.pickingSlip.historicalFallback, true); assert.equal(r.body.pickingSlip.createdAt, "");
  assert.equal((await s.readPersistedState()).shipments[0].pickingSlip, undefined);
  assert.deepEqual(await s.readPersistedState(), before);
});

test("picking contacts are authorized read-time fields for new and historical slips", async t => {
  const s = await setup(t, { customize: state => {
    Object.assign(state.orders[0], { source: "私域线上", customerId: "fulfillment-customer", shippingAddress: "本单收件地址" });
    state.orders[0].items.push({ ...state.orders[0].items[0], stockItemId: "historical-fish" });
    Object.assign(state.customers[0], { phone: "13000000000", address: "默认地址", notes: "PRIVATE_CUSTOMER_NOTES", wechat: "PRIVATE_CUSTOMER_WECHAT" });
    state.orders.push({ ...state.orders[0], id: "hidden-order", orderNo: "SO-HIDDEN", siteId: "jiangyin", shippingAddress: "PRIVATE_JY_ADDRESS", customerId: "hidden-customer" });
    state.customers.push({ id: "hidden-customer", name: "PRIVATE_JY_CUSTOMER", phone: "PRIVATE_JY_PHONE" });
    state.shipments = [
      { id: "legacy-contacts", orderId: "moved-order", siteId: "nanjing", status: "delivered", itemStockIds: ["historical-fish"] },
      { id: "hidden-contacts", orderId: "hidden-order", siteId: "jiangyin", status: "outbound", itemStockIds: ["unrelated-fish"] },
    ];
  } });
  const before = await s.readPersistedState();
  const legacy = await s.req("/api/shipments/picking-slip?shipmentId=legacy-contacts"); ok(legacy);
  assert.deepEqual(legacy.body.pickingSlip.orderInfo, { ownerName: "价格测试admin", customerName: "履约测试客户", customerPhone: "13000000000", shippingAddress: "本单收件地址", source: "线上私域", platformOrderNo: "" });
  assert.equal((await s.req("/api/shipments/picking-slip?shipmentId=hidden-contacts")).response.status, 403);
  const rows = await s.req("/api/shipping-workbench?siteId=nanjing&status=all"); ok(rows);
  assert.doesNotMatch(JSON.stringify(rows.body), /PRIVATE_JY_|PRIVATE_CUSTOMER_/);
  assert.deepEqual(await s.readPersistedState(), before);
  const created = await s.outbound();
  assert.equal(created.pickingSlip.orderInfo, undefined);
  const opened = await s.req(`/api/shipments/picking-slip?shipmentId=${created.id}`); ok(opened);
  assert.equal(opened.body.pickingSlip.orderInfo.customerPhone, "13000000000");
  const stored = (await s.readPersistedState()).shipments.find(row => row.id === created.id);
  assert.deepEqual(stored.pickingSlip, created.pickingSlip);
});

test("parallel packing saves cannot overwrite another packer's evidence", async t => {
  const s = await setup(t); const shipment = await s.outbound();
  const results = await Promise.all([[photos[0]], photos].map(packingProof => s.req("/api/shipments/packing-proof", {
    shipmentId: shipment.id, packingProof, expectedPackingProof: [], expectedPackingVideos: [],
  })));
  assert.deepEqual(results.map(r => r.response.status).sort(), [200, 409]);
  const winner = results.find(r => r.response.status === 200);
  assert.deepEqual((await s.readPersistedState()).shipments[0].packingProof, winner.body.shipment.packingProof);
  assert.equal((await s.readPersistedState()).shipments[0].status, "outbound");
});

test("ambiguous shipment identities fail closed for reads and writes", async t => {
  const s = await setup(t, { customize: state => {
    const shipment = { id: "duplicate", orderId: "moved-order", siteId: "nanjing", status: "outbound", shipMethod: "express", itemStockIds: ["moved-fish"] };
    state.shipments = [shipment, { ...shipment }];
  } });
  const before = await s.readPersistedState();
  for (const [route, body] of [["/api/shipments/picking-slip?shipmentId=duplicate", undefined],
    ["/api/shipments/packing-proof", { shipmentId: "duplicate", packingProof: photos, expectedPackingProof: [] }]]) {
    const r = await s.req(route, body); assert.equal(r.response.status, 409, JSON.stringify(r.body));
  }
  assert.deepEqual(await s.readPersistedState(), before);
});


test("workbench skips orphaned and duplicate historical rows while retaining actionable tickets", async t => {
  const s = await setup(t, { customize: state => {
    const duplicate = { id: "duplicate", orderId: "moved-order", siteId: "nanjing", status: "outbound", shipMethod: "express", itemStockIds: [] };
    state.shipments = [duplicate, { ...duplicate }, { id: "orphan", siteId: "nanjing", orderId: "missing-order", status: "outbound", itemStockIds: [] }];
  } });
  const ticket = await s.outbound(); const result = await s.req("/api/shipping-workbench?siteId=nanjing"); ok(result);
  assert.equal(result.body.items.length, 1); assert.equal(result.body.items[0].shipment.id, ticket.id);
  assert.equal(result.body.warnings[0].code, "SHIPMENT_HISTORY_UNAVAILABLE"); assert.equal(result.body.warnings[0].count, 3);
  assert.doesNotMatch(JSON.stringify(result.body.warnings), /missing-order|duplicate/);
});


test("confirmation without expected arrays cannot overwrite a newer packing draft, for new and legacy shipments", async t => {
  for (const legacy of [false, true]) {
    const s = await setup(t, { customize: state => {
      if (legacy) state.shipments = [{ id: "legacy-draft", orderId: "moved-order", siteId: "nanjing", status: "outbound", shipMethod: "express", itemStockIds: ["moved-fish"], packingProof: [] }];
    } });
    const shipment = legacy ? (await s.readPersistedState()).shipments[0] : await s.outbound();
    const shipmentId = shipment.id;
    const incomingWithoutCas = await s.req("/api/shipments/confirm", { shipmentId, packingProof: photos });
    assert.equal(incomingWithoutCas.response.status, 409); assert.equal(incomingWithoutCas.body.code, "PACKING_PROOF_CONFLICT");
    ok(await s.req("/api/shipments/packing-proof", { shipmentId, packingProof: photos, expectedPackingProof: [], expectedPackingVideos: [] }));
    const before = await s.readPersistedState();
    const stale = await s.req("/api/shipments/confirm", { shipmentId, packingProof: ["/uploads/old-one.jpg", "/uploads/old-two.jpg"] });
    assert.equal(stale.response.status, 409); assert.equal(stale.body.code, "PACKING_PROOF_CONFLICT");
    assert.deepEqual(await s.readPersistedState(), before);
    const halfCas = await s.req("/api/shipments/confirm", { shipmentId, packingProof: [photos[0]], expectedPackingProof: photos });
    assert.equal(halfCas.response.status, 409); assert.deepEqual(await s.readPersistedState(), before);
    const confirmed = await s.req("/api/shipments/confirm", { shipmentId }); ok(confirmed);
    assert.deepEqual(confirmed.body.shipment.packingProof, photos);
  }
});
