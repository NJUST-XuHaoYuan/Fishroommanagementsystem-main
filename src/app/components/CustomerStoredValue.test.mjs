import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, value;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  value = await vite.ssrLoadModule("/src/app/components/CustomerStoredValue.tsx");
});
after(async () => vite?.close());

const active = { customerId: "archive", enabled: true, balanceFen: 101, version: 3 };
const cancelled = { ...active, enabled: false, balanceFen: 0, version: 4 };

test("customer balances use exact integer fen without silently rounding, clamping or accepting exponential notation", () => {
  for (const [text, fen] of [["0", 0], [" 0.01 ", 1], ["0.29", 29], ["10.1", 1010], ["99999999.99", 9999999999]]) {
    assert.equal(value.parseBalanceFen(text), fen);
  }
  for (const invalid of ["", " ", "-1", "-0", "+1", "1e3", "NaN", ".5", "1.", "0.001", "1,000", "100000000", "9 99"]) {
    assert.equal(value.parseBalanceFen(invalid), null);
  }
});

test("only complete unambiguous account snapshots are eligible for editing", () => {
  const response = { accounts: [cancelled], canManage: true, canReview: false, requests: [] };
  assert.deepEqual(value.readStoredValue(response).accounts.get("archive"), cancelled);
  for (const invalid of [
    { canManage: "true" }, { accounts: null }, { accounts: [null] }, { accounts: [active, cancelled] },
    ...[{ customerId: 11 }, { customerId: "" }, { version: 0 }, { version: "2" }, { enabled: false }, { enabled: 1 },
      { balanceFen: "101" }, { balanceFen: -1 }, { balanceFen: 1.5 }, { balanceFen: 10000000000 }]
      .map(row => ({ accounts: [{ ...active, ...row }] })),
  ]) assert.throws(() => value.readStoredValue({ ...response, ...invalid }), /不完整/);
});

const order = {
  id: "debit", customerId: "archive", customerName: "海棠", kind: "order", amountFen: 90,
  orderId: "order", orderNo: "SO-17", beforeFen: 101, afterFen: 11, requestedBy: "小李", reason: "订单储值抵扣",
  status: "pending", own: false, createdAt: "2026-12-15T00:01:00.000Z",
};
const response = { accounts: [active], canManage: true, canReview: true, requests: [order] };

test("pending and completed requests are distinct and the approved balance is never projected into the account", () => {
  const history = { ...order, status: "rejected", id: "other" };
  const data = value.readStoredValue({ ...response, requests: [history, order] });
  assert.deepEqual(data.history, [history]);
  assert.equal(data.pending.get("archive"), order);
  assert.equal(data.accounts.get("archive").balanceFen, 101);
  const redacted = { ...order, orderNo: null, orderId: null, reason: "" };
  assert.equal(value.readStoredValue({ ...response, canReview: false, requests: [redacted] }).pending.size, 1);
  for (const invalid of [
    { canReview: undefined }, { requests: null }, { requests: [redacted] }, { requests: [order, order] },
    { requests: [order, { ...order, id: "second" }] },
    ...[{ amountFen: "90" }, { beforeFen: -1 }, { afterFen: 10 }, { own: null }, { kind: "fake" }, { status: "done" },
      { orderNo: null, orderId: null }].map(row => ({ requests: [{ ...order, ...row }] })),
  ]) assert.throws(() => value.readStoredValue({ ...response, ...invalid }), /不完整/);
});

test("opening and reopening preserve the expected version, no editable final balance or profile fields", () => {
  for (const version of [0, 4]) {
    assert.deepEqual(value.storedValueChange({ ...cancelled, version, phone: "not for submission" }, "open", "0.00", ""), {
      customerId: "archive", kind: "open", amountFen: 0, expectedVersion: version, reason: "开通储值会员",
    });
  }
  assert.equal(value.storedValueChange(cancelled, "open", "100.01", "").amountFen, 10001);
  assert.equal(value.storedValueChange(active, "open", "100", ""), null);
  assert.equal(value.storedValueChange(cancelled, "recharge", "20", "首次"), null);
});

test("recharge and deduction take positive deltas and a reason, never an order payment or a final balance", () => {
  for (const kind of ["recharge", "deduct"]) {
    assert.deepEqual(value.storedValueChange(active, kind, "1.01", "  线下核对  "), {
      customerId: "archive", kind, amountFen: 101, expectedVersion: 3, reason: "线下核对",
    });
    for (const [amount, reason] of [["0", "无变化"], ["", "金额缺失"], ["1", "  "], ["1", "长".repeat(121)], ["1", "核\u200b对"]]) {
      assert.equal(value.storedValueChange(active, kind, amount, reason), null);
    }
  }
  assert.equal(value.storedValueChange(active, "order", "0.01", "自行抵扣"), null);
  assert.equal(value.storedValueChange(active, "deduct", "1.02", "超额"), null);
  assert.equal(value.storedValueChange(active, "recharge", "99999999.99", "超额"), null);
});

test("only an active zero balance can be submitted for closure", () => {
  assert.equal(value.storedValueChange(active, "close", "0.00", ""), null);
  assert.equal(value.storedValueChange(cancelled, "close", "0.00", ""), null);
  assert.deepEqual(value.storedValueChange({ ...active, balanceFen: 0 }, "close", "0", ""), {
    customerId: "archive", kind: "close", amountFen: 0, expectedVersion: 3, reason: "取消储值会员",
  });
});

test("rows distinguish zero from inactive and block a second request while approval is pending", () => {
  const render = (account, open, pending) => renderToStaticMarkup(createElement(value.StoredValueLabel, { account, open, pending }));
  assert.equal(render(cancelled), "");
  assert.equal(render(undefined), "");
  assert.match(render(cancelled, () => {}), /设为储值会员/);
  assert.match(render({ ...active, balanceFen: 0 }), /储值会员.*¥0\.00/);
  assert.doesNotMatch(render(active), /button|充值/);
  assert.match(render({ ...active, balanceFen: 9999999999 }, () => {}), /button.*¥99,999,999\.99.*充值/);
  assert.match(render(active, () => {}, order), /¥1\.01.*订单抵扣待审批/);
  assert.doesNotMatch(render(active, () => {}, order), /button|¥0\.11/);
  assert.doesNotMatch(render(cancelled, () => {}, { ...order, kind: "open" }), /button|设为储值会员/);
});

test("the approval card identifies the customer, order, applicant and amounts, and prevents self-review", () => {
  const render = (row, canReview) => renderToStaticMarkup(createElement(value.StoredValueReview, { row, canReview }));
  assert.match(render(order, true), /海棠.*订单抵扣 ¥0\.90.*SO-17.*¥1\.01 → ¥0\.11.*小李.*disabled="".*驳回.*通过/);
  assert.doesNotMatch(render({ ...order, own: true }, true), /button|审批意见/);
  assert.doesNotMatch(render(order, false), /button|审批意见/);
  const rejected = render({ ...order, status: "rejected", reviewedBy: "主管", reviewNote: "重复申请" }, true);
  assert.doesNotMatch(rejected, /button|审批意见/);
  assert.match(rejected, /未生效.*已驳回.*主管.*重复申请/);
});
