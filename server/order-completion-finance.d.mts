export type OrderCompletionFinancialReason = {
  code: "INVALID_FINANCIAL_AMOUNT" | "RECEIPT_PROOF_MISSING" | "PAYMENT_PROOF_PENDING" | "RECEIPT_PENDING" | "REFUND_PENDING" | "PAYMENT_SHORTFALL" | "PAYMENT_OVERPAID";
  message: string;
  amount?: number;
  count?: number;
};
export type OrderCompletionFinancialCheck = {
  canComplete: boolean;
  amountDue: number;
  verifiedReceived: number;
  verifiedRefunded: number;
  verifiedNetReceived: number;
  missingReceiptProofCount: number;
  pendingProofCount: number;
  pendingReceiptCount: number;
  pendingRefundCount: number;
  outstandingAmount: number;
  refundDueAmount: number;
  reasons: OrderCompletionFinancialReason[];
};
type ReceiptProofPayment = { id?: string; amount?: number; type?: string; verificationStatus?: string; proof?: string[]; channel?: string; account?: string };
type ReceiptProofClaim = { id?: string; amount?: number; status?: string; paymentId?: string; matchingPaymentId?: string; channel?: string; account?: string; evidenceAttachments?: Array<{ id?: string; mime?: string; size?: number }> };
export function isReceiptProofImageUrl(value: unknown): boolean;
export function isStoredValuePayment(payment?: ReceiptProofPayment & { recordSource?: string; paymentMethodId?: string; storedValueRequestId?: string }): boolean;
export function claimHasReceiptImages(claim?: ReceiptProofClaim): boolean;
export function receiptPaymentProofState(order?: { paymentClaims?: ReceiptProofClaim[] }, payment?: ReceiptProofPayment): "not_required" | "missing" | "pending" | "complete";
export function orderCompletionFinancialCheck(order?: {
  payments?: ReceiptProofPayment[];
  paymentClaims?: ReceiptProofClaim[];
}, amountDue?: number): OrderCompletionFinancialCheck;
