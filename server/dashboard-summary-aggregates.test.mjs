import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDashboardFinanceSeries,
  buildDashboardSalesMetrics,
  buildDashboardFocusDetail,
  buildDashboardFocusOptions,
  buildDashboardLossSeries,
  buildDashboardSalespersonSeries,
} from "./dashboard-summary-aggregates.mjs";

function dates(count) {
  return Array.from({ length: count }, (_, index) => `2026-${String(Math.floor(index / 28) + 1).padStart(2, "0")}-${String(index % 28 + 1).padStart(2, "0")}`);
}

test("batch arrivals retain complete confirmed procurement costs while legacy batches keep their original fee fields", () => {
  const series = buildDashboardLossSeries({ dates: ["2026-09-01"], batches: [
    { id: "new", siteId: "nanjing", arrivalDate: "2026-09-01", bioFee: 700, shippingFee: 100, totalCost: 840 },
    { id: "old", siteId: "nanjing", arrivalDate: "2026-09-01", bioFee: 200, shippingFee: 30 },
  ] });
  const [current, legacy] = series[0].batchArrivals;
  assert.equal(current.totalCost, 840);
  assert.equal(current.bioFee, 700);
  assert.equal(current.shippingFee, 100);
  assert.equal(legacy.totalCost, undefined);
  assert.equal(legacy.bioFee + legacy.shippingFee, 230);
});

test("arrival deaths are visible loss events but never contribute stock-in or tank inventory to the daily loss rate", () => {
  const result = buildDashboardLossSeries({
    dates: ["2026-11-27", "2026-11-28"],
    stock: [
      { id: "arrival-dead", batchId: "b", productId: "p", siteId: "nanjing", inDate: "2026-11-27", lossDate: "2026-11-27", lost: true, entryDisposition: "arrival_dead", neverEnteredTank: true, subTankId: "", basePrice: 200 },
      { id: "tank-loss", batchId: "b", productId: "p", siteId: "nanjing", inDate: "2026-11-27", lossDate: "2026-11-27", lost: true, basePrice: 100 },
      { id: "live", batchId: "b", productId: "p", siteId: "nanjing", inDate: "2026-11-27" },
    ],
    products: [{ id: "p", speciesId: "s" }], species: [{ id: "s" }],
    batches: [{ id: "b", siteId: "nanjing", arrivalDate: "2026-11-27", stockedCount: 999, lossCount: 999,
      receiving: { schemaVersion: 1, receipts: [{ entries: [{ stockItemIds: ["tank-loss", "live", "removed"], lossStockItemIds: ["arrival-dead"] }] }] } }],
    lossRecords: [{ id: "arrival-loss", stockItemId: "arrival-dead", date: "2026-11-27", siteId: "nanjing" }],
  });
  assert.equal(result[0].lostCount, 2);
  assert.equal(result[0].arrivalLostCount, 1);
  assert.equal(result[0].inventoryLostCount, 1);
  assert.equal(result[0].stockBase, 2);
  assert.equal(result[0].lossRate, 50);
  assert.equal(result[0].estimatedValue, 300);
  assert.equal(result[0].lossDetails.find(row => row.stockItemId === "arrival-dead").tankName, "到货死亡 · 未入缸");
  assert.equal(result[0].batchArrivals[0].stockedCount, 3);
  assert.equal(result[0].batchArrivals[0].lossCount, 2);
  assert.equal(result[0].batchArrivals[0].arrivalLossCount, 1);
  assert.equal(result[1].stockBase, 1);
});

