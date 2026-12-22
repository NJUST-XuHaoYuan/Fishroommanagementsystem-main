import { authHeaders, authJsonHeaders, getValidAuthSession } from "./authSession.ts";

export type ServiceContact = { serviceWechatId: string; serviceNickname: string };

export function serviceWechatError(value: string) {
  const id = value.trim();
  if (!id) return "";
  if (id.length > 64) return "客服微信号最多 64 个字符";
  if (!/^[a-zA-Z0-9_.-]+$/.test(id) || !/[a-zA-Z0-9]/.test(id)) {
    return "至少包含一个字母或数字，可使用下划线、短横线和英文句点，不能有空格";
  }
  return "";
}

export function serviceNicknameError(value: string) {
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return "客服昵称不能包含换行或不可见字符";
  if ([...value.trim()].length > 16) return "客服昵称最多 16 个字符";
  return "";
}

// Never post an open form with a different account's token after a tab switches users.
export async function requestServiceWechat(username: string, draft?: ServiceContact): Promise<ServiceContact> {
  const saving = draft !== undefined;
  const serviceWechatId = draft?.serviceWechatId.trim() ?? "";
  const serviceNickname = draft?.serviceNickname.trim() ?? "";
  const error = serviceWechatError(serviceWechatId) || serviceNicknameError(draft?.serviceNickname ?? "");
  if (error) throw new Error(error);
  if (serviceNickname && !serviceWechatId) throw new Error("请先填写客服微信号");
  const session = getValidAuthSession();
  if (!session?.token || session.username !== username) throw new Error("登录状态已变更，请刷新页面后重试");
  const response = await fetch("/api/personnel/service-wechat", {
    cache: "no-store",
    method: saving ? "POST" : "GET",
    headers: saving ? authJsonHeaders() : authHeaders(),
    body: saving ? JSON.stringify({ serviceWechatId, serviceNickname }) : undefined,
  }).catch(() => { throw new Error("网络连接失败，请稍后重试"); });
  const result = await response.json().catch(() => null);
  if (session.token !== getValidAuthSession()?.token || response.status === 401) {
    throw new Error("登录状态已变更，请刷新页面后重试");
  }
  // Old servers can still supply the saved ID. A write must confirm both values.
  const nickname = !saving && result?.serviceNickname === undefined ? "" : result?.serviceNickname;
  if (!response.ok || result?.ok !== true || typeof result.serviceWechatId !== "string"
    || serviceWechatError(result.serviceWechatId) || typeof nickname !== "string" || serviceNicknameError(nickname)
    || (!result.serviceWechatId.trim() && nickname.trim())
    || (saving && (result.serviceWechatId !== serviceWechatId || nickname !== serviceNickname))) {
    const message = typeof result?.error === "string" && result.error;
    throw new Error(message || (saving ? "客服信息保存失败，请重试" : "客服信息加载失败，请重试"));
  }
  return { serviceWechatId: result.serviceWechatId.trim(), serviceNickname: nickname.trim() };
}
