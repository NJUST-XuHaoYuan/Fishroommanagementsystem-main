import assert from "node:assert/strict";
import test from "node:test";
import { buildDashboardSalesMetrics } from "./dashboard-sales-metrics.mjs";
import { buildDashboardSalespersonSeries } from "./dashboard-summary-aggregates.mjs";
import { ordersForSalesSite, salesForSite } from "./order-site-sales.mjs";

const date = "2026-12-18";
const next = "2026-12-19";
const dates = [date, next];
const fish = (stockItemId, price, saleSiteId) => ({ stockItemId, price, saleSiteId });
const payment = (id, amount, extra) => ({ id, type: "balance", amount, time: date, ...extra });
const refund = (id, amount, extra) => payment(id, amount, { type: "refund", ...extra });
const order = { id: "o", date, siteId: "jiangyin", contactPerson: "张", source: "私域线上",
  items: [fish("a", 100, "nanjing"), fish("b", 300, "jiangyin")] };
const daily = scoped => buildDashboardSalesMetrics({ ...scoped, dates }).dailyFinanceData;

function compareSites(orders, shipments = []) {
  const original = structuredClone({ orders, shipments });
  const all = salesForSite(orders, shipments, "all");
  assert.equal(all.orders, orders);
  assert.equal(all.shipments, shipments);
  const nj = salesForSite(orders, shipments, "nanjing");
  const jy = salesForSite(orders, shipments, "jiangyin");
  const total = daily(all), left = daily(nj), right = daily(jy);
  for (const [i, day] of total.entries()) {
    for (const field of Object.keys(day).filter(key => typeof day[key] === "number")) {
      assert.equal(Number((left[i][field] + right[i][field]).toFixed(2)), day[field], day.date + " " + field);
    }
  }
  for (const scoped of [nj, jy, all]) {
    const salespeople = buildDashboardSalespersonSeries({ orders: scoped.orders, dates });
    assert.deepEqual(salespeople.dailySalespersonData.map(day => day.total), daily(scoped).map(day => day.orderAmount));
  }
  assert.deepEqual({ orders, shipments }, original);
  return [nj, jy];
}

test("site of sale supersedes order site, inventory position is never inferred for legacy orders", () => {
  const orders = [
    { ...order, items: [order.items[0]] },
    { ...order, id: "legacy", items: [{ price: 10, siteId: "nanjing" }] },
    { id: "default", date, items: [], salesAmountSnapshot: { source: "legacy", amount: 12 } },
  ];
  const [nj, jy] = compareSites(orders);
  assert.equal(ordersForSalesSite(orders, "all"), orders);
  assert.deepEqual(nj.orders.map(row => row.id), ["o", "default"]);
  assert.deepEqual(jy.orders.map(row => row.id), ["legacy"]);
  assert.equal(daily(nj)[0].orderAmount, 112);
  assert.equal(daily(jy)[0].orderAmount, 10);
});

test("split discounts, freight and receipts without double-counting linked or rejected proofs", () => {
  const mixed = { ...order, shippingFee: 15, packagingFee: 4.01, discount: 40,
    payments: [payment("p", 300), payment("bad", 50, { verificationStatus: "rejected" })],
    paymentClaims: [
      { id: "linked", status: "pending", matchingPaymentId: "p", amount: 300, time: next },
      { id: "pending", status: "pending", amount: 79.01, time: next },
    ] };
  const [nj, jy] = compareSites([mixed]);
  assert.deepEqual(nj.orders[0].items, [order.items[0]]);
  assert.deepEqual(jy.orders[0].items, [order.items[1]]);
  assert.equal(daily(nj)[0].orderAmount, 94.75);
  assert.equal(daily(jy)[0].orderAmount, 284.26);
  assert.deepEqual(daily(nj).map(day => day.received), [75, 19.75]);
  assert.deepEqual(daily(jy).map(day => day.received), [225, 59.26]);
});

