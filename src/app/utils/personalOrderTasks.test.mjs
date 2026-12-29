import assert from "node:assert/strict";
import test from "node:test";
import { orderTaskDetail, orderTaskPage, parsePersonalOrderTasks } from "./personalOrderTasks.ts";

const day = 86_400_000;
const asOf = Date.parse("2026-12-29T15:00:00+08:00");
const task = (id, extra = {}) => ({
  orderId: String(id), orderNo: "SO-" + id, siteId: "jiangyin", customer: "客户", createdDate: "2026-12-02",
  stage: "待发货", remaining: 2, cash: null, shipAt: null, completeAt: null, ...extra,
});
const cash = { since: asOf - 3 * day, balance: 2166.1, missingCount: 0 };
const upload = task(1, { cash, shipAt: asOf - 12 * day });
const delivered = task(2, { stage: "报损退款", remaining: 0, completeAt: asOf - 5 * day });
const fresh = task(3, { createdDate: "2026-12-28" });

test("home distinguishes empty, incomplete, invalid and duplicated task snapshots", () => {
  const parse = rows => parsePersonalOrderTasks({ ok: true, rows, asOf });
  assert.deepEqual(parse([]), { rows: [], asOf });
  assert.deepEqual(parse([upload]).rows, [upload]);
  for (const invalid of [null, undefined, [null], [upload, upload], [task(1, { siteId: "" })],
    [task(1, { cash: {} })], [task(1, { shipAt: "2026-12-01" })], [task(1, { remaining: -1 })]]) {
    assert.throws(() => parse(invalid), /暂时无法加载/);
  }
  assert.throws(() => parsePersonalOrderTasks({ ok: false, asOf, rows: [] }), /暂时无法加载/);
});

test("reminders can overlap without double-counting owners' open orders and include an all view", () => {
  const rows = [upload, delivered, fresh];
  const first = orderTaskPage(rows, {});
  assert.deepEqual(first.counts, { cash: 1, ship: 1, complete: 1, all: 3 });
  assert.equal(first.attention, 2);
  assert.equal(first.filter, "cash");
  assert.deepEqual(first.visible, [upload]);
  assert.deepEqual(orderTaskPage(rows, { filter: "ship" }).visible, [upload]);
  assert.deepEqual(orderTaskPage(rows, { filter: "complete" }).visible, [delivered]);
  assert.deepEqual(orderTaskPage(rows, { filter: "all" }).visible, [fresh, delivered, upload]);
  assert.equal(orderTaskPage([fresh, delivered], {}).filter, "complete");
  assert.equal(orderTaskPage([fresh], {}).filter, "all");
  assert.equal(orderTaskPage([], {}).attention, 0);
});

test("oldest need first, a previously visited page clamps after handling or removing an order", () => {
  const rows = Array.from({ length: 6 }, (_, i) => task(i, { shipAt: asOf - (i + 7) * day }));
  assert.deepEqual(orderTaskPage(rows, {}).visible.map(r => r.orderId), ["5", "4", "3", "2", "1"]);
  const reading = { page: 2, filter: "ship" };
  assert.deepEqual(orderTaskPage(rows, reading).visible, [rows[0]]);
  assert.equal(orderTaskPage(rows.slice(1), reading).page, 1);
  assert.deepEqual(orderTaskPage([delivered], reading).visible, []);
});

test("cashier, shipping and completion use different actions and clocks for the same order", () => {
  assert.deepEqual(orderTaskDetail(upload, "cash", asOf), {
    detail: "应收 ¥2,166.10", age: "未传 3 天", action: "去收银台", target: "cashier",
  });
  assert.deepEqual(orderTaskDetail(upload, "ship", asOf), {
    detail: "待发货 · 2 件", age: "建单 12 天", action: "处理物流", target: "logistics",
  });
  assert.deepEqual(orderTaskDetail(delivered, "complete", asOf), {
    detail: "报损退款", age: "发货 5 天", action: "查看完成条件", target: "completion",
  });
  assert.equal(orderTaskDetail(fresh, "all", asOf).target, "info");
  assert.equal(orderTaskDetail({ ...delivered, stage: "已自提" }, "complete", asOf).age, "自提 5 天");
  const receipt = balance => orderTaskDetail(task(4, { cash: { ...cash, balance, missingCount: 1 } }), "cash", asOf).detail;
  assert.equal(receipt(-0.01), "应退 ¥0.01 · 补传 1 笔收款凭证");
  assert.equal(receipt(0), "补传 1 笔收款凭证");
});
