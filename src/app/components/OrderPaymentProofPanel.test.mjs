import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, Panel, Feedback, Header, retryDraft;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ OrderPaymentProofPanel: Panel, PaymentProofSubmissionFeedback: Feedback, PaymentProofClaimHeader: Header } = await vite.ssrLoadModule("/src/app/components/OrderPaymentProofPanel.tsx"));
  ({ rejectedPaymentProofDraft: retryDraft } = await vite.ssrLoadModule("/src/app/components/OrderPaymentProofPanel.tsx"));
});
after(async () => { await vite?.close(); });
const render = props => renderToStaticMarkup(createElement(Feedback, props));

test("submission errors announce failed submission and expose each field correction", () => {
  const markup = render({ issues: [{ field: "paymentMethodId", message: "请选择付款方式与收款账户。" }, { field: "attachments", message: "请上传付款图片。" }], onFocusField() {} });
  assert.match(markup, /role="alert"/); assert.match(markup, /本次付款尚未提交/);
  assert.match(markup, /请选择付款方式与收款账户/); assert.match(markup, /请上传付款图片/);
  assert.equal((markup.match(/<button /g) || []).length, 2);
  assert.doesNotMatch(markup, /role="status"/);
});

test("server rejection is visible in the same submission summary", () => {
  const markup = render({ error: "同一张付款凭证已提交，请勿重复登记" });
  assert.match(markup, /role="alert"/); assert.match(markup, /同一张付款凭证已提交/);
  assert.doesNotMatch(markup, /<button/);
});

test("successful submission announces exact submitted amount as pending verification", () => {
  const markup = render({ submittedAmount: 126.5 });
  assert.match(markup, /role="status" aria-live="polite"/);
  assert.match(markup, /已提交 ¥126\.50，等待财务核验/);
  assert.doesNotMatch(markup, /role="alert"|核验通过|确认到账/);
  assert.equal(render({}), "");
});

test("cashier proof panel imports and renders its safe loading state without private data", () => {
  const markup = renderToStaticMarkup(createElement(Panel, { orderId: "synthetic-order", presentation: "cashier" }));
  assert.match(markup, /正在加载付款凭证/);
  assert.doesNotMatch(markup, /收款登记与凭证核验|核验通过|驳回凭证|已提交 ¥|<input|付款图片凭证/);
});

test("retry keeps claim version and original receipt binding without reusing rejected evidence", () => {
  const claim = { id: "claim-1", status: "rejected", version: 7, purpose: "shipping_fee", amount: 16,
    time: "2026-12-05T13:51:30", paymentMethodId: "bank", matchingPaymentId: "receipt-1",
    externalTransactionNo: "txn-1", notes: "补正凭证", evidenceAttachments: [{ id: "old-evidence" }] };
  const draft = retryDraft(claim);
  assert.equal(draft.claimId, "claim-1"); assert.equal(draft.expectedVersion, 7);
  assert.equal(draft.matchingPaymentId, "receipt-1"); assert.equal(draft.paymentMethodId, "existing-payment:receipt-1");
  assert.equal(draft.amount, "16"); assert.equal(draft.time, "2026-12-05T13:51"); assert.equal(draft.purpose, "shipping_fee");
  assert.deepEqual(draft.attachments, []); assert.equal(claim.evidenceAttachments.length, 1);
  assert.equal(retryDraft({ ...claim, matchingPaymentId: undefined }).paymentMethodId, "bank");
});

const linkedClaim = {
  id: "proof-1", paymentId: "p1", matchingPaymentId: "p1", status: "approved",
  time: "2026-12-15T17:14", submittedAt: "2026-12-15T17:15:14", amount: 405, account: "测试账户", submittedBy: "test",
};
const receipts = [
  { id: "other", amount: 405, time: "2026-11-01T08:00", account: "OTHER_ACCOUNT" },
  { id: "p1", amount: 405, time: "2026-12-14T21:08:02", verifiedBy: "OTHER_VERIFIER" },
];
const header = (changes, props) => renderToStaticMarkup(createElement(Header, { finance: true, receipts, claim: { ...linkedClaim, ...changes }, ...props }));

test("finance identifies a supplemental proof as the same receipt and separates receipt time from upload time", () => {
  const markup = header();
  assert.match(markup, /已关联收款流水，未重复入账/);
  assert.match(markup, /原收款时间 2026-12-14 21:08/);
  assert.match(markup, /补传时间 2026-12-15 17:15/);
  assert.match(markup, /凭证金额 ¥405\.00/);
  assert.equal((markup.match(/¥405\.00/g) || []).length, 1);
  assert.doesNotMatch(markup, /17:14|2026-11-01|OTHER_ACCOUNT|OTHER_VERIFIER/);
  const missing = header({}, { receipts: [receipts[0]] });
  assert.match(missing, /原收款时间 见对应流水/);
  assert.doesNotMatch(missing, /17:14|2026-11-01/);
});

test("pending, rejected, newly posted and non-finance views do not claim a supplemental receipt", () => {
  for (const status of ["pending", "rejected"]) {
    const markup = header({ status });
    assert.doesNotMatch(markup, /已关联收款流水|2026-12-14|补传时间/);
    assert.match(markup, /付款时间 2026-12-15 17:14/);
  }
  assert.doesNotMatch(header({ matchingPaymentId: undefined }), /未重复入账|补传时间/);
  assert.doesNotMatch(header({}, { finance: false }), /已关联收款流水|2026-12-14|补传时间/);
});
