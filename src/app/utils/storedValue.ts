import { createOrderFollowupMutationId } from "./orderFollowups.ts";

// Keep the wire amount in integer fen. Never round pasted amounts.
export function parseBalanceFen(text: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

export function storedValueMoney(fen: number) {
  return "¥" + Math.floor(fen / 100).toLocaleString("zh-CN") + "." + String(fen % 100).padStart(2, "0");
}

export function createStoredValueMutationId() {
  try { return createOrderFollowupMutationId(); }
  catch { throw new Error("当前浏览器无法生成储值申请编号，请刷新或更换浏览器后重试。"); }
}
