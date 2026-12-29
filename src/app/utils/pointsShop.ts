import type { User } from "../store";
import { authHeaders, authJsonHeaders } from "./authSession.ts";
import { isNewCustomerSessionCurrent, type NewCustomerSession } from "./newCustomerEvidence.ts";

export type ShopVariant = { name: string; points: number; stock: number };
type ProductFields = {
  name: string; category: string; description: string; points: number; stock: number; enabled: boolean; sortOrder: number;
  voucherAmounts?: number[]; variants?: ShopVariant[];
};
export type ShopItem = ProductFields & { id: string; revision: number; imageUrl: string; galleryUrls?: string[] };
export type Redemption = {
  id: string; itemId: string; itemName: string; points: number; customerId: string;
  customerName: string; memberNo: string; status: "pending" | "fulfilled" | "cancelled";
  createdAt: string; completedAt: string | null; note: string; handledBy: string; blockReason?: string; voucherAmount?: number; quantity?: number;
  usedAt?: string; orderNo?: string;
};
export type ShopData = { items: ShopItem[]; redemptions: Redemption[]; canManage: boolean };
export type ReviewAction = Exclude<Redemption["status"], "pending">;
export type ShopChange = {
  kind: "item"; body: ProductFields & { mutationId: string; id?: string; revision?: number; imageData?: string; gallery?: string[] };
} | {
  kind: "review"; id: string; body: { action: ReviewAction; note: string };
};
export type ShopSession = { wallet?: boolean; session: NewCustomerSession | null; user: User };
const base = "/api/customers/points-shop";
const imagePath = /^\/api\/customers\/points-shop\/images\/[a-f\d-]{36}$/i;
const imageLimit = 100 * 1024;
export const voucherOptions = [10, 50, 88, 100, 200, 500, 1000];
export const pointsPerYuan = 100;
export const maxVariants = 20;
export const maxGallery = 8;

export function voucherArt(amount: number) {
  return "/assets/vouchers-v1/" + amount + ".jpg";
}

function validPicture(item: ShopItem, path: string) {
  return typeof path === "string" && (imagePath.test(path) || item.voucherAmounts?.some(n => path === voucherArt(n)));
}

function galleryFields(item: ShopItem | undefined, gallery: string[]) {
  if (gallery.length > maxGallery || new Set(gallery).size !== gallery.length) {
    throw new Error("最多添加 " + maxGallery + " 张配图，请勿重复添加。");
  }
  return gallery.map(path => {
    if (path.startsWith("data:image/jpeg;base64,")) return path;
    if (!imagePath.test(path) || !item?.galleryUrls?.includes(path)) throw new Error("配图已变化，请刷新后重试。");
    return path.slice(path.lastIndexOf("/") + 1);
  });
}

function validAmounts(amounts: number[]) {
  return Array.isArray(amounts) && amounts.length > 0 && new Set(amounts).size === amounts.length
    && amounts.every(amount => voucherOptions.includes(amount));
}

function variantTotals(variants: ShopVariant[]) {
  if (!Array.isArray(variants) || !variants.length || variants.length > maxVariants) throw new Error("请填写 1 至 20 个规格。");
  const names = new Set<string>();
  let stock = 0, points = Infinity;
  for (const entry of variants) {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim() || Array.from(entry.name).length > 30) {
      throw new Error("请填写 30 字以内的规格名称。");
    }
    const key = entry.name.trim();
    if (names.has(key)) throw new Error("规格名称不能重复。");
    names.add(key);
    if (!Number.isSafeInteger(entry.points) || entry.points < 1 || entry.points > 1_000_000) throw new Error("每个规格的积分须为 1 至 1000000 之间的整数。");
    if (!Number.isSafeInteger(entry.stock) || entry.stock < 0 || entry.stock > 1_000_000) throw new Error("请为每个规格填写有效库存。");
    stock += entry.stock;
    points = Math.min(points, entry.points);
  }
  if (stock > 1_000_000) throw new Error("各规格总库存不能超过 1000000 件。");
  return { points, stock };
}

function integer(field: FormDataEntryValue | null, label: string, min: number, max: number) {
  const value = String(field || "").trim();
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(label + "需填写 " + min + " 至 " + max + " 之间的整数。");
  }
  return Number(value);
}