test("finance compatibility series uses original snapshots and registered receipts, without finance callbacks", () => {
  const chartDates = dates(730);
  const orders = [
    { id: "o1", date: chartDates[0], salesAmountSnapshot: { source: "created", amount: 50 }, payments: [{ type: "balance", amount: 20, time: chartDates[0], verificationStatus: "pending" }] },
    { id: "o2", date: chartDates[729], salesAmountSnapshot: { source: "created", amount: 70 }, paymentClaims: [{ id: "c1", status: "pending", amount: 30, time: chartDates[729] }] },
  ];
  const options = { dates: chartDates, orders, shipments: [],
    amountForOrder: () => { throw new Error("must not calculate financial receivable"); },
    isPaymentVerified: () => { throw new Error("must not require finance verification"); },
    isValidSalesOrder: () => false };
  const series = buildDashboardFinanceSeries(options);
  assert.equal(series.length, 730);
  assert.equal(series[0].received, 20);
  assert.equal(series[729].received, 30);
  assert.equal(series[0].orderAmount, 50);
  assert.equal(series[729].orderAmount, 70);
  assert.deepEqual(series, buildDashboardSalesMetrics(options).dailyFinanceData);
});

test("salesperson aggregation uses sale amounts instead of an injected current receivable", () => {
  const orders = [
    { id: "o1", date: "2026-08-19", contactPerson: "甲", items: [{ price: 10 }] },
    { id: "o2", date: "2026-08-19", contactPerson: "乙", items: [{ price: 20 }] },
  ];
  const result = buildDashboardSalespersonSeries({
    dates: ["2026-08-19"],
    orders,
    amountForOrder: () => { throw new Error("must not use current financial receivable"); },
    isValidSalesOrder: () => { throw new Error("must not filter differently from the sales chart"); },
  });
  assert.deepEqual(result.salespersonOptions.map((item) => item.name), ["乙", "甲"]);
  assert.equal(result.dailySalespersonData[0].total, 30);
});

test("salesperson ranking and totals count only orders inside the selected dates", () => {
  const result = buildDashboardSalespersonSeries({
    dates: ["2026-08-19", "2026-08-20"],
    personnel: [{ name: "甲" }, { name: "乙" }, { name: "未成交" }],
    orders: [
      { id: "older", date: "2026-08-18", contactPerson: "甲", items: [{ price: 10000 }] },
      { id: "first", date: "2026-08-19", contactPerson: "甲", items: [{ price: 10 }] },
      { id: "last", date: "2026-08-20", contactPerson: "乙", items: [{ price: 20 }] },
      { id: "newer", date: "2026-08-21", contactPerson: "甲", items: [{ price: 10000 }] },
      { id: "outside-person", date: "2026-08-18", contactPerson: "范围外人员", items: [{ price: 50000 }] },
    ],
  });
  assert.deepEqual(result.salespersonOptions, [
    { name: "乙", orderCount: 1, amount: 20 },
    { name: "甲", orderCount: 1, amount: 10 },
    { name: "未成交", orderCount: 0, amount: 0 },
  ]);
  assert.equal(result.dailySalespersonData.reduce((sum, day) => sum + day.total, 0), 30);
});

