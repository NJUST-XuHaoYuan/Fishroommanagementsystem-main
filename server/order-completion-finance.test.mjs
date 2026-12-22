import test from "node:test";
import assert from "node:assert/strict";
import { orderCompletionFinancialCheck as check } from "./order-completion-finance.mjs";

const receipt = (amount, verificationStatus = "verified") => ({ type: "balance", amount, verificationStatus, proof: ["/uploads/receipt.png"] });
const refund = (amount, verificationStatus = "verified") => ({ type: "refund", amount, verificationStatus });

test("only a verified, ledger-linked stored value receipt is exempt from the image check", () => {
  const id = "00000123-0000-4000-8000-000000000001";
  const payment = { ...receipt(10), proof: [], id: "sv_" + id, storedValueRequestId: id,
    channel: "stored_value", paymentMethodId: "stored_value", recordSource: "stored_value" };
  assert.equal(check({ payments: [payment] }, 10).canComplete, true);
  for (const change of [{ id: "mismatch" }, { channel: "cash" }, { recordSource: "finance" },
    { paymentMethodId: "wechat" }, { verificationStatus: "pending" }, { storedValueRequestId: "" }]) {
    assert.equal(check({ payments: [{ ...payment, ...change }] }, 10).missingReceiptProofCount, 1);
  }
});

test("verified net receipts must equal the final receivable, to the cent", () => {
  assert.equal(check({ payments: [receipt(0.1), receipt(0.2)] }, 0.3).canComplete, true);
  assert.equal(check({ payments: [receipt(999.99)] }, 1000).outstandingAmount, 0.01);
  assert.equal(check({ payments: [receipt(1000.01)] }, 1000).refundDueAmount, 0.01);
  assert.equal(check({ payments: [] }, 0).canComplete, true);
  const value = check({ payments: [receipt(1000), refund(100)] }, 900);
  assert.equal(value.canComplete, true); assert.equal(value.verifiedReceived, 1000);
  assert.equal(value.verifiedRefunded, 100); assert.equal(value.verifiedNetReceived, 900);
  assert.equal(check({ payments: [receipt(1000), refund(100)] }, 1000).outstandingAmount, 100);
});

test("each pending financial record blocks even if verified money already equals due", () => {
  for (const [extra, code] of [
    [{ payments: [receipt(1000), receipt(5, "pending")] }, "RECEIPT_PENDING"],
    [{ payments: [receipt(1000), refund(5, "pending")] }, "REFUND_PENDING"],
    [{ payments: [receipt(1000)], paymentClaims: [{ status: "pending", matchingPaymentId: "receipt" }] }, "PAYMENT_PROOF_PENDING"],
  ]) {
    const result = check(extra, 1000); assert.equal(result.canComplete, false);
    assert.equal(result.reasons[0].code, code); assert.equal(result.verifiedNetReceived, 1000);
  }
  assert.equal(check({ payments: [receipt(1000)], paymentClaims: [{ status: "rejected" }, { status: "approved" }] }, 1000).canComplete, true);
});

test("legacy verified records need image evidence while invalid amounts fail closed", () => {
  assert.equal(check({ payments: [{ type: "balance", amount: 1000 }] }, 1000).canComplete, false);
  assert.equal(check({ payments: [{ type: "balance", amount: 1000, proof: ["/uploads/receipt.png"] }] }, 1000).canComplete, true);
  for (const amount of [NaN, Infinity, -1, 1.001, null, "", true, Number.MAX_SAFE_INTEGER]) {
    assert.equal(check({ payments: [] }, amount).reasons[0].code, "INVALID_FINANCIAL_AMOUNT");
    assert.equal(check({ payments: [{ type: "balance", amount }] }, 0).reasons[0].code, "INVALID_FINANCIAL_AMOUNT");
  }
});


test("bank data, attachment placeholders and mismatched claims do not count as receipt image evidence", () => {
  const payment = { id: "p1", type: "balance", amount: 1000, channel: "bank", account: "bank-account", verificationStatus: "verified", recordSource: "statement", statementId: "bank-row" };
  const claim = { id: "claim", status: "approved", amount: 1000, channel: "bank", account: "bank-account", paymentId: "p1", evidenceAttachments: [{id: `ppe_${"a".repeat(32)}`,mime:"image/jpeg",size:100}] };
  for (const proof of [[], [""], ["bank-row"], ["/uploads/bank.csv"], ["/uploads/video.mp4"], ["data:text/html;base64,eA=="], ["/uploads/../secret.png"]]) assert.equal(check({ payments: [{...payment,proof}] },1000).missingReceiptProofCount,1);
  assert.equal(check({payments:[payment],paymentClaims:[claim]},1000).canComplete,true);
  for (const modified of [{...claim,amount:900},{...claim,channel:"cash"},{...claim,account:"other"},{...claim,paymentId:"other"},{...claim,evidenceAttachments:[]},{...claim,status:"rejected"}]) assert.equal(check({payments:[payment],paymentClaims:[modified]},1000).missingReceiptProofCount,1);
  const pending={...claim,status:"pending",paymentId:"",matchingPaymentId:"p1"};
  const result=check({payments:[payment],paymentClaims:[pending]},1000);assert.equal(result.missingReceiptProofCount,0);assert.equal(result.canComplete,false);assert.equal(result.pendingProofCount,1);
  assert.equal(check({payments:[]},0).canComplete,true);
});