export function productFields(data: FormData, item?: ShopItem, imageData?: string, gallery?: string[]) {
  const name = String(data.get("name") || "").trim();
  const category = String(data.get("category") || "").trim();
  const description = String(data.get("description") || "").trim();
  if (!name || name.length > 60) throw new Error("请填写 60 字以内的商品名称。");
  if (Array.from(category).length > 20) throw new Error("商品分类请控制在 20 字以内。");
  if (description.length > 500) throw new Error("商品说明请控制在 500 字以内。");
  // Only the existing voucher product can expose face values. Ordinary items retain their own price.
  const voucherAmounts = item?.voucherAmounts && data.getAll("voucherAmounts").map(Number).sort((a, b) => a - b);
  if (voucherAmounts && !validAmounts(voucherAmounts)) throw new Error("请至少选择一种抵扣券面额。");
  let variants: ShopVariant[] | undefined;
  if (data.get("variantMode") === "multiple") {
    if (voucherAmounts) throw new Error("抵扣券请直接选择面额。");
    const names = data.getAll("variantName"), prices = data.getAll("variantPoints"), stocks = data.getAll("variantStock");
    if (prices.length !== names.length || stocks.length !== names.length) throw new Error("请为每个规格填写积分和库存。");
    variants = names.map((value, i) => ({
      name: String(value).trim(),
      points: integer(prices[i], "规格积分", 1, 1_000_000),
      stock: integer(stocks[i], "规格库存", 0, 1_000_000),
    }));
  }
  const totals = variants ? variantTotals(variants) : {
    points: voucherAmounts ? voucherAmounts[0] * pointsPerYuan : integer(data.get("points"), "所需积分", 1, 1_000_000),
    stock: integer(data.get("stock"), "可兑库存", 0, 1_000_000),
  };
  return {
    name, category, description, ...totals,
    ...(variants ? { variants } : {}),
    ...(voucherAmounts ? { voucherAmounts } : {}),
    sortOrder: integer(data.get("sortOrder"), "排序", 0, 9999),
    enabled: data.has("enabled"),
    ...(item ? { id: item.id, revision: item.revision } : {}),
    ...(imageData !== undefined ? { imageData } : {}),
    ...(gallery !== undefined ? { gallery: galleryFields(item, gallery) } : {}),
  };
}

function validItem(item: ShopItem) {
  if (item?.variants !== undefined) {
    try {
      const totals = variantTotals(item.variants);
      if (item.voucherAmounts !== undefined || item.points !== totals.points || item.stock !== totals.stock) return false;
    } catch { return false; }
  }
  return Boolean(item?.id && typeof item.name === "string" && typeof item.description === "string"
    && (item.category === undefined || (typeof item.category === "string" && Array.from(item.category).length <= 20))
    && Number.isSafeInteger(item.points) && item.points > 0 && Number.isSafeInteger(item.stock) && item.stock >= 0
    && (item.voucherAmounts === undefined || (validAmounts(item.voucherAmounts) && item.points === Math.min(...item.voucherAmounts) * pointsPerYuan))
    && typeof item.enabled === "boolean" && Number.isSafeInteger(item.revision) && item.revision > 0
    && Number.isSafeInteger(item.sortOrder) && (item.imageUrl === "" || validPicture(item, item.imageUrl))
    && (item.galleryUrls === undefined || (Array.isArray(item.galleryUrls) && item.galleryUrls.length <= maxGallery
      && new Set(item.galleryUrls).size === item.galleryUrls.length && item.galleryUrls.every(path => validPicture(item, path)))));
}

function validRedemption(entry: Redemption) {
  return Boolean(entry?.id && entry.customerId && typeof entry.itemName === "string"
    && Number.isSafeInteger(entry.points) && entry.points > 0 && typeof entry.customerName === "string"
    && (entry.quantity === undefined || (Number.isSafeInteger(entry.quantity) && entry.quantity > 0))
    && (entry.voucherAmount === undefined || (voucherOptions.includes(entry.voucherAmount) && entry.points === entry.voucherAmount * pointsPerYuan && (entry.quantity ?? 1) === 1))
    && typeof entry.memberNo === "string" && Number.isFinite(Date.parse(entry.createdAt))
    && (entry.completedAt === null || Number.isFinite(Date.parse(entry.completedAt)))
    && typeof entry.note === "string" && typeof entry.handledBy === "string"
    && (entry.blockReason === undefined || typeof entry.blockReason === "string")
    && (entry.usedAt === undefined || (!!entry.voucherAmount && entry.status === "fulfilled"
      && Number.isFinite(Date.parse(entry.usedAt)) && typeof entry.orderNo === "string"))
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
  const wallet = viewer.wallet || (change?.kind === "item" && !!change.body.voucherAmounts);
  const response = await fetch((wallet ? "/api/customers/vouchers" : base) + path, {
    method: change ? "POST" : "GET", headers: change ? authJsonHeaders() : { ...authHeaders(), "X-Fishroom-Shop": "catalog-v3" },
    body: change ? JSON.stringify(change.body) : undefined, cache: "no-store", signal, redirect: "error",
  });
  const body = await response.json().catch(() => null);
  checkSession(viewer);
  if (response.status === 401) throw new ShopRequestError("登录已过期，请重新登录。", 401);
  if (!response.ok || body?.ok !== true) {
    throw new ShopRequestError(typeof body?.error === "string" ? body.error : "商城暂时不可用，请稍后重试。", response.status);
  }
  if (change) return null;
  if (typeof body.canManage !== "boolean" || !Array.isArray(body.items) || !body.items.every((item: ShopItem) => validItem(item) && (!viewer.wallet || !!item.voucherAmounts))
    || body.items.filter((item: ShopItem) => item.voucherAmounts).length > 1
    || !Array.isArray(body.redemptions) || !body.redemptions.every((r: Redemption) => validRedemption(r)
      && (viewer.wallet ? !!r.voucherAmount : !r.voucherAmount || (r.status === "fulfilled" && !r.usedAt)))) {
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