test("all salesperson totals equal daily order amounts after edits, cancellations, refunds and personnel departure", () => {
  const dates = ["2026-11-28", "2026-11-29"];
  const orders = [
    { id: "expanded", orderNo: "SO-2026-3399", date: dates[0], contactPerson: "关辰杰", status: "confirmed",
      salesAmountSnapshot: { source: "created", amount: 3000 },
      salesAmountCurrent: { source: "order_edit", amount: 46810, revision: 1, legacy: false },
      items: [{ price: 47710 }], discount: 900, actualShippingFee: 30 },
    { id: "cancelled", date: dates[0], contactPerson: "甲", status: "cancelled", items: [],
      salesAmountSnapshot: { source: "created", amount: 750 },
      payments: [{ type: "refund", amount: 750, time: dates[0], refundStage: "before_shipment" }] },
    { id: "former", date: dates[0], contactPerson: "已离职", status: "completed",
      salesAmountSnapshot: { source: "created", amount: 100 } },
    { id: "unassigned", date: dates[0], contactPerson: " ", items: [{ price: 120 }] },
    { id: "damaged", date: dates[0], contactPerson: "乙", status: "damaged", items: [],
      salesAmountSnapshot: { source: "created", amount: 400 }, refundAdjustment: 400,
      payments: [{ type: "refund", amount: 400, time: dates[0], refundStage: "after_shipment" }] },
    { id: "legacy", date: dates[1], contactPerson: "甲", items: [{ price: 50 }] },
    { id: "outside", date: "2026-11-27", contactPerson: "范围外", items: [{ price: 99999 }] },
  ];
  const finance = buildDashboardSalesMetrics({ dates, orders });
  const result = buildDashboardSalespersonSeries({ dates, orders,
    personnel: [{ name: "关辰杰" }, { name: "已离职", resigned: true }, { name: "无成交离职", resigned: true }],
    isPersonnelResigned: person => person.resigned === true,
  });
  assert.deepEqual(result.dailySalespersonData.map(day => day.total), finance.dailyFinanceData.map(day => day.orderAmount));
  assert.deepEqual(result.dailySalespersonData.map(day => day.total), [48180, 50]);
  assert.equal(result.dailySalespersonData[0].orderCount, 5);
  assert.equal(result.salespersonOptions.find(person => person.name === "关辰杰").amount, 46810);
  assert.equal(result.salespersonOptions.find(person => person.name === "已离职").amount, 100);
  assert.equal(result.salespersonOptions.find(person => person.name === "未指定").amount, 120);
  assert.equal(result.salespersonOptions.some(person => ["无成交离职", "范围外"].includes(person.name)), false);
  const details = result.dailySalespersonData.flatMap(day => day.breakdowns.flatMap(person => person.orders));
  assert.equal(details.find(order => order.orderId === "expanded").amountIsReference, false);
  assert.equal(details.find(order => order.orderId === "legacy").amountIsReference, true);
  assert.equal(orders[0].salesAmountSnapshot.amount, 3000, "reporting must preserve the original snapshot");
});

test("loss details preserve event site and scope after stock moves to another site", () => {
  const options = {
    dates: ["2026-09-01"],
    sites: [{ id: "nanjing", name: "南京" }, { id: "jiangyin", name: "江阴" }],
    tankGroups: [
      { id: "nj", name: "南京缸组", siteId: "nanjing", subTanks: [{ id: "nj1", name: "旧缸" }] },
      { id: "jy", name: "江阴缸组", siteId: "jiangyin", subTanks: [{ id: "jy1", name: "新缸" }] },
    ],
    stock: [{ id: "f1", productId: "p1", inDate: "2026-08-01", siteId: "jiangyin", subTankId: "jy1", lost: true, lossDate: "2026-09-01" }],
    products: [{ id: "p1", speciesId: "s1" }],
    species: [{ id: "s1" }],
    lossRecords: [{ id: "l1", stockItemId: "f1", date: "2026-09-01", siteId: "nanjing", subTankId: "nj1" }],
  };
  const all = buildDashboardLossSeries(options)[0];
  assert.equal(all.lossDetails[0].siteId, "nanjing");
  assert.equal(all.lossDetails[0].siteName, "南京");
  assert.equal(all.lossDetails[0].tankName, "南京缸组 / 旧缸");
  const nanjing = buildDashboardLossSeries({ ...options, siteId: "nanjing" })[0];
  assert.equal(nanjing.lostCount, 1);
  assert.equal(nanjing.stockBase, 1);
  const jiangyin = buildDashboardLossSeries({ ...options, siteId: "jiangyin" })[0];
  assert.equal(jiangyin.lostCount, 0);
  assert.equal(jiangyin.stockBase, 0);
});

