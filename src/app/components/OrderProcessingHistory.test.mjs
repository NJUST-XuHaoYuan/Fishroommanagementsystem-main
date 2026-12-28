import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, ui;
before(async () => {
  server = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" },
  });
  ui = await server.ssrLoadModule("/src/app/components/OrderProcessingHistory.tsx");
});
after(async () => server?.close());

const fish = { stockItemId: "a", productId: "p1", price: 450, fishCode: "A1" };
const base = { id: "order", items: [fish], payments: [], shippingFeeMode: "free", status: "pending" };
const cancel = { id: "cancel", kind: "cancel_outbound", time: "2026-12-01T16:30:00.000Z", itemCount: 1, items: [] };
const returned = { id: "return", kind: "return", time: "2026-12-02T10:00:00", items: [{ ...fish, name: "旧名称", size: "6 cm" }] };
const damage = { id: "damage", orderId: base.id, status: "damaged", damageResolution: "refund",
  damagedAt: "2026-12-04T12:30:00", itemStockIds: ["a", "b"], damageRefundAmount: 450 };
const receipt = { id: "cash", type: "balance", amount: 450, verificationStatus: "verified" };
const refund = { id: "refund", type: "refund", amount: 450, recordSource: "order",
  refundOccurredAt: "2026-12-05T10:00:00", refundStage: "after_shipment", verificationStatus: "pending" };
const render = (order, shipments = []) => renderToStaticMarkup(createElement(ui.OrderProcessingHistory, {
  order, shipments, getProduct: id => ({ name: id === "p1" ? "火焰仙" : "蓝吊" }),
})).replace(/<[^>]*>/g, "");

test("returning the last item preserves the sale snapshot and the distinct outbound reversal in China time", () => {
  const order = { ...base, items: [], orderItemHistory: [cancel, returned], discount: 45, payments: [receipt] };
  const text = render(order);
  assert.match(text, /当前应收\s*¥0\.00.*原优惠 ¥45\.00/);
  assert.match(text, /登记净收 ¥450\.00.*核对收支/);
  assert.match(text, /2026-12-02 10:00.*退商品.*旧名称.*6 cm.*A1.*原售价 ¥450\.00.*2026-12-02 00:30.*取消出库/);
  assert.doesNotMatch(text, /火焰仙|¥-|已核验/);
  const labels = ui.orderHandlingLabels(order, []);
  assert.ok(labels.includes("已取消出库") && labels.includes("商品已退完"));
});

test("incomplete archives never substitute a zero price, a catalogue price or a different fish", () => {
  const order = { ...base, items: [], orderItemHistory: [cancel, { ...returned, source: "archive", items: [{ name: "纹吊" }] }] };
  assert.match(render(order), /退商品.*纹吊.*历史记录未留存原售价.*取消出库.*共 1 件，商品明细未留存/);
  assert.doesNotMatch(render(order), /原售价 ¥|火焰仙|蓝吊/);
});

test("cancelling outbound leaves goods in the order and editing them out is a separate operation", () => {
  assert.equal(render(base), "");
  const order = { ...base, orderItemHistory: [cancel] };
  assert.deepEqual(ui.orderHandlingLabels(order, []), ["已取消出库"]);
  assert.match(render(order), /当前应收\s*¥450\.00.*取消出库/);
  const removed = { ...base, items: [], orderItemHistory: [{ ...returned, kind: "remove" }] };
  assert.match(render(removed), /编辑移除商品.*旧名称/);
  assert.doesNotMatch(render(removed), /退商品|已核验/);
});

test("missing history is explicit, and a full discount does not imply a return or damage", () => {
  const empty = { ...base, items: [] };
  assert.match(render(empty), /待核对/);
  assert.doesNotMatch(render(empty), /退商品|报损/);
  const discounted = { ...base, discount: 500 };
  assert.deepEqual(ui.orderHandlingLabels(discounted, []), ["优惠全额抵扣"]);
  assert.match(render(discounted), /当前应收\s*¥0\.00.*优惠抵扣 ¥450\.00.*原优惠 ¥500\.00/);
});

