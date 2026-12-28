import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, shared, cashier, orders;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  shared = await vite.ssrLoadModule("/src/app/utils/shippingSettlement.ts");
  cashier = await vite.ssrLoadModule("/src/app/components/OrderCashierPanel.tsx");
  orders = await vite.ssrLoadModule("/src/app/components/OrdersView.tsx");
});
after(async () => { await vite?.close(); });

const order = { id: "synthetic-order", status: "shipped", source: "私域线上", shippingFeeMode: "prepaid", shippingSettlementTiming: "before_shipping", shippingFee: 50,
  items: [{ stockItemId: "synthetic-fish", price: 70 }], packagingFee: 6, discount: 0, payments: [],
  paymentClaims: [{ id: "pending-claim", amount: 126, status: "pending", shippingAmount: 50, purpose: "order" }] };
const shipments = [{ id: "synthetic-shipment", orderId: order.id, itemStockIds: ["synthetic-fish"], status: "delivered", shipMethod: "express", actualShippingFee: 34 }];

test("pending proof permits ordinary refund registration without claiming finance confirmation", () => {
  const cash = shared.getRegisteredOrderCashSummary(order);
  assert.equal(cash.availableRefund, 126); assert.equal(cash.verifiedReceived, 0);
  const html = renderToStaticMarkup(createElement(orders.OrderRefundBalanceNotice, { cash }));
  assert.match(html, /¥126\.00/); assert.match(html, /包含待核验款项/); assert.match(html, /不影响退款登记/);
  assert.doesNotMatch(html, /未核验收款暂不计入|需先由财务确认/);
  assert.equal(orders.canRegisterOrderRefund(order, true, true), true);
});

test("126 pending receipt minus 110 final due exposes and prefills exactly 16 freight refund", () => {
  const cash = shared.getRegisteredOrderCashSummary(order);
  const freight = shared.getShippingSettlementSummary(order, shipments, 110);
  assert.equal(freight.toRefund, 16); assert.equal(freight.actualFee, 34);
  assert.equal(shared.shippingRefundDraftAmount(freight), "16");
  const html = renderToStaticMarkup(createElement(cashier.OrderCashierBalanceSummary, { order, shipments, amountDue: 110, netRecorded: cash.netRecorded }));
  assert.match(html, /应付金额（退款）/); assert.match(html, /¥16\.00/);
  assert.match(html, /财务核验进度见下方记录/);
});

test("pending refund consumes the difference and cannot be offered twice", () => {
  const refunded = { ...order, payments: [{ id: "shipping-refund", type: "refund", amount: 16, shippingAmount: 16, refundCategory: "shipping_fee", verificationStatus: "pending" }] };
  const cash = shared.getRegisteredOrderCashSummary(refunded);
  const freight = shared.getShippingSettlementSummary(refunded, shipments, 110);
  assert.equal(cash.availableRefund, 110); assert.equal(cash.verifiedRefunded, 0);
  assert.equal(freight.toRefund, 0); assert.equal(shared.shippingRefundDraftAmount(freight), "");
  const html = renderToStaticMarkup(createElement(cashier.OrderCashierBalanceSummary, { order: refunded, shipments, amountDue: 110, netRecorded: cash.netRecorded }));
  assert.match(html, /无应收应付/); assert.doesNotMatch(html, /应付金额（退款）/);
});

test("rejected and orphan approved claims cannot create a refundable balance", () => {
  for (const status of ["rejected", "approved"]) {
    const cash = shared.getRegisteredOrderCashSummary({ ...order, paymentClaims: [{ ...order.paymentClaims[0], status }] });
    assert.equal(cash.availableRefund, 0); assert.equal(cash.recordedReceived, 0);
  }
});

const renderAfterSalesAction = (override = {}) => renderToStaticMarkup(createElement(cashier.OrderAfterSalesRefundAction, {
  order, shipments, amountDue: 126, canUpdate: true, refundAvailable: true, onRefund() {}, ...override,
}));

test("delivered and completed orders retain an after-sales refund entry when their balance is zero", () => {
  const delivered = renderAfterSalesAction();
  assert.match(delivered, />售后退款<\/button>/);
  assert.doesNotMatch(delivered, /disabled=/);
  const completed = renderAfterSalesAction({ order: { ...order, status: "completed" }, shipments: [] });
  assert.match(completed, />售后退款<\/button>/);
  const balance = renderToStaticMarkup(createElement(cashier.OrderCashierBalanceSummary, {
    order, shipments, amountDue: 126, netRecorded: 126, onRecordRefund() {},
  }));
  assert.match(balance, /无应收应付/);
  assert.doesNotMatch(balance, /<button|应付金额/);
});

