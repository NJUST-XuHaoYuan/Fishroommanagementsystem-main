import { authHeaders, authJsonHeaders, getValidAuthSession } from "./authSession.ts";

export function serviceWechatError(value: string) {
  const id = value.trim();
  if (!id) return "";
  if (id.length > 64) return "客服微信号最多 64 个字符";
  if (!/^[a-zA-Z0-9_.-]+$/.test(id) || !/[a-zA-Z0-9]/.test(id)) {
    return "至少包含一个字母或数字，可使用下划线、短横线和英文句点，不能有空格";
  }
  return "";
}

// Never post an open form with a different account's token after a tab switches users.
export async function requestServiceWechat(username: string, draft?: string): Promise<string> {
  const serviceWechatId = draft?.trim();
  const saving = serviceWechatId !== undefined;
  const error = serviceWechatError(serviceWechatId ?? "");
  if (error) throw new Error(error);
  const session = getValidAuthSession();
  if (!session?.token || session.username !== username) throw new Error("登录状态已变更，请刷新页面后重试");
  const response = await fetch("/api/personnel/service-wechat", {
    cache: "no-store",
    method: saving ? "POST" : "GET",
    headers: saving ? authJsonHeaders() : authHeaders(),
    body: saving ? JSON.stringify({ serviceWechatId }) : undefined,
  }).catch(() => { throw new Error("网络连接失败，请稍后重试"); });
  const result = await response.json().catch(() => null);
  if (session.token !== getValidAuthSession()?.token || response.status === 401) {
    throw new Error("登录状态已变更，请刷新页面后重试");
  }
  if (!response.ok || result?.ok !== true || typeof result.serviceWechatId !== "string"
    || serviceWechatError(result.serviceWechatId) || (saving && result.serviceWechatId !== serviceWechatId)) {
    const message = typeof result?.error === "string" && result.error;
    throw new Error(message || (saving ? "客服微信号保存失败，请重试" : "客服微信号加载失败，请重试"));
  }
  return result.serviceWechatId;
}
