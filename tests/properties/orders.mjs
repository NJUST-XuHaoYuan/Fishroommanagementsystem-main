import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { personalOrderTasks } from "../../server/personal-order-tasks.mjs";
import { orderReceivable } from "../../server/shipping-settlement.mjs";
import { appendOrderItemHistory, assertOrderItemHistoryUnchanged } from "../../server/order-item-history.mjs";
import { beijingOrderCalendar, matchesPlannedShipmentRange } from "../../src/app/utils/order-date-filters.ts";

const day = 86_400_000;
const now = Date.parse("2027-01-01T00:00:00+08:00");
const iso = n => new Date(n).toISOString();
const owner = { id: "owner", name: "员工", username: "login", accessRole: "staff", accountEnabled: true };
const item = { stockItemId: "a", price: 100 };
const order = { id: "o", contactPersonnelId: owner.id, status: "pending", siteId: "a", source: "私域线上",
  createdAt: iso(now - 30 * day), items: [item], shippingFeeMode: "collect", payments: [] };
const shipment = { orderId: "o", status: "shipped", itemStockIds: ["a"], shippedAt: iso(now - 9 * day) };
function task(current, shipments, at) {
  const personnel = [owner, { ...owner, id: "other", username: "other" }];
  const state = { personnel, shipments, orders: [current, { ...current, id: "theirs", contactPersonnelId: "other" },
    { ...current, id: "invisible", siteId: "b" }, { ...current, id: "done", status: "completed" },
    { ...current, id: "cancel", status: "cancelled" }] };
  const snapshot = structuredClone(state);
  const { rows } = personalOrderTasks(state, owner, { visibleSiteIds: ["a"], defaultSiteId: "a", now: at, settlementFees: orderReceivable });
  assert.deepEqual(rows.map(r => r.orderId), ["o"]);
  assert.deepEqual(state, snapshot);
  return rows[0];
}

property("O01", "应收应退从各自产生时严格超过 48 小时才催，不能按老单日期催新退款", ({ int, bool }) => ({
  offset: int(-86400000, 86400000), refund: bool(), cents: int(1, 9999),
}), ({ offset, refund, cents }) => {
  const start = now - 2 * day - offset;
  const current = refund ? { ...order, status: "damaged", payments: [{ id: "payment", amount: 100, type: "balance",
    proof: ["/uploads/receipt.png"], time: order.createdAt }] } : { ...order, createdAt: iso(start), items: [{ ...item, price: cents / 100 }] };
  const shipments = refund ? [{ ...shipment, status: "damaged", damageResolution: "refund", damagedAt: iso(start), damageRefundAmount: cents / 100 }] : [];
  const { cash } = task(current, shipments, now);
  if (offset <= 0) assert.equal(cash, null);
  else {
    assert.equal(cash.balance, (refund ? -cents : cents) / 100);
    assert.equal(cash.since, start);
  }
}, [-1, 0, 1].flatMap(offset => [true, false].map(refund => ({ refund, cents: 3, offset }))));

property("O02", "原单有余货满七天催发，发齐后从末批满五天催完单，补发豁免、退款照催", ({ int, pick, bool }) => ({
  size: int(2, 12), delta: pick([-1, 0, 1, int(-10000, 10000)]), partial: bool(),
  kind: pick(["ordinary", "refund", "reship", "mixed"]), reversed: bool(),
}), ({ size, delta, partial, kind, reversed }) => {
  const created = now - 7 * day - delta, last = now - 5 * day - delta;
  const items = Array.from({ length: size }, (_, i) => ({ ...item, stockItemId: "f" + i }));
  const shipments = items.map((it, i) => ({ ...shipment, id: "s" + i, itemStockIds: [it.stockItemId],
    shippedAt: iso(last - (size - 1 - i) * 60000) }));
  if (partial) Object.assign(shipments.at(-1), { status: "outbound", shippedAt: "" });
  if (kind !== "ordinary") {
    Object.assign(shipments[0], { status: "damaged", damageResolution: kind === "refund" ? "refund" : "reship",
      damageEvents: kind === "mixed" ? [{ resolution: "refund" }] : [],
      damageReplacements: [{ replacementStockItemId: "extra" }] });
    if (kind !== "refund") shipments.push({ ...shipment, itemStockIds: ["extra"], shippedAt: iso(now - day) });
  }
  const result = task({ ...order, items, createdAt: iso(created) }, reversed ? shipments.reverse() : shipments, now);
  assert.equal(result.remaining, partial ? 1 : 0);
  assert.equal(result.shipAt, partial && delta >= 0 ? created : null);
  assert.equal(result.completeAt, !partial && kind !== "reship" && delta >= 0 ? last : null);
}, ["ordinary", "refund", "mixed", "reship"].flatMap(kind => [-1, 0, 1].flatMap(delta =>
  [false, true].map(partial => ({ size: 4, delta, partial, kind, reversed: true })))));