test("after-sales refund uses registered receipts before finance verification and retains available partial refunds", () => {
  const partial = { ...order, payments: [{ id: "refund", type: "refund", amount: 26, verificationStatus: "pending" }] };
  assert.match(renderAfterSalesAction({ order: partial, amountDue: 100 }), />售后退款<\/button>/);
  for (const paymentClaims of [[], [{ ...order.paymentClaims[0], status: "rejected" }], [{ ...order.paymentClaims[0], status: "approved" }]]) {
    assert.equal(renderAfterSalesAction({ order: { ...order, paymentClaims } }), "");
  }
  assert.equal(renderAfterSalesAction({ order: { ...order, payments: [{ id: "all-refund", type: "refund", amount: 126 }] } }), "");
});

test("after-sales entry respects order ownership, delivery scope and saving lock without duplicating a payable refund action", () => {
  for (const override of [
    { canUpdate: false }, { refundAvailable: false },
    { order: { ...order, status: "cancelled" } },
    { shipments: [{ ...shipments[0], status: "shipped" }] },
    { shipments: [{ ...shipments[0], orderId: "another-order" }] },
    { amountDue: 110 },
  ]) assert.equal(renderAfterSalesAction(override), "", JSON.stringify(override));
  assert.match(renderAfterSalesAction({ saving: true }), /disabled=""/);
  assert.match(renderAfterSalesAction({ amountDue: 130 }), />售后退款<\/button>/, "unpaid remainder must not block refund registration");
});

test("legacy orders without payment details choose a configured refund account without rewriting historical fields", () => {
  const legacy = { ...order, source: undefined, shippingFeeMode: undefined, paymentChannel: undefined, paymentAccount: undefined };
  const original = structuredClone(legacy);
  const settings = { paymentMethods: [
    { id: "alipay-current", channel: "alipay", name: "支付宝", account: "当前出账账户", enabled: true },
    { id: "disabled", channel: "wechat", name: "停用微信", account: "停用账户", enabled: false },
    { id: "no-account", channel: "cash", name: "现金", account: "", enabled: true },
  ] };
  const empty = orders.orderRefundPaymentContext(legacy, settings);
  assert.equal(empty.selectMethod, true);
  assert.equal(empty.channel, ""); assert.equal(empty.account, "");
  assert.deepEqual(empty.options.map(method => method.id), ["alipay-current"]);
  const selected = orders.orderRefundPaymentContext(legacy, settings, "alipay-current");
  assert.equal(selected.channel, "alipay"); assert.equal(selected.account, "当前出账账户");
  assert.deepEqual(legacy, original);
});

test("existing legacy refund channel and historical account remain compatible", () => {
  const legacy = { ...order, paymentChannel: "alipay", paymentAccount: "原收款账户", paymentMethodName: "历史支付宝" };
  const settings = { paymentMethods: [{ id: "new", channel: "alipay", name: "当前支付宝", account: "当前账户", enabled: true }] };
  const context = orders.orderRefundPaymentContext(legacy, settings);
  assert.equal(context.selectMethod, false);
  assert.equal(context.channel, "alipay"); assert.equal(context.account, "原收款账户");
  assert.equal(context.methodName, "历史支付宝");
  assert.equal(orders.orderRefundPaymentContext({ ...legacy, paymentAccount: "", paymentChannel: undefined }, settings).selectMethod, true);
  assert.equal(orders.orderRefundPaymentContext({ ...legacy, orderFormSchemaVersion: 4 }, settings).selectMethod, true);
});

test("legacy platform orders missing their recorded channel must select a method even when source implies a platform", () => {
  const settings = { paymentMethods: [{ id: "douyin-current", channel: "douyin", name: "抖音", account: "平台出账账户", enabled: true }] };
  for (const paymentAccount of [undefined, "历史平台账户"]) {
    const legacy = { ...order, source: "平台下单", paymentChannel: undefined, paymentAccount };
    const empty = orders.orderRefundPaymentContext(legacy, settings);
    assert.equal(empty.selectMethod, true);
    assert.equal(empty.channel, ""); assert.equal(empty.account, "");
    assert.deepEqual(empty.options.map(method => method.id), ["douyin-current"]);
    const selected = orders.orderRefundPaymentContext(legacy, settings, "douyin-current");
    assert.equal(selected.selectMethod, true);
    assert.equal(selected.selectedMethod.id, "douyin-current");
    assert.equal(selected.channel, "douyin"); assert.equal(selected.account, "平台出账账户");
    assert.equal(legacy.paymentChannel, undefined);
    assert.equal(legacy.paymentAccount, paymentAccount);
  }
});

