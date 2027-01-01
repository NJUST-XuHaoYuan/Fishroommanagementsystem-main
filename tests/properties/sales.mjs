import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { buildDashboardSalesMetrics } from "../../server/dashboard-sales-metrics.mjs";
import { buildDashboardSalespersonSeries } from "../../server/dashboard-summary-aggregates.mjs";
import { captureOrderSalesAmount, applyOrderSalesAmountRevision, effectiveOrderSalesAmount } from "../../server/order-sales-snapshots.mjs";
import { salesForSite } from "../../server/order-site-sales.mjs";
import { orderReceivable } from "../../server/shipping-settlement.mjs";
import { refundStageForOrder } from "../../server/order-refund-rules.mjs";
import { reconcileCommissionLedger } from "../../server/commission-ledger.mjs";
import { calculateMembershipOrderPoints, membershipOrderCredit } from "../../server/mini-membership-points.mjs";
import { dashboardSalespersonChart } from "../../src/app/utils/dashboardSalespeople.ts";
import { allocateCents, buildBatchRevenueMetrics } from "../../server/batch-revenue-metrics.mjs";

const date = "2026-11-05", time = date + "T09:00:00+08:00", next = "2026-11-06";
const base = { id: "o", orderNo: "SO-TEST", date, createdAt: time, siteId: "jiangyin", contactPerson: "员工", contactPersonnelId: "agent",
  customerId: "customer", status: "completed", source: "私域线上", shippingFeeMode: "prepaid" };
const paid = amount => ({ id: "p", type: "balance", amount, verificationStatus: "verified", time, verifiedAt: time });
const cents = v => Math.round(v * 100);
const daily = view => buildDashboardSalesMetrics({ ...view, dates: [date, next] }).dailyFinanceData;

property("D01", "下单金额、实收、发货前退款、发货后退款与补发分列，含运费，补图不挪日期", ({ int, bool }) => ({
  before: int(1, 10000), after: int(1, 20000), replacement: int(0, 50000), pending: bool(), freight: bool(),
}), ({ before, after, replacement, pending, freight }) => {
  const amount = (before + after + 1234) / 100;
  const status = pending ? "pending" : "verified";
  const refund = (n, stage) => ({ id: stage, type: "refund", amount: n / 100, refundStage: stage, time,
    verificationStatus: status, ...(freight ? { refundCategory: "shipping_fee" } : {}) });
  const sale = { ...base, items: [{ stockItemId: "fish", price: amount }], payments: [
    { ...paid(amount), verificationStatus: status }, refund(before, "before_shipment"), refund(after, "after_shipment")],
    paymentClaims: [{ id: "image", time: next, matchingPaymentId: "p", status: "pending", amount, supplementOnly: true }] };
  const shipment = { id: "s", orderId: base.id, status: "shipped", shippedAt: date + "T11:00:00+08:00",
    damageEvents: [{ id: "e", time, resolution: "reship", replacementSaleAmount: replacement / 100 }] };
  const [day, tomorrow] = daily({ orders: [sale], shipments: [shipment] });
  assert.equal(day.received, amount);
  assert.equal(day.orderAmount, amount);
  assert.equal(day.unshippedRefund, before / 100);
  assert.equal(day.shippedRefund, after / 100);
  assert.equal(day.shippedDamage, (after + replacement) / 100);
  assert.equal(tomorrow.received, 0);
  assert.equal(refundStageForOrder(sale, [shipment], date + " 10:59:59"), "before_shipment");
  assert.equal(refundStageForOrder(sale, [shipment], date + "T03:00:00Z"), "after_shipment");
});

property("D02", "跨场地交易按售出时鱼的位置拆分，个人、各场地与全场合计精确到分", ({ int, array, bool }) => {
  const amounts = array(int(2, 12), () => [int(1, 500000), bool()]);
  return { amounts, discount: int(0, amounts[0][0] - 1), fee: int(0, 10000) };
}, ({ amounts, discount, fee }) => {
  const items = amounts.map(([amount, a], i) => ({
    stockItemId: "f" + i, saleSiteId: a ? "nanjing" : "jiangyin", price: amount / 100,
  }));
  const subtotal = amounts.reduce((sum, [price]) => sum + price, 0);
  const total = subtotal - discount + fee;
  const order = { ...base, items, discount: discount / 100, shippingFee: fee / 100, payments: [paid(total / 100)] };
  const snapshot = structuredClone(order);
  const [a, b, all] = ["nanjing", "jiangyin", "all"].map(site => {
    const view = salesForSite([order], [], site);
    const [day] = daily(view);
    const byOwner = buildDashboardSalespersonSeries({ orders: view.orders, dates: [date] });
    assert.equal(byOwner.dailySalespersonData[0].total, day.orderAmount);
    return day;
  });
  assert.equal(cents(a.orderAmount) + cents(b.orderAmount), cents(all.orderAmount));
  assert.equal(cents(a.received) + cents(b.received), total);
  assert.equal(cents(all.received), total);
  // With these two sites only, the largest-remainder split is nearest-cent
  // rounding for Jiangyin (alphabetically first, so it wins an exact tie).
  const weight = amounts.reduce((sum, [amt, nj]) => sum + (nj ? 0 : amt), 0);
  const jiangyin = Math.round(total * weight / subtotal);
  for (const metric of ["received", "orderAmount"]) {
    assert.deepEqual([cents(a[metric]), cents(b[metric])], [total - jiangyin, jiangyin]);
  }
  assert.deepEqual(order, snapshot);
}, [{ amounts: [[1, true], [3, false]], discount: 0, fee: 0 },
    { amounts: [[1, true], [1, false]], discount: 0, fee: 1 },
    { amounts: [[70000, true], [169997, false]], discount: 3, fee: 1600 }]);