test("damage only identifies explicit stock IDs and never uses another order's shipment", () => {
  const two = { ...base, items: [fish, { stockItemId: "b", productId: "p2", price: 100 }] };
  const foreign = { ...damage, id: "other", orderId: "other", damageItemStockIds: ["b"] };
  assert.equal(render(two, [foreign]), "");
  const specific = { ...damage, damageItemStockIds: ["a"] };
  assert.match(render(two, [specific, foreign]), /当前应收\s*¥100\.00.*发货后报损.*火焰仙.*A1/);
  assert.doesNotMatch(render(two, [specific, foreign]), /蓝吊/);
  assert.equal(ui.itemDamageLabel("a", [specific]), "发货后报损");
  assert.equal(ui.itemDamageLabel("b", [specific]), "");
  assert.equal(ui.itemDamageLabel("a", [damage]), "");
  assert.match(render(two, [damage]), /未留存具体报损商品/);
  assert.doesNotMatch(render(two, [damage]), /火焰仙|蓝吊/);
});

test("completed orders keep damage visible, with the applied amount capped and the cash ledger untouched", () => {
  const order = { ...base, discount: 45, status: "completed", payments: [receipt] };
  const shipped = [{ ...damage, damageItemStockIds: ["a"] }];
  assert.ok(ui.orderHandlingLabels(order, shipped).includes("发货后报损"));
  const text = render(order, shipped);
  assert.match(text, /当前应收\s*¥0\.00.*报损调减 ¥405\.00.*登记收款 ¥450\.00.*登记退款 ¥0\.00/);
  assert.match(text, /登记调减 ¥450\.00/);
  assert.doesNotMatch(text, /¥-|已核验/);
});

test("reshipment and subsequent return both survive when no active items remain", () => {
  const replacement = { originalStockItemId: "a", originalProductName: "原鱼名称", originalFishCode: "A1",
    replacementStockItemId: "b", replacementProductName: "补发鱼名称", replacementFishCode: "B2" };
  const shipment = { ...damage, damageResolution: "reship", damageReplacements: [replacement], damageItemStockIds: ["a"] };
  const order = { ...base, items: [], orderItemHistory: [{ ...returned, time: "2026-12-06", items: [{ name: "补发鱼名称" }] }] };
  assert.match(render(order, [shipment]), /退商品.*补发鱼名称.*报损补发.*原鱼名称.*A1.*补发鱼名称.*B2/);
  assert.equal(ui.itemDamageLabel("b", [shipment]), "补发商品");
  assert.doesNotMatch(render(order, [shipment]), /登记调减|已核验/);
});

test("after-sales refunds record actual verification status without implying shipping damage", () => {
  for (const verificationStatus of ["pending", "verified"]) {
    const payment = { ...refund, verificationStatus };
    const order = { ...base, status: "completed", payments: [receipt, payment, payment] };
    const text = render(order);
    assert.ok(ui.orderHandlingLabels(order, []).includes("售后退款"));
    assert.match(text, /当前应收\s*¥0\.00.*售后调减 ¥450\.00.*登记退款 ¥450\.00/);
    assert.equal(text.match(/发货后退款/g)?.length, 1);
    assert.match(text, verificationStatus === "pending" ? /待财务核验/ : /已核验/);
    assert.doesNotMatch(text, /报损|退商品/);
  }
});

test("freight-only refunds do not reduce the sale a second time", () => {
  const order = { ...base, status: "completed", payments: [receipt, { ...refund, amount: 20, refundCategory: "shipping_fee" }] };
  assert.match(render(order), /当前应收\s*¥450\.00.*退运费.*¥20\.00/);
  assert.doesNotMatch(render(order), /售后调减|发货后报损/);
});