test("the refund form payload omits an empty method id for valid legacy accounts but sends an explicit selection", () => {
  const draft = { id: "refund-draft", paymentMethodId: "", amount: 20, time: "2026-11-30T16:00:00", proof: [], notes: "  已实际退款  " };
  const legacy = { ...order, paymentChannel: "alipay", paymentAccount: "历史账户" };
  const settings = { paymentMethods: [{ id: "alipay-current", channel: "alipay", name: "支付宝", account: "当前账户", enabled: true }] };
  const validLegacyContext = orders.orderRefundPaymentContext(legacy, settings);
  const legacyPayload = JSON.parse(JSON.stringify(orders.buildOrderRefundSubmission(draft, validLegacyContext.selectMethod, "refund-version")));
  assert.equal(Object.hasOwn(legacyPayload, "paymentMethodId"), false, "legacy requests must not trigger explicit-method resolution with an empty id");
  assert.deepEqual(legacyPayload, { id: "refund-draft", amount: 20, time: draft.time, proof: [], notes: "已实际退款", expectedVersion: "refund-version" });
  const selection = { ...draft, paymentMethodId: "alipay-current" };
  const missingChannelContext = orders.orderRefundPaymentContext({ ...legacy, paymentChannel: undefined }, settings, selection.paymentMethodId);
  const selectedPayload = JSON.parse(JSON.stringify(orders.buildOrderRefundSubmission(selection, missingChannelContext.selectMethod)));
  assert.equal(selectedPayload.paymentMethodId, "alipay-current");
  assert.equal(draft.paymentMethodId, "");
  assert.equal(draft.notes, "  已实际退款  ");
});

test("refund controls retain difference selection and preserve any already open user draft", async () => {
  const shipping = await readFile(new URL("./OrderShippingSettlementPanel.tsx", import.meta.url), "utf8");
  const choice = await readFile(new URL("./OrderCashierPanel.tsx", import.meta.url), "utf8");
  assert.match(choice, /选择退款类型/); assert.match(choice, /退运费差额 · \{currency\(freight\.toRefund\)\}/);
  assert.match(shipping, /if \(refundOpen\) \{[^]*?return; \}\s*setDraft\(\{ \.\.\.blankRefund\(\), amount: shippingRefundDraftAmount\(summary\)/);
  assert.doesNotMatch(shipping, /setDraft\([^;]*amount: (?:String\()?summary\.actualFee/);
});


test("settled receipts missing pictures have a separate supplement action without another receipt action", () => {
  const payments = [{ id: "receipt-1", amount: 100, time: "2026-12-04T10:00", type: "balance", channel: "bank", account: "原收款账户", verificationStatus: "verified", proof: [] }];
  const balance = renderToStaticMarkup(createElement(cashier.OrderCashierBalanceSummary, { order: { ...order, payments, paymentClaims: [] }, shipments: [], amountDue: 100, netRecorded: 100, onRecordPayment() {} }));
  assert.match(balance, /无应收应付/); assert.doesNotMatch(balance, /<button/);
  const notice = renderToStaticMarkup(createElement(cashier.MissingReceiptProofNotice, { payments, canUpload: true, onUpload() {} }));
  assert.match(notice, /还有 1 笔收款缺少付款图片/); assert.match(notice, /补传付款凭证/);
  assert.match(notice, /只补图片、不增加金额/);
  assert.match(notice, /不要重新登记同一笔收款/);
  assert.match(notice, /原收款账户/);
});

test("receipt supplement preserves ownership and disappears when no evidence is missing", () => {
  const payments = [{ id: "receipt", amount: 100, time: "2026-12-04T10:00", type: "balance" }];
  const readonly = renderToStaticMarkup(createElement(cashier.MissingReceiptProofNotice, { payments, canUpload: false, onUpload() {} }));
  assert.doesNotMatch(readonly, /<button/); assert.match(readonly, /由订单负责人或管理员补传/);
  assert.equal(renderToStaticMarkup(createElement(cashier.MissingReceiptProofNotice, { payments: [], canUpload: true, onUpload() {} })), "");
});
