import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, Content, groupPickingItems, isPickingEntryForShipment, isPendingPickingPreview, pickingItemKey, pickingPrintRequest;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ ShipmentPickingSlipContent: Content } = await server.ssrLoadModule("/src/app/components/ShipmentPickingSlipDialog.tsx"));
  ({ groupPickingItems, isPickingEntryForShipment, isPendingPickingPreview, pickingItemKey, pickingPrintRequest }
    = await server.ssrLoadModule("/src/app/utils/shipmentPickingSlip.ts"));
});
after(async () => { await server?.close(); });

const fish = (id, tank = "A-1", extra = {}) => ({ stockItemId: id, fishCode: `鱼-${id}`, productId: "p", productName: "粉蓝", size: "8–10", origin: "马尔代夫", imageUrl: "", siteId: "nj", siteName: "南京", tankGroupId: "A", tankGroupName: "A缸组", subTankId: tank, subTankName: tank, location: `南京 / A缸组 / ${tank}`, locationKind: "tank", ...extra });
const slip = { version: 1, id: "CK-sh1", shipmentId: "sh1", orderId: "o1", orderNo: "SO-2026-TEST", createdAt: "2026-12-06T08:15:00", createdBy: "staff", createdByName: "操作员", siteId: "nj", siteName: "南京", shipMethod: "express", carrier: "顺丰", notes: "付款金额 ¥12345 不属于捞鱼信息", items: [fish("one"), fish("two"), fish("three", "A-2")] };
const shipment = { id: "sh1", orderId: "o1", status: "outbound", carrier: "顺丰", shipMethod: "express" };
const render = (patch = {}, shipmentPatch = {}) => renderToStaticMarkup(createElement(Content, { slip: { ...slip, ...patch }, shipment: { ...shipment, ...shipmentPatch } }));

test("validates all batches and avoids mixing stock IDs across orders or shipping statuses", () => {
  const a = { shipment, pickingSlip: slip };
  const b = { shipment: { ...shipment, id: "new" }, pickingSlip: { ...slip, shipmentId: "new", items: [fish("four")] } };
  assert.equal(isPendingPickingPreview([a, b], "o1"), true);
  for (const invalid of [[], null, [a, a], [a, { ...b, pickingSlip: { ...b.pickingSlip, items: [fish("one")] } }],
    [a, { ...b, shipment: { ...b.shipment, status: "shipped" } }], [{...a, shipment: {...shipment, shippedAt: "2026-12-28"} }]]) {
    assert.equal(isPendingPickingPreview(invalid, "o1"), false);
  }
  assert.equal(isPendingPickingPreview([a, b], "o2"), false);
});

test("optional note is keyed by shipment plus fish, rendered inline, and posts no customer, pricing or media fields", () => {
  const notes = new Map([
    [pickingItemKey("sh1", "two"), "  单独装袋  "],
    [pickingItemKey("sh1", "one"), "   "],
    [pickingItemKey("old", "three"), "旧批次不应带入"],
  ]);
  const html = renderToStaticMarkup(createElement(Content, { slip, shipment, batchLabel: "第 1 / 2 批", editor: { notes, change() {}, disabled: false } }));
  for (const value of ["第 1 / 2 批", "单独装袋", "给粉蓝 鱼-three加备注", "移除粉蓝 鱼-two的出库备注", 'maxLength="200"']) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /旧批次不应带入/);
  assert.deepEqual(pickingPrintRequest([{ shipment, pickingSlip: slip }], notes), { batches: [
    { shipmentId: "sh1", status: "outbound", items: [{ stockItemId: "one" }, { stockItemId: "two", note: "单独装袋" }, { stockItemId: "three" }] },
  ] });
  assert.doesNotMatch(render(), /单独装袋|出库备注|加备注/);
});

test("groups by actual site and tank while preserving distinct fish identifiers", () => {
  const groups = groupPickingItems([...slip.items, fish("four", "A-1", { siteId: "jy", siteName: "江阴", location: "江阴 / A缸组 / A-1" })]);
  assert.equal(groups.length, 3);
  assert.equal(groups.find(g => g.location.startsWith("南京") && g.location.endsWith("A-1")).items.length, 2);
  const html = render();
  for (const value of ["3 条", "2 个位置", "鱼-one", "鱼-two", "鱼-three", "A-1", "A-2", "顺丰"]) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /12345|付款金额/);
});

test("partial shipment never adds other order fish and unnumbered fish retain their full stock id", () => {
  const html = render({ items: [fish("full-stock-identifier", "A-1", { fishCode: "" })] });
  assert.match(html, /出库数量/);
  assert.match(html, /1 条 ·/);
  assert.match(html, /库存编号 full-stock-identifier/);
  assert.doesNotMatch(html, /鱼-one|鱼-two|鱼-three/);
});

test("historical fallback is clearly current lookup, never a historical snapshot", () => {
  const html = render({ historicalFallback: true, createdAt: "", createdByName: "", createdBy: "" });
  assert.match(html, /历史单：缸位按当前档案显示，请现场核对/);
  assert.doesNotMatch(html, /出库时间|出库时记录的位置/);
});

test("transfer, changed carrier and cancelled tickets explain their operational limitations", () => {
  const html = render({ items: [fish("one", "", { locationKind: "transfer", location: "南京 · 移缸在途直接出库（未入缸）" })] }, { status: "preparing", carrier: "德邦" });
  assert.match(html, /转运人员核对实物/); assert.match(html, /请勿按此单捞鱼/);
  assert.match(html, /出库时承运方：顺丰/); assert.match(html, /德邦/);
  const pending = render({}, { shipMethod: "pickup" });
  assert.match(pending, /上门自提/);
  assert.match(pending, /待自提/);
  assert.doesNotMatch(pending, /待打包发货/);
  assert.match(render({}, { shipMethod: "pickup", status: "delivered" }), /已自提/);
});

test("response guard rejects another shipment or order, duplicate fish and incomplete records", () => {
  const entry = { shipment, pickingSlip: slip };
  assert.equal(isPickingEntryForShipment(entry, "sh1"), true);
  assert.equal(isPickingEntryForShipment(entry, "sh2"), false);
  assert.equal(isPickingEntryForShipment({ ...entry, shipment: { ...shipment, orderId: "other" } }, "sh1"), false);
  assert.equal(isPickingEntryForShipment({ ...entry, pickingSlip: { ...slip, items: [fish("same"), fish("same")] } }, "sh1"), false);
  assert.equal(isPickingEntryForShipment({ ...entry, pickingSlip: { ...slip, items: [] } }, "sh1"), false);
});

test("treatment bucket snapshots remain distinct from the original tank on picking slips", () => {
  const items = [fish("in-tank"), fish("in-bucket", "A-1", {
    locationKind: "treatment", location: "南京 / 缸外治疗桶 B-01（原缸位 A / A-1）",
  })];
  assert.equal(isPickingEntryForShipment({ shipment, pickingSlip: { ...slip, items } }, "sh1"), true);
  assert.equal(groupPickingItems(items).length, 2);
  const html = render({ items });
  assert.match(html, /缸外治疗桶 B-01/);
  assert.match(html, /鱼-in-bucket/);
  assert.match(html, /2 个位置/);
});