property("D03", "默认前五，手选超过五人仍完整显示，缺单日期补零且不变色", ({ int, array, bool }) =>
  array(int(6, 32), () => bool()), selected => {
  const options = selected.map((_, i) => ({ name: "user" + i, amount: i + 1, orderCount: 1 }));
  const points = [{ total: 1, breakdowns: [{ salesperson: "user0", amount: 1, orderCount: 1, itemCount: 1 }] }];
  const auto = dashboardSalespersonChart(options, null, points);
  assert.deepEqual(auto.salespersonSeries.map(s => s.name), options.slice(-5).reverse().map(s => s.name));
  const names = options.filter((_, i) => selected[i]).map(s => s.name).reverse();
  const manual = dashboardSalespersonChart(options, new Set(names), points);
  assert.deepEqual(manual.salespersonSeries.map(s => s.name), names);
  const data = manual.dailySalespersonData[0];
  assert.deepEqual(data.breakdowns.map(b => b.salesperson), names);
  assert.equal(data.total, selected[0] ? 1 : 0);
  assert.equal(data.allTotal, 1);
  for (const series of manual.salespersonSeries) {
    assert.equal(series.color, auto.salespersonOptions.find(s => s.name === series.name).color);
  }
}, [Array(16).fill(true), Array(8).fill(false)]);

property("D04", "零售按实付商品计个人与团队，新客审批后改按 5%，批发和旧政策订单不计，重算不重复", ({ int, pick }) => ({
  goods: int(1, 900000), packaging: int(0, 5000), freight: int(0, 9000),
  kind: pick(["ordinary", "acquired", "legacy", "wholesale", "tag"]),
}), ({ goods, packaging, freight, kind }) => {
  const customer = { id: base.customerId, phone: "", wechat: "wx-test", douyin: "" };
  const order = { ...base, items: [{ stockItemId: "f", price: goods / 100 }], shippingFee: freight / 100,
    packagingFee: packaging / 100, payments: [paid((goods + freight + packaging) / 100)],
    createdAt: kind === "legacy" ? "2026-09-30T15:59:59Z" : time,
    source: kind === "wholesale" ? "批发" : base.source, isWholesaleOrder: kind === "tag" };
  if (kind === "acquired" || kind === "tag") order.newCustomerApproval = {
    status: "approved", reviewedBy: "admin", reviewedAt: time, requestId: "r", version: 2,
    contactPersonnelId: "agent", customerId: customer.id, customerSnapshot: customer,
  };
  const state = { orders: [order], customers: [customer], personnel: [{ id: "agent", name: "员工", username: "employee" }], shipments: [] };
  const result = reconcileCommissionLedger(state, [], next + "T12:00:00+08:00");
  const row = result.byOrder.get(order.id);
  const rate = kind === "acquired" ? 50 : kind === "ordinary" ? 2 : 0;
  assert.equal(cents(row.commissionAmount), Math.round(goods * rate / 1000));
  assert.equal(cents(row.teamCommissionAmount), kind === "ordinary" ? Math.round(goods * 3 / 1000) : 0);
  const replay = reconcileCommissionLedger({ ...state, commissionLedgerV1: result.ledger }, [], next + "T14:00:00+08:00");
  assert.deepEqual(replay.ledger, result.ledger);
});

