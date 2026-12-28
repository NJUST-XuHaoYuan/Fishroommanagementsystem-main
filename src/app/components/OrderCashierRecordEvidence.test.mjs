import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, Detail, count, entries;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ CashierEntryDetail: Detail, cashierEntryEvidenceCount: count } = await vite.ssrLoadModule("/src/app/components/OrderCashierPanel.tsx"));
  ({ orderCashierEntries: entries } = await vite.ssrLoadModule("/src/app/utils/orderCashier.ts"));
});
after(async () => { await vite?.close(); });
const attachment = (id, originalName = `${id}.jpg`) => ({ id, originalName, mime: "image/jpeg", size: 100, createdAt: "2026-12-06T09:00:00+08:00" });
const claim = (id, extra = {}) => ({ id, amount: 100, status: "pending", time: "2026-12-06T09:00:00+08:00", submittedAt: "2026-12-06T09:01:00+08:00", submittedBy: "sales", channel: "wechat", account: "account", evidenceAttachments: [attachment(id)], ...extra });
const payment = (id, extra = {}) => ({ id, amount: 100, type: "balance", time: "2026-12-06T09:00:00+08:00", proof: [], ...extra });
const render = (entry, props = {}) => renderToStaticMarkup(createElement(Detail, { orderId: "order", entry, canViewStoredProof: false, ...props }));

test("a pending receipt shows its images inside the selected record with no verification controls", () => {
  const proof = claim("current-proof");
  const [entry] = entries({ payments: [], paymentClaims: [proof] });
  const html = render(entry, { authorizedClaims: [proof], canViewStoredProof: true });
  assert.match(html, /本笔付款凭证/);
  assert.match(html, /current-proof\.jpg/);
  assert.match(html, /待财务核验/);
  assert.doesNotMatch(html, /见下方|<textarea|>核验通过<|>驳回凭证</);
  assert.equal(count(entry, [proof]), 1);
});

test("public claim metadata cannot expose filenames or evidence while unauthorized detail is absent", () => {
  const proof = claim("sensitive-proof");
  const [entry] = entries({ payments: [], paymentClaims: [proof] });
  const html = render(entry);
  assert.doesNotMatch(html, /sensitive-proof|未上传图片凭证|暂无可查看/);
  assert.match(html, /当前账号权限加载/);
  assert.equal(count(entry), 0);
});

test("only the current rejected claim offers resubmission and its reason remains read-only", () => {
  const rejected = claim("rejected-proof", { status: "rejected", rejectionReason: "金额不清楚", reviewedBy: "finance", reviewedAt: "2026-12-06T10:00:00+08:00" });
  const [entry] = entries({ payments: [], paymentClaims: [rejected] });
  const readonly = render(entry, { authorizedClaims: [rejected], canViewStoredProof: true });
  assert.match(readonly, /驳回原因：金额不清楚/);
  assert.match(readonly, /finance/);
  assert.doesNotMatch(readonly, /补充正确凭证并重提/);
  assert.match(render(entry, { authorizedClaims: [rejected], canViewStoredProof: true, onResubmit: () => {} }), /min-h-\[44px\].*补充正确凭证并重提/s);
  const pending = claim("new-proof", { matchingPaymentId: "receipt" });
  const historical = { ...rejected, matchingPaymentId: "receipt" };
  const [linkedEntry] = entries({ payments: [payment("receipt")], paymentClaims: [historical, pending] });
  const linkedHtml = render(linkedEntry, { authorizedClaims: [historical, pending], canViewStoredProof: true, onResubmit: () => {} });
  assert.match(linkedHtml, /rejected-proof\.jpg/);
  assert.match(linkedHtml, /new-proof\.jpg/);
  assert.doesNotMatch(linkedHtml, /补充正确凭证并重提/);
});

test("private shipping refund images attach only to the matching refund payment ID", () => {
  const refund = payment("refund", { type: "refund", refundCategory: "shipping_fee", verificationStatus: "pending", evidenceAttachments: [attachment("refund-proof")] });
  const [entry] = entries({ payments: [refund] });
  const html = render(entry, { authorizedRefunds: [refund] });
  assert.match(html, /本笔退款凭证/);
  assert.match(html, /refund-proof\.jpg/);
  assert.equal(count(entry, undefined, [refund]), 1);
  assert.doesNotMatch(render(entry), /refund-proof\.jpg/);
  assert.doesNotMatch(render(entry, { authorizedRefunds: [{ ...refund, id: "other" }] }), /refund-proof\.jpg/);
  assert.equal(count(entry), 0);
});

test("legacy receipts and ordinary refunds keep their own authorized preview inside the record", () => {
  for (const type of ["balance", "refund"]) {
    const [entry] = entries({ payments: [payment("legacy", { type, proof: ["/api/media/legacy.jpg"] })] });
    assert.equal(count(entry), 0);
    assert.equal(count(entry, undefined, undefined, true), 1);
    assert.doesNotMatch(render(entry), /预览收款凭证|预览退款凭证/);
    const html = render(entry, { canViewStoredProof: true });
    assert.match(html, type === "refund" ? /预览退款凭证 1/ : /预览收款凭证 1/);
    assert.equal((html.match(/<button\b/g) || []).length, 1, "one enabled preview trigger, without nested buttons");
    assert.doesNotMatch(html, /<button[^>]*\sdisabled(?:=""|\s|>)/);
  }
});
