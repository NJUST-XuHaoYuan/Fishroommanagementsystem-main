import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { paymentProofSummary } from "../../../server/payment-proof-rules.mjs";

let vite, frontend;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  frontend = await vite.ssrLoadModule("/src/app/utils/orderPaymentProof.ts");
});
after(async () => { await vite?.close(); });

const claim = (amount, status = "pending") => ({ amount, status, evidenceAttachments: [{ id: "synthetic-proof" }] });
const payment = (amount, extra = {}) => ({ amount, type: "balance", verificationStatus: "verified", ...extra });
const scenarios = [
  ["no evidence covers no unpaid amount", {}, 100, [0, 0, 100]],
  ["a full pending proof allows delivery without pretending cash arrived", { paymentClaims: [claim(100)] }, 100, [0, 100, 0]],
  ["partial proof leaves a credit balance", { paymentClaims: [claim(40)] }, 100, [0, 40, 60]],
  ["verified cash and pending proofs cover different parts", { payments: [payment(30)], paymentClaims: [claim(40)] }, 100, [30, 40, 30]],
  ["a pending supplemental image cannot cover the same verified receipt twice", {
    payments: [payment(405, { id: "original" })],
    paymentClaims: [{ ...claim(405), matchingPaymentId: "original" }],
  }, 810, [405, 0, 405]],
  ["a paymentId link cannot cover a refunded amount again", {
    payments: [payment(405, { id: "original" }), payment(405, { type: "refund" })],
    paymentClaims: [{ ...claim(405), paymentId: "original" }],
  }, 405, [0, 0, 405]],
  ["a reverse proof link excludes only that claim, not a separate receipt of the same amount", {
    payments: [payment(30, { id: "original", paymentProofClaimId: "supplement" })],
    paymentClaims: [{ ...claim(30), id: "supplement" }, { ...claim(30), id: "separate" }],
  }, 100, [30, 30, 40]],
  ["a pending proof still covers its unverified receipt", {
    payments: [payment(40, { id: "original", verificationStatus: "pending" })],
    paymentClaims: [{ ...claim(40), matchingPaymentId: "original" }],
  }, 100, [0, 40, 60]],
  ["rejected and approved proof metadata cannot itself count as cash", { paymentClaims: [claim(100, "rejected"), claim(100, "approved")] }, 100, [0, 0, 100]],
  ["old verified money remains valid without photographs", { payments: [payment(100, { verificationStatus: undefined })] }, 100, [100, 0, 0]],
  ["pending legacy payment does not become confirmed receipt", { payments: [payment(100, { verificationStatus: "pending" })] }, 100, [0, 0, 100]],
  ["verified refunds reopen the uncovered balance", { payments: [payment(100), payment(20, { type: "refund" })], paymentClaims: [] }, 100, [80, 0, 20]],
  ["claimed evidence cannot cover more than the current unpaid balance", { payments: [payment(75)], paymentClaims: [claim(40)] }, 100, [75, 25, 0]],
];

for (const [label, order, due, expected] of scenarios) test(label, () => {
  for (const summary of [frontend.orderPaymentProofSummary(order, due), paymentProofSummary(order, due)]) {
    assert.deepEqual([summary.verifiedAmount, summary.pendingProofAmount, summary.creditAmount], expected);
    assert.equal(summary.amountDue, due);
  }
});

test("finance merges only a verified supplemental proof with its unique original receipt", () => {
  const receipt = payment(405, { id: "a", channel: "wechat", account: "1", paymentProofClaimId: "image" });
  const proof = { ...claim(405, "approved"), id: "image", channel: "wechat", account: "1", paymentId: "a", matchingPaymentId: "a" };
  const { linkedReceiptSupplements: merge } = frontend;
  assert.equal(merge([receipt, { ...receipt, id: "b" }], [proof]).get("a"), proof);
  assert.equal(merge([receipt, receipt], [proof]).size, 0);
  assert.equal(merge([receipt], [proof, proof]).size, 0);
  for (const extra of [{ amount: 400 }, { account: "2" }, { channel: "cash" }, { matchingPaymentId: "" }, { status: "pending" },
    { status: "rejected" }, { paymentId: "b" }, { evidenceAttachments: [] }]) {
    assert.equal(merge([receipt], [{ ...proof, ...extra }]).size, 0);
  }
  for (const extra of [{ type: "refund" }, { verificationStatus: "pending" }, { paymentProofClaimId: "other" }]) {
    assert.equal(merge([{ ...receipt, ...extra }], [proof]).size, 0);
  }
});
