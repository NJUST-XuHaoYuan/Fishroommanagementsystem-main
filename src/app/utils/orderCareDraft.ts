import type { OrderCare } from "../store";

export function validCareAmount(value: string): boolean {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return false;
  const [yuan, fraction = ""] = value.split(".");
  const cents = Number(yuan + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && Math.round(Number(value) * 100) === cents;
}

export function formFromCare(care?: OrderCare) {
  return {
    fee: care?.fee?.toString() ?? "",
    expiresOn: care?.expiresOn ?? "",
    used: care?.used?.toString() ?? "",
    replacementFees: Array.from({ length: 3 }, (_, i) => care?.replacementFees?.[i]?.toString() ?? ""),
    note: care?.note ?? "",
  };
}

/** 空对象表示只标记已开通。此处仅校验正在填写的备忘，不参与订单校验。 */
export function parseCareDraft(form: ReturnType<typeof formFromCare>): OrderCare | null {
  const { fee, expiresOn, used, replacementFees, note } = form;
  if ([fee, ...replacementFees].some(value => value !== "" && !validCareAmount(value))) return null;
  if (used && (!/^\d+$/.test(used) || !Number.isSafeInteger(Number(used)))) return null;
  if (expiresOn && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) ||
      !Number.isFinite(Date.parse(expiresOn)) || new Date(expiresOn).toISOString().slice(0, 10) !== expiresOn)) return null;
  return {
    ...(fee ? { fee: Number(fee) } : {}),
    ...(expiresOn ? { expiresOn } : {}),
    ...(used ? { used: Number(used) } : {}),
    ...(replacementFees.some(Boolean) ? {
      replacementFees: replacementFees.map(value => value === "" ? null : Number(value)),
    } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
  };
}