test("legacy loss sites fall back to event tank, current tank, then stock site", () => {
  const result = buildDashboardLossSeries({
    dates: ["2026-09-01"],
    sites: [{ id: "nanjing", name: "南京" }, { id: "jiangyin", name: "江阴" }],
    tankGroups: [{ id: "jy", siteId: "jiangyin", subTanks: [{ id: "jy1" }] }],
    stock: [
      { id: "event-tank", productId: "p1", siteId: "nanjing", inDate: "2026-08-01" },
      { id: "current-tank", productId: "p1", siteId: "nanjing", subTankId: "jy1", inDate: "2026-08-01" },
      { id: "stock-site", productId: "p1", siteId: "jiangyin", inDate: "2026-08-01", lost: true, lossDate: "2026-09-01" },
    ],
    products: [{ id: "p1" }],
    lossRecords: [
      { stockItemId: "event-tank", date: "2026-09-01", subTankId: "jy1" },
      { stockItemId: "current-tank", date: "2026-09-01" },
    ],
  })[0];
  assert.equal(result.lostCount, 3);
  assert.deepEqual(result.lossDetails.map((row) => row.siteId), ["jiangyin", "jiangyin", "jiangyin"]);
  assert.deepEqual(result.lossDetails.map((row) => row.siteName), ["江阴", "江阴", "江阴"]);
});

test("loss inventory base uses actual outbound date before shipment creation date", () => {
  const result = buildDashboardLossSeries({
    dates: ["2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04", "2026-08-05"],
    stock: [{ id: "f1", productId: "p1", batchId: "b1", inDate: "2026-08-01" }],
    products: [{ id: "p1", speciesId: "s1" }],
    species: [{ id: "s1", category: "fish" }],
    shipments: [{
      id: "sh1",
      status: "delivered",
      createdAt: "2026-08-01T09:00:00Z",
      shipDate: "2026-08-04",
      itemStockIds: ["f1"],
    }],
    isFishInventoryItem: () => true,
  });
  assert.deepEqual(result.map((point) => point.stockBase), [1, 1, 1, 1, 0]);
});

test("focus summary returns compact options and detail without raw collections", () => {
  const species = [{ id: "s1", name: "鱼一", commonNames: ["一号"] }];
  const products = [{ id: "p1", speciesId: "s1", name: "商品一", size: "M", origin: "本地" }];
  const stock = [
    { id: "f1", productId: "p1", inDate: "2026-08-01", sold: false, lost: false, status: "healthy" },
    { id: "f2", productId: "p1", inDate: "2026-08-01", sold: true, lost: false, status: "healthy" },
    { id: "f3", productId: "p1", inDate: "2026-08-01", sold: false, lost: false, status: "healthy",
      tankTransfer: { id: "transfer-active", status: "in_transit" } },
  ];
  const options = buildDashboardFocusOptions({ species, products, stock, outStockIds: new Set() });
  assert.equal(options.species[0].inTankCount, 2);
  const detail = buildDashboardFocusDetail({
    mode: "species",
    id: "s1",
    today: "2026-08-20",
    species,
    products,
    stock,
    orders: [{ id: "o1", date: "2026-08-19", status: "completed", items: [{ stockItemId: "f2", productId: "p1", price: 80 }] }],
    outStockIds: new Set(),
  });
  assert.equal(detail.metrics.inTank, 2);
  assert.equal(detail.metrics.salesCount, 1);
  assert.equal(detail.productRows[0].salesAmount, 80);
  assert.equal(Object.prototype.hasOwnProperty.call(detail, "orders"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(detail, "stock"), false);
});


test("uncosted direct batch remains pending in lightweight dashboard summaries", () => {
  const result = buildDashboardLossSeries({ dates: ["2026-12-02"], batches: [
    { id: "pending", arrivalDate: "2026-12-02", bioFee: 0, shippingFee: 0, intakeMode: "direct", procurement: {status:"draft"} },
    { id: "old-draft", arrivalDate: "2026-12-02", bioFee: 100, shippingFee: 20, totalCost:120, procurement: {status:"draft"} },
    { id: "free", arrivalDate: "2026-12-02", bioFee: 0, shippingFee: 0, totalCost:0, procurement: {status:"confirmed"} },
  ]});
  const [pending, oldDraft, free] = result[0].batchArrivals;
  assert.equal(pending.costPending,true);assert.equal(pending.totalCost,undefined);
  assert.equal(oldDraft.costPending,undefined);assert.equal(oldDraft.totalCost,120);
  assert.equal(free.costPending,undefined);assert.equal(free.totalCost,0);
});