test("returned fish keep their original sale and refund, replacements have no second sale", () => {
  const mixed = { ...order, items: [{ ...fish("c", 50, "nanjing"), saleStockItemId: "b" }],
    salesAmountCurrent: { amount: 380, source: "order_edit", itemPrices: order.items },
    payments: [
      refund("return", 90, { refundItems: [{ stockItemId: "a" }] }),
      refund("damage", 125, { time: next, refundItems: [{ stockItemId: "c" }] }),
      refund("freight", 4, { refundCategory: "shipping_fee", refundItems: [] }),
    ] };
  const [nj, jy] = compareSites([mixed], [{ orderId: order.id, status: "shipped", shippedAt: date + "T12:00:00", itemStockIds: ["b"] }]);
  assert.equal(nj.orders[0].items.length, 0);
  assert.equal(jy.orders[0].items.length, 1);
  assert.equal(daily(nj)[0].orderAmount, 95);
  assert.equal(daily(nj)[0].unshippedRefund, 91);
  assert.equal(daily(jy)[0].unshippedRefund, 3);
  assert.equal(daily(jy)[1].shippedRefund, 125);
});

test("reshipments honor original sale sites, deduplicate events and preserve historical pricing rules", () => {
  const reship = { resolution: "reship", id: "event", time: date, replacements: [
    { originalStockItemId: "a", replacementSalePrice: 30 },
    { originalSaleSiteId: "jiangyin", replacementSalePrice: 70 },
  ], replacementSaleAmount: 99 };
  const archived = { orderId: "o", status: "damaged", damagedAt: next, damageResolution: "reship",
    damageReplacements: [{ originalStockItemId: "b", replacementSalePrice: 160 }] };
  const [nj, jy] = compareSites([order], [
    { ...archived, damageEvents: [reship, reship] }, archived,
    { ...archived, itemStockIds: ["a"], damageEvents: [{ time: next, resolution: "reship", replacementSaleAmount: 40 }] },
  ]);
  assert.deepEqual(daily(nj).map(day => day.replacementAmount), [29.7, 40]);
  assert.deepEqual(daily(jy).map(day => day.replacementAmount), [69.3, 160]);
});

test("zero prices fall back to fish count, cent ties are stable on reordering", () => {
  const items = order.items.map(item => ({ ...item, price: 0 }));
  for (const sequence of [items, [...items].reverse()]) {
    const [nj, jy] = compareSites([{ ...order, items: sequence, packagingFee: 0.01, payments: [payment("one", 0.01)] }]);
    assert.equal(daily(jy)[0].orderAmount, 0.01);
    assert.equal(daily(nj)[0].received, 0);
  }
  const [nj, jy] = compareSites([{ ...order, items: [...items, fish("c", 0, "nanjing")], packagingFee: 30 }]);
  assert.equal(daily(nj)[0].orderAmount, 20);
  assert.equal(daily(jy)[0].orderAmount, 10);
});

test("cancelled orders retain their original amount and historical shipments retain their own fallback site", () => {
  const [nj, jy] = compareSites([{
    ...order, status: "cancelled", salesAmountSnapshot: { source: "legacy", amount: 300 },
  }], [
    { orderId: order.id, status: "damaged", damagedAt: date, damageResolution: "reship",
      damageReplacements: [{ replacementSalePrice: 20 }] },
    { orderId: "archived", siteId: "jiangyin", damageEvents: [{ resolution: "reship", time: date, replacementSaleAmount: 40 }] },
  ]);
  assert.equal(daily(nj)[0].orderAmount, 75);
  assert.equal(daily(jy)[0].orderAmount, 225);
  assert.equal(daily(nj)[0].replacementAmount, 5);
  assert.equal(daily(jy)[0].replacementAmount, 55);
  assert.equal(buildDashboardSalesMetrics({ ...nj, dates }).salesMetricWarnings.legacyOrderAmountCount, 1);
});
