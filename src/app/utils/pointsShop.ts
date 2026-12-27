import type { User } from "../store";
import { authHeaders, authJsonHeaders } from "./authSession.ts";
import { isNewCustomerSessionCurrent, type NewCustomerSession } from "./newCustomerEvidence.ts";

type ProductFields = {
  name: string; description: string; points: number; stock: number; enabled: boolean; sortOrder: number;
};
export type ShopItem = ProductFields & { id: string; revision: number; imageUrl: string };
export type Redemption = {
  id: string; itemId: string; itemName: string; points: number; customerId: string;
  customerName: string; memberNo: string; status: "pending" | "fulfilled" | "cancelled";
  createdAt: string; completedAt: string | null; note: string; handledBy: string; blockReason?: string;
};
export type ShopData = { items: ShopItem[]; redemptions: Redemption[]; canManage: boolean };
export type ReviewAction = Exclude<Redemption["status"], "pending">;
export type ShopChange = {
  kind: "item"; body: ProductFields & { mutationId: string; id?: string; revision?: number; imageData?: string };
} | {
  kind: "review"; id: string; body: { action: ReviewAction; note: string };
};
export type ShopSession = { session: NewCustomerSession | null; user: User };
const base = "/api/customers/points-shop";
const imagePath = /^\/api\/customers\/points-shop\/images\/[a-f\d-]{36}$/i;
const imageLimit = 100 * 1024;

export function productFields(data: FormData, item?: ShopItem, imageData?: string) {
  const name = String(data.get("name") || "").trim();
  const description = String(data.get("description") || "").trim();
  if (!name || name.length > 60) throw new Error("请填写 60 字以内的商品名称。");
  if (description.length > 500) throw new Error("商品说明请控制在 500 字以内。");
  function integer(field: string, label: string, min: number, max: number) {
    const value = String(data.get(field) || "").trim();
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
      throw new Error(label + "需填写 " + min + " 至 " + max + " 之间的整数。");
    }
    return Number(value);
  }
  return {
    name, description, points: integer("points", "所需积分", 1, 1_000_000),
    stock: integer("stock", "可兑库存", 0, 1_000_000), sortOrder: integer("sortOrder", "排序", 0, 9999),
    enabled: data.has("enabled"),
    ...(item ? { id: item.id, revision: item.revision } : {}),
    ...(imageData !== undefined ? { imageData } : {}),
  };
}

function validItem(item: ShopItem) {
  return Boolean(item?.id && typeof item.name === "string" && typeof item.description === "string"
    && Number.isSafeInteger(item.points) && item.points > 0 && Number.isSafeInteger(item.stock) && item.stock >= 0
    && typeof item.enabled === "boolean" && Number.isSafeInteger(item.revision) && item.revision > 0
    && Number.isSafeInteger(item.sortOrder) && (item.imageUrl === "" || imagePath.test(item.imageUrl)));
}

function validRedemption(entry: Redemption) {
  return Boolean(entry?.id && entry.customerId && typeof entry.itemName === "string"
    && Number.isSafeInteger(entry.points) && entry.points > 0 && typeof entry.customerName === "string"
    && typeof entry.memberNo === "string" && Number.isFinite(Date.parse(entry.createdAt))
    && (entry.completedAt === null || Number.isFinite(Date.parse(entry.completedAt)))
    && typeof entry.note === "string" && typeof entry.handledBy === "string"
    && (entry.blockReason === undefined || typeof entry.blockReason === "string")
    && ["pending", "fulfilled", "cancelled"].includes(entry.status));
}

function checkSession({ session, user }: ShopSession) {
  if (!isNewCustomerSessionCurrent(session, user)) throw new Error("登录状态已变化，请重新登录。");
}

export class ShopRequestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function requestShop(viewer: ShopSession, signal: AbortSignal, change?: ShopChange): Promise<ShopData | null> {
  checkSession(viewer);
  const path = change?.kind === "item" ? "/items" : change ? "/redemptions/" + encodeURIComponent(change.id) + "/review" : "";
  const response = await fetch(base + path, {
    method: change ? "POST" : "GET", headers: change ? authJsonHeaders() : authHeaders(),
    body: change ? JSON.stringify(change.body) : undefined, cache: "no-store", signal, redirect: "error",
  });
  const body = await response.json().catch(() => null);
  checkSession(viewer);
  if (response.status === 401) throw new ShopRequestError("登录已过期，请重新登录。", 401);
  if (!response.ok || body?.ok !== true) {
    throw new ShopRequestError(typeof body?.error === "string" ? body.error : "商城暂时不可用，请稍后重试。", response.status);
  }
  if (change) return null;
  if (typeof body.canManage !== "boolean" || !Array.isArray(body.items) || !body.items.every(validItem)
    || !Array.isArray(body.redemptions) || !body.redemptions.every(validRedemption)) {
    throw new Error("商城数据不完整，请重新加载。");
  }
  return { items: body.items, redemptions: body.redemptions, canManage: body.canManage };
}

// Never attach the management token to arbitrary image URLs or redirects.
export async function loadShopImage(path: string, viewer: ShopSession, signal: AbortSignal) {
  if (!imagePath.test(path)) throw new Error("图片地址无效。");
  checkSession(viewer);
  const response = await fetch(path, { headers: authHeaders(), signal, redirect: "error" });
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== "image/jpeg") throw new Error("图片不可用。");
  const image = await response.blob();
  checkSession(viewer);
  return image;
}

export async function compressShopImage(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 15 * 1024 * 1024) {
    throw new Error("请选择 15 MB 以内的 JPG、PNG 或 WebP 照片。");
  }
  const src = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    for (const side of [960, 720, 540, 400]) {
      const ratio = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.72, 0.6]) {
        const data = canvas.toDataURL("image/jpeg", quality);
        if (data.startsWith("data:image/jpeg;base64,") && (data.length - 23) * 3 / 4 <= imageLimit) return data;
      }
    }
  } catch {
    throw new Error("照片读取失败，请换一张重试。");
  } finally {
    URL.revokeObjectURL(src);
  }
  throw new Error("照片压缩后仍过大，请换一张重试。");
}
