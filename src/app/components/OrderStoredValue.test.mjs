import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { receiptPaymentProofState } from "../../../server/order-completion-finance.mjs";

let vite, api, cashier, entries, correction, store;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  api = await vite.ssrLoadModule("/src/app/components/OrderStoredValue.tsx");
  cashier = await vite.ssrLoadModule("/src/app/components/OrderCashierPanel.tsx");
  entries = await vite.ssrLoadModule("/src/app/utils/orderCashier.ts");
  correction = await vite.ssrLoadModule("/src/app/utils/paymentCorrection.ts");
  store = await vite.ssrLoadModule("/src/app/store.ts");
});
after(async () => { await vite?.close(); });
const quote = { ok: true, orderId: "order1", customerId: "customer1", orderNo: "S-1", customerName: "测试客户",
  account: { enabled: true, balanceFen: 15080, version: 4 }, outstandingFen: 23000, maxFen: 15080,
  snapshot: "version1", storedValuePaymentIds: [], blockedReason: "", pending: false };
const render = (props = {}) => renderToStaticMarkup(createElement(store.StoreContext.Provider, { value: { state: {} } },
  createElement(api.OrderStoredValue, { quote: { ...quote, ...props } })));

test("only approved available funds may be requested, with exact fen and the server version", () => {
  assert.equal(api.validateOrderQuote(quote, quote.orderId), quote);
  for (const bad of [{ orderId: "other" }, { snapshot: "" }, { maxFen: 15081 }, { maxFen: 15.08 }, { pending: undefined },
    { outstandingFen: 1 }, { storedValuePaymentIds: null }, { account: { ...quote.account, enabled: false } }]) {
    assert.throws(() => api.validateOrderQuote({ ...quote, ...bad }, quote.orderId));
  }
  for (const amount of ["", "-10", "0", "0.0001", "1.019", "1e1", "150.81", "230", "100元"]) {
    assert.equal(api.orderDeduction(quote, amount), null);
  }
  assert.deepEqual(api.orderDeduction(quote, "15.01"), { orderId: "order1", customerId: "customer1", amountFen: 1501, expectedVersion: 4, snapshot: "version1" });
  assert.equal(api.orderDeduction(quote, "150.8").amountFen, 15080);
  assert.equal(api.orderDeduction(quote, "0.01").amountFen, 1);
  for (const blocked of [{ pending: true }, { blockedReason: "平台订单" }, { account: null }, { maxFen: 0 }]) {
    assert.equal(api.orderDeduction({ ...quote, ...blocked }, "1"), null);
  }
});

test("cashier hides non-members and prevents a second request until the pending review resolves", () => {
  assert.equal(render({ account: null }), "");
  const pending = render({ pending: true, maxFen: 0 });
  assert.match(pending, /待审批/);
  assert.match(pending, /刷新储值/);
  assert.doesNotMatch(pending, /<input|申请储值抵扣/);
  const blocked = render({ blockedReason: "订单已结清", maxFen: 0 });
  assert.match(blocked, /订单已结清/);
  assert.doesNotMatch(blocked, /<input|申请储值抵扣/);
  const html = render();
  assert.match(html, /value="150.80"/);
  assert.match(html, /审批通过后，订单还需收款 ¥79.20，储值剩余 ¥0.00/);
  assert.match(render({ outstandingFen: 3000, maxFen: 3000 }), /订单还需收款 ¥0.00，储值剩余 ¥120.80/);
});

test("the local cashier must match customer, outstanding and approved payment IDs before displaying an actionable quote", () => {
  const current = { ...quote, storedValuePaymentIds: ["sv_1", "sv_2"] };
  assert.equal(api.matchesOrderQuote(current, "customer1", 23000, ["sv_2", "sv_1"]), true);
  for (const args of [["customer2", 23000, ["sv_1", "sv_2"]], ["customer1", 20000, ["sv_1", "sv_2"]],
    ["customer1", 23000, []], ["customer1", 23000, ["sv_3", "sv_1"]]]) {
    assert.equal(api.matchesOrderQuote(current, ...args), false);
  }
});

test("approved deductions count once as verified, with review details but no regular receipt or correction action", () => {
  const id = "86a328bf-9b8a-4bb7-8e61-c119d0c71b32";
  const payment = { id: "sv_" + id, storedValueRequestId: id, paymentMethodId: "stored_value", paymentMethodName: "储值抵扣",
    channel: "stored_value", recordSource: "stored_value", account: "会员储值余额", type: "balance",
    time: "2026-12-11T11:11:11", verificationStatus: "verified", amount: 15.01, proof: [] };
  const [entry] = entries.orderCashierEntries({ payments: [payment] });
  assert.equal(entry.label, "储值抵扣");
  assert.equal(entry.statusLabel, "已审批抵扣");
  assert.equal(entries.orderCashierTotals([entry]).confirmedReceived, 15.01);
  assert.equal(entries.orderCashierTotals([entry]).netRecorded, 15.01);
  assert.equal(receiptPaymentProofState({}, payment), "not_required");
  assert.equal(store.paymentChannelLabel(payment.channel), "储值抵扣");
  assert.equal(store.PAYMENT_CHANNEL_OPTIONS.some(option => option.value === payment.channel), false);
  assert.equal(correction.paymentCorrectionAction({ ...payment, canVoid: true, correctionMode: "void" }), null);
  assert.equal(correction.paymentCorrectionAction({ ...payment, canCorrect: true, correctionMode: "replace" }), null);
  const html = renderToStaticMarkup(createElement(cashier.CashierEntryDetail, { orderId: quote.orderId, entry }));
  assert.ok(html.includes(id));
  assert.match(html, /无需补交付款图片/);
  assert.doesNotMatch(html, /暂无可查看|补充正确凭证|图片凭证需按/);
});