property("D05", "新旧积分不能叠加，运费不积分，有核验退款或报损整单不计", ({ int, pick, bool }) => ({
  goods: int(0, 500000), freight: int(0, 9000), legacy: bool(), kind: pick(["regular", "refund", "damage", "pending"]),
}), ({ goods, freight, legacy, kind }) => {
  const order = { ...base, loyaltyCompletedAt: time, status: kind === "pending" ? "pending" : "completed",
    payments: kind === "refund" ? [{ ...paid(1), type: "refund" }] : [] };
  const shipments = kind === "damage" ? [{ status: "damaged" }] : [];
  const calculate = (o, s) => calculateMembershipOrderPoints(o, s, { paid: (goods + freight) / 100, customerShippingFee: freight / 100 });
  const old = legacy ? { customer_id: base.customerId, points: 123, created_at: time } : null;
  const credit = () => membershipOrderCredit(order, shipments, old, calculate);
  const eligible = kind === "regular" && goods + freight > 0;
  const expected = eligible ? legacy ? 123 : Math.floor(goods / 100) : 0;
  const record = credit();
  assert.equal(record.award?.applied ? record.award.points : 0, expected);
  assert.deepEqual(credit(), record);
}, [{ goods: 99, freight: 101, legacy: false, kind: "regular" }, { goods: 10000, freight: 58, legacy: true, kind: "regular" }]);

property("D06", "批次销售净额和两类回款分别守恒，核验仅迁移回款，正负分摊不丢分", ({ int, array }) => {
  const prices = array(int(1, 12), () => int(1, 200000));
  return { prices, discount: int(0, prices[0] - 1) };
}, ({ prices, discount }) => {
  const total = prices.reduce((a, b) => a + b) - discount;
  for (const n of [total, -total]) {
    const allocated = allocateCents(n, prices);
    assert.equal(allocated.reduce((a, b) => a + b, 0), n);
    assert.ok(allocated.every(Number.isInteger));
  }
  for (const verified of [false, true]) {
    const order = { ...base, items: prices.map((amount, i) => ({ stockItemId: "f" + i, price: amount / 100 })),
      discount: discount / 100, payments: [{ ...paid(total / 100), verificationStatus: verified ? "verified" : "pending" }] };
    const { metrics } = buildBatchRevenueMetrics({ orders: [order], batches: prices.map((_, i) => ({ id: "b" + i })),
      stock: prices.map((_, i) => ({ id: "f" + i, batchId: "b" + i })) });
    const sum = key => metrics.reduce((a, m) => a + cents(m[key]), 0);
    assert.equal(sum("salesNet"), total);
    assert.equal(sum("pendingReceived"), verified ? 0 : total);
    assert.equal(sum("verifiedReceived"), verified ? total : 0);
  }
});

property("D07", "加鱼、改价、撤下与恢复的任意顺序保留原成交记录，收银只算当前商品",
  ({ int, array, bool }) => ({
    initial: int(0, 300000), edits: array(int(1, 12), () => [int(0, 5), bool() ? int(0, 300000) : null]),
  }), ({ initial, edits }) => {
    const row = (id, price) => ({ stockItemId: "f" + id, price: price / 100, saleSiteId: id % 2 ? "jiangyin" : "nanjing" });
    let order = captureOrderSalesAmount({ ...base, status: "pending", items: [row(0, initial)] }, time, "created");
    const agreed = new Map([[0, initial]]), inCart = new Map(agreed);
    const sum = prices => [...prices.values()].reduce((a, b) => a + b, 0);
    for (const [index, [id, price]] of edits.entries()) {
      if (price === null) inCart.delete(id);
      else {
        agreed.set(id, price);
        inCart.set(id, price);
      }
      const items = [...inCart].map(([key, value]) => row(key, value)).reverse();
      const info = { time: new Date(Date.parse(time) + 1000 * (index + 1)).toISOString(), operator: "tester" };
      const before = structuredClone(order);
      const revised = applyOrderSalesAmountRevision(order, { ...order, items }, info);
      assert.deepEqual(order, before);
      assert.equal(revised.salesAmountSnapshot.amount, initial / 100);
      assert.equal(cents(effectiveOrderSalesAmount(revised).amount), sum(agreed));
      assert.equal(cents(orderReceivable(revised, []).calculatedReceivable), sum(inCart));
      assert.deepEqual(applyOrderSalesAmountRevision(revised, { ...revised, items }, info), revised);
      order = revised;
    }
    const dailyTotal = daily({ orders: [order], shipments: [] })[0].orderAmount;
    const byOwner = buildDashboardSalespersonSeries({ orders: [order], dates: [date] });
    assert.equal(cents(dailyTotal), sum(agreed));
    assert.equal(byOwner.dailySalespersonData[0].total, dailyTotal);
  }, [{ initial: 10000, edits: [[1, 300], [0, 9999], [1, null], [1, 300], [1, 299], [0, null]] },
    { initial: 3, edits: [[0, null], [0, 3], [0, 0], [0, null]] }]);
