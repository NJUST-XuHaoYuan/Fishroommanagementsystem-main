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

export type ServiceContact = { personnelId: string; name: string; serviceWechatId: string };
const personal = "/api/personnel/service-wechat";
const directory = "/api/customers/service-owners/contacts";

// Never post an open form with a different account's token after a tab switches users.
async function request(username: string, path: string, change?: {
  serviceWechatId: string; expectedServiceWechatId?: string; personnelId?: string;
}) {
  const error = serviceWechatError(change?.serviceWechatId ?? "");
  if (error) throw new Error(error);
  const session = getValidAuthSession();
  if (!session?.token || session.username !== username) throw new Error("登录状态已变更，请刷新页面后重试");
  if (path === directory && session.role !== "admin") throw new Error("仅管理员可以管理客服微信号");
  const response = await fetch(path, {
    cache: "no-store",
    method: change ? "POST" : "GET",
    headers: change ? authJsonHeaders() : authHeaders(),
    body: change ? JSON.stringify(change) : undefined,
    signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new Error("网络连接失败，请稍后重试"); });
  const result = await response.json().catch(() => null);
  if (session.token !== getValidAuthSession()?.token || response.status === 401) {
    throw new Error("登录状态已变更，请刷新页面后重试");
  }
  if (!response.ok || result?.ok !== true || (change && result.serviceWechatId !== change.serviceWechatId)) {
    const message = typeof result?.error === "string" && result.error;
    throw new Error(message || (change ? "客服微信号保存失败，请重试" : "客服微信号加载失败，请重试"));
  }
  return result;
}

export async function requestServiceWechat(username: string, draft?: string, previous?: string): Promise<string> {
  const result = await request(username, personal, draft === undefined ? undefined :
    { serviceWechatId: draft.trim(), expectedServiceWechatId: previous });
  if (typeof result.serviceWechatId !== "string" || serviceWechatError(result.serviceWechatId)) {
    throw new Error("客服微信号加载失败，请重试");
  }
  return result.serviceWechatId;
}

export async function loadServiceContacts(username: string): Promise<ServiceContact[]> {
  const { contacts } = await request(username, directory);
  if (!Array.isArray(contacts) || contacts.some(row => !row || typeof row.personnelId !== "string" || !row.personnelId ||
    typeof row.name !== "string" || !row.name || typeof row.serviceWechatId !== "string" || serviceWechatError(row.serviceWechatId)) ||
    new Set(contacts.map(row => row.personnelId)).size !== contacts.length) {
    throw new Error("客服微信信息不完整，请刷新重试");
  }
  return contacts;
}

export async function updateServiceContact(username: string, row: ServiceContact, draft: string): Promise<string> {
  const result = await request(username, directory, {
    personnelId: row.personnelId, expectedServiceWechatId: row.serviceWechatId, serviceWechatId: draft.trim(),
  });
  if (result.personnelId !== row.personnelId) throw new Error("客服已变化，请刷新后重新核对");
  return result.serviceWechatId;
}
