import { isPaymentVerified } from "./payment-utils.mjs";

const list = value => Array.isArray(value) ? value : [];
const cents = value => {
  const amount = Number(value);
  return value !== null && value !== "" && typeof value !== "boolean" && Number.isFinite(amount) && amount >= 0 &&
    Number.isSafeInteger(Math.round(amount * 100)) && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6
    ? Math.round(amount * 100) : null;
};

/** Existing public upload URLs must be raster images, never text, video or bank statement rows. */
export function isReceiptProofImageUrl(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 4096 || /[\u0000-\u0020\\]/.test(value)) return false;
  if (!/^(?:\/uploads\/|https?:\/\/)/i.test(value) || /(?:\.\.|%2e|%2f|%5c|personnel-private|new-customer-evidence|payment-evidence|\/api\/)/i.test(value)) return false;
  try {
    const url = new URL(value, "https://fishroom.invalid");
    return !url.username && !url.password && /\.(?:jpe?g|png|webp|gif|heic|heif)$/i.test(url.pathname);
  } catch { return false; }
}

export function claimHasReceiptImages(claim) {
  return list(claim?.evidenceAttachments).some(image => /^ppe_[a-f0-9]{32}$/.test(image?.id || "") &&
    ["image/jpeg", "image/png", "image/webp"].includes(image?.mime) && Number(image?.size) > 0);
}

// Only server-posted, approved ledger payments replace a receipt image.
export function isStoredValuePayment(payment = {}) {
  return payment?.type === "balance" && payment.recordSource === "stored_value" &&
    payment.channel === "stored_value" && payment.paymentMethodId === "stored_value" &&
    payment.verificationStatus === "verified" && payment.id === "sv_" + payment.storedValueRequestId &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(payment.storedValueRequestId);
}

/** Pending evidence is visible as submitted, but it still cannot complete the order. */
export function receiptPaymentProofState(order = {}, payment = {}) {
  if (isStoredValuePayment(payment)) return "not_required";
  if (payment.type === "refund" || Number(payment.amount) <= 0) return "not_required";
  if (list(payment.proof).some(isReceiptProofImageUrl)) return "complete";
  const claims = list(order.paymentClaims).filter(claim => claimHasReceiptImages(claim) &&
    cents(claim.amount) === cents(payment.amount) && claim.channel === payment.channel && String(claim.account || "").trim() === String(payment.account || "").trim());
  if (claims.some(claim => claim.status === "approved" && claim.paymentId === payment.id && Boolean(payment.id))) return "complete";
  if (claims.some(claim => claim.status === "pending" && claim.matchingPaymentId === payment.id && Boolean(payment.id))) return "pending";
  return "missing";
}

/**
 * Financial completion is separate from shipping permission. amountDue is the
 * final receivable from the shared fee calculation, already including any
 * merchandise/claim adjustment. Refunds are subtracted from receipts only.
 */
export function orderCompletionFinancialCheck(order = {}, amountDue = 0) {
  const reasons = [];
  const due = cents(amountDue);
  let received = 0, refunded = 0, pendingReceiptCount = 0, pendingRefundCount = 0;
  let invalid = due === null;
  for (const payment of list(order.payments)) {
    const amount = cents(payment?.amount);
    if (amount === null) invalid = true;
    if (!isPaymentVerified(payment)) {
      if (payment?.type === "refund") pendingRefundCount += 1;
      else pendingReceiptCount += 1;
    } else if (amount !== null) {
      if (payment?.type === "refund") refunded += amount;
      else received += amount;
    }
  }
  const pendingProofCount = list(order.paymentClaims).filter(claim => claim?.status === "pending").length;
  const missingReceiptProofCount = list(order.payments).filter(payment => receiptPaymentProofState(order, payment) === "missing").length;
  const net = received - refunded;
  const difference = (due ?? 0) - net;
  const outstandingAmount = Math.max(0, difference) / 100;
  const refundDueAmount = Math.max(0, -difference) / 100;
  if (invalid) reasons.push({ code: "INVALID_FINANCIAL_AMOUNT", message: "订单或收退款金额异常，请财务核对后再完成订单" });
  if (missingReceiptProofCount) reasons.push({ code: "RECEIPT_PROOF_MISSING", count: missingReceiptProofCount, message: `还有 ${missingReceiptProofCount} 笔收款缺少图片凭证，请补传并由财务核验后完成订单` });
  if (pendingProofCount) reasons.push({ code: "PAYMENT_PROOF_PENDING", count: pendingProofCount, message: `还有 ${pendingProofCount} 笔付款凭证待财务核验` });
  if (pendingReceiptCount) reasons.push({ code: "RECEIPT_PENDING", count: pendingReceiptCount, message: `还有 ${pendingReceiptCount} 笔收款待财务核验` });
  if (pendingRefundCount) reasons.push({ code: "REFUND_PENDING", count: pendingRefundCount, message: `还有 ${pendingRefundCount} 笔退款待财务核验` });
  if (!invalid && difference > 0) reasons.push({ code: "PAYMENT_SHORTFALL", amount: outstandingAmount, message: `已核验净收款还差 ¥${outstandingAmount.toFixed(2)}，请收齐并核验后完成订单` });
  if (!invalid && difference < 0) reasons.push({ code: "PAYMENT_OVERPAID", amount: refundDueAmount, message: `尚有 ¥${refundDueAmount.toFixed(2)} 应退差额，请登记实际退款并核验后完成订单` });
  return {
    canComplete: reasons.length === 0,
    amountDue: due === null ? 0 : due / 100,
    verifiedReceived: received / 100,
    verifiedRefunded: refunded / 100,
    verifiedNetReceived: net / 100,
    pendingProofCount, pendingReceiptCount, pendingRefundCount, missingReceiptProofCount,
    outstandingAmount, refundDueAmount, reasons,
  };
}