property("O03", "明日发货按北京时间跨月跨年，区间含两端，已移除商品和取消订单不误入", ({ int }) =>
  Date.UTC(2024, 0, 1) + int(0, 3000) * day + int(0, day - 1), stamp => {
  const dateInChina = ms => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(ms));
  const today = dateInChina(stamp), tomorrow = dateInChina(stamp + day);
  assert.deepEqual(beijingOrderCalendar(new Date(stamp)), { today, tomorrow });
  const filter = { from: tomorrow, to: tomorrow };
  const legacy = { items: [{ plannedShipDate: tomorrow }] };
  assert.equal(matchesPlannedShipmentRange(legacy, filter), true);
  assert.equal(matchesPlannedShipmentRange({ ...legacy, plannedShipDate: today }, filter), false);
  assert.equal(matchesPlannedShipmentRange({ ...legacy, status: "cancelled" }, filter), false);
  assert.equal(matchesPlannedShipmentRange({ items: [{ plannedShipDate: tomorrow, inventoryRemovedAt: iso(stamp) }] }, filter), false);
  assert.equal(matchesPlannedShipmentRange(legacy, {}), true);
}, [now - 1, now, Date.parse("2024-02-28T16:00:00Z")]);

property("O04", "原单商品和处理原因保留快照，零价和价格缺失分开，普通编辑不能改写历史", ({ int, pick, array }) => ({
  kind: pick(["remove", "return", "cancel_outbound"]), prices: array(int(1, 15), () => pick([0, null, int(1, 99000)])),
}), ({ kind, prices }) => {
  const state = { products: [{ id: "prod", name: "原商品" }], stock: [] };
  const current = { items: prices.map((price, i) => ({ productId: "prod", stockItemId: "i" + i,
    ...(price === null ? {} : { price: price / 100 }) })) };
  const events = appendOrderItemHistory(state, current, { id: "evt", time: iso(now), kind,
    stockItemIds: current.items.map(i => i.stockItemId) });
  state.products[0].name = "后续改名";
  current.items.length = 0;
  assert.equal(events[0].kind, kind);
  assert.equal(events[0].items.length, prices.length);
  assert.equal(events[0].source, kind === "cancel_outbound" ? "audit" : "order");
  assert.deepEqual(events[0].items.map(it => [it.name, it.price]), prices.map(p => ["原商品", p === null ? undefined : p / 100]));
  const saved = { orderItemHistory: events };
  assert.throws(() => assertOrderItemHistoryUnchanged(saved, { orderItemHistory: [] }), { code: "ORDER_ITEM_HISTORY_IMMUTABLE" });
  assert.doesNotThrow(() => assertOrderItemHistoryUnchanged(saved, { notes: "本次编辑" }, { partial: true }));
});

property("O05", "部分交款先抵老款，新加应收单独计时，缺图只催补图，补传待核验时停止催图",
  ({ int }) => {
    const initial = int(1, 900000), extra = int(1, 200000);
    return { initial, extra, paid: int(1, initial + extra) };
  }, ({ initial, extra, paid }) => {
    const addedAt = now - day;
    const receipt = { id: "paid", amount: paid / 100, time: iso(now - 5 * day), type: "balance",
      channel: "cash", account: "示例", verificationStatus: "verified" };
    const current = { ...order, items: [{ ...item, price: initial / 100 }, { stockItemId: "b", price: extra / 100 }],
      salesAmountRevisions: [{ source: "order_edit", changedAt: iso(addedAt), delta: extra / 100 }],
      payments: [receipt] };
    const claim = { id: "proof", matchingPaymentId: receipt.id, status: "pending", amount: receipt.amount,
      channel: receipt.channel, account: receipt.account, time: iso(now),
      evidenceAttachments: [{ id: "ppe_" + "a".repeat(32), mime: "image/jpeg", size: 512 }] };
    const oldDue = Math.max(0, initial - paid);
    const withoutPhoto = task(current, [], now).cash;
    assert.equal(withoutPhoto.missingCount, 1);
    assert.equal(withoutPhoto.balance, oldDue / 100);
    const submitted = { ...current, paymentClaims: [claim] };
    for (const delta of [-1, 0, 1]) {
      const cash = task(submitted, [], addedAt + 2 * day + delta).cash;
      const overdue = delta > 0 ? initial + extra - paid : oldDue;
      if (!overdue) assert.equal(cash, null);
      else assert.deepEqual(cash, { since: oldDue ? Date.parse(order.createdAt) : addedAt, balance: overdue / 100, missingCount: 0 });
    }
  }, [{ initial: 170000, extra: 3, paid: 170000 }, { initial: 170000, extra: 3, paid: 169997 },
    { initial: 170000, extra: 3, paid: 170003 }]);
