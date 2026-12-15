import type { Order, PaymentChannel, PaymentRecord } from "../store";
import { isPaymentVerified } from "../store";
import { authHeaders } from "./authSession";
import { getRegisteredOrderCashSummary } from "./shippingSettlement";
import { normalizeNewCustomerEvidence, type NewCustomerEvidenceAttachment } from "./newCustomerEvidence";

export type PaymentProofClaim = {
  id: string; version: number; status: "pending" | "approved" | "rejected";
  amount: number; time: string; paymentMethodId: string; paymentMethodName?: string;
  purpose?: "order" | "shipping_fee"; shippingAmount?: number; matchingPaymentId?: string;
  channel: PaymentChannel; account: string; externalTransactionNo?: string; notes?: string;
  evidenceAttachments: NewCustomerEvidenceAttachment[]; submittedBy: string; submittedAt: string;
  reviewedBy?: string; reviewedAt?: string; rejectionReason?: string; paymentId?: string;
};
export type PaymentProofSummary = { amountDue: number; verifiedAmount: number; pendingProofAmount: number; creditAmount: number; status?: string };
export type PaymentProofDetail = {
  ok: true; orderId: string; claims: PaymentProofClaim[]; canSubmit: boolean; canReview: boolean;
  paymentMethods: { id: string; name: string; channel: PaymentChannel; account: string }[];
  eligiblePayments: PaymentRecord[]; summary: PaymentProofSummary; reviewToken: string;
  linkableProofPayments?: PaymentRecord[];
  receiptCandidates?: Pick<PaymentRecord, "id" | "type" | "amount" | "shippingAmount" | "channel" | "account" | "time" | "paymentMethodId" | "paymentMethodName" | "externalTransactionNo" | "notes">[];
  shippingSettlement?: import("./shippingSettlement").ShippingSettlementSummary;
};

// Collapse a supplemental proof only when both records explicitly identify
// one another. Equal amounts, channels or timestamps alone are insufficient.
export function linkedReceiptSupplements(payments: PaymentRecord[], claims: PaymentProofClaim[]) {
  const result = new Map<string, PaymentProofClaim>();
  for (const claim of claims) {
    if (!claim.id || claim.status !== "approved" || !claim.paymentId || claim.matchingPaymentId !== claim.paymentId ||
        !claim.evidenceAttachments?.length || claims.filter(row => row.id === claim.id).length !== 1) continue;
    const matches = payments.filter(row => row.id === claim.paymentId);
    const payment = matches[0];
    if (matches.length !== 1 || payment.type === "refund" || !isPaymentVerified(payment) || payment.paymentProofClaimId !== claim.id ||
        payment.amount !== claim.amount || payment.channel !== claim.channel || payment.account !== claim.account) continue;
    result.set(payment.id, claim);
  }
  return result;
}

export function orderPaymentProofSummary(order: Pick<Order, "payments" | "paymentClaims">, amountDue: number): PaymentProofSummary {
  const money = (value: number) => Math.round(Math.max(0, value) * 100) / 100;
  const verifiedPayments = (order.payments ?? []).filter(isPaymentVerified);
  const verifiedAmount = money(verifiedPayments.reduce((sum, payment) => sum + (payment.type === "refund" ? -1 : 1) * Number(payment.amount || 0), 0));
  const due = money(amountDue);
  // Match the API: exclude supplements only for receipts already counted above.
  const { pendingProofAmount: submitted } = getRegisteredOrderCashSummary({
    payments: verifiedPayments,
    paymentClaims: (order.paymentClaims ?? []).filter(claim => claim.evidenceAttachments?.length > 0),
  });
  const pendingProofAmount = money(Math.min(Math.max(0, due - verifiedAmount), submitted));
  return { amountDue: due, verifiedAmount, pendingProofAmount, creditAmount: money(due - verifiedAmount - pendingProofAmount) };
}

const endpoint = (id: string) => `/api/orders/payment-proof/evidence/${encodeURIComponent(id)}`;
async function checked(response: Response, fallback: string) {
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(result.error || fallback);
  return result;
}
export async function uploadPaymentEvidence(orderId: string, file: File, signal: AbortSignal, onProgress: (percent: number) => void): Promise<NewCustomerEvidenceAttachment> {
  onProgress(0);
  const response = await fetch(`/api/orders/payment-proof/evidence?orderId=${encodeURIComponent(orderId)}`, { method: "POST", headers: { ...authHeaders(), "Content-Type": file.type, "x-file-name": encodeURIComponent(file.name) }, body: file, signal });
  const result = await checked(response, "付款凭证上传失败，请重试。");
  const attachment = normalizeNewCustomerEvidence([result.attachment])[0];
  if (!attachment) throw new Error("服务器未返回有效的凭证，请重新上传。");
  onProgress(100); return attachment;
}
export async function fetchPaymentEvidence(id: string, signal: AbortSignal) {
  const response = await fetch(endpoint(id), { headers: authHeaders(), signal, cache: "no-store" });
  if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || "付款凭证读取失败。"); }
  const blob = await response.blob();
  if (!["image/jpeg", "image/png", "image/webp"].includes(blob.type) || blob.size <= 0) throw new Error("付款凭证格式异常，请联系财务核对。");
  return blob;
}
export async function deletePaymentEvidence(id: string, signal: AbortSignal) {
  await checked(await fetch(endpoint(id), { method: "DELETE", headers: authHeaders(), signal }), "付款凭证删除失败。");
}
