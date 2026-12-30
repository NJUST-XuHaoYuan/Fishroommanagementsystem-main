import { authHeaders, authJsonHeaders } from "./authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "./newCustomerEvidence";

export const MAX_SLIP_PHOTOS = 12;
export type TransferSlipSummary = {
  slipNo: string; issuedAt: string; issuedBy: string; notes: string;
  fromSiteNames: string[]; plannedSiteName: string; canAppend: boolean;
  total: number; received: number; returned: number; dispatched: number; photoCount: number;
};
export type TransferSlip = TransferSlipSummary & {
  photos: { id: string; by: string; at: string }[];
  items: {
    stockItemId: string; transferId: string; code: string; productName: string; size: string; origin: string;
    fromTankName: string; fromSiteName: string; status: "in_transit" | "received" | "dispatched";
    siteName?: string; tankName?: string; returned?: boolean; completedAt?: string; completedBy?: string;
  }[];
};

const base = "/api/stock/transfer-slips";
type RequestOptions = { data?: Blob | Record<string,unknown>; signal?: AbortSignal; mime?: string };
async function request<T>(path: string, { data, signal, mime }: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const session = captureNewCustomerSession();
  if (!session) throw new Error("请重新登录后操作");
  const abort = () => controller.abort();
  signal?.addEventListener("abort",abort,{ once:true });
  if (signal?.aborted) abort();
  const timer = window.setTimeout(abort, data instanceof Blob || mime ? 90000 : 25000);
  try {
    const response = await fetch(base + path, {
      signal:controller.signal, cache:"no-store", method:data ? "POST" : "GET",
      headers:data instanceof Blob ? { ...authHeaders(),"Content-Type":data.type } : data ? authJsonHeaders() : authHeaders(),
      body:data instanceof Blob ? data : data ? JSON.stringify(data) : undefined,
    });
    const binary = mime && response.ok && response.headers.get("Content-Type")?.split(";")[0] === mime;
    const value = binary ? await response.blob() : await response.json().catch(() => null);
    if (!isNewCustomerSessionCurrent(session)) throw new Error("登录账号已变化，请重新打开移缸出库单");
    if (!response.ok || (mime ? !binary || !value.size : !value?.ok)) {
      throw new Error(value?.error || "操作失败，请刷新后重试");
    }
    return value as T;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("请求已超时，请检查网络后重试");
    if (error instanceof TypeError) throw new Error("网络暂不可用，请稍后重试");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",abort);
  }
}
export const fetchTransferSlips = (search: string, page: number, signal: AbortSignal) =>
  request<{items: TransferSlipSummary[]; more:boolean}>(`?search=${encodeURIComponent(search)}&offset=${30 * page}`,{signal});
export const fetchTransferSlip = (no: string, signal: AbortSignal) =>
  request<{slip: TransferSlip}>(`?no=${encodeURIComponent(no)}`,{signal});
export const fetchTransferPhoto = (no: string, id: string, signal: AbortSignal) =>
  request<Blob>(`/photo?no=${encodeURIComponent(no)}&id=${encodeURIComponent(id)}`,{signal,mime:"image/jpeg"});
export const saveTransferPhotos = (slipNo: string, photoIds: string[]) =>
  request<{slip: TransferSlip}>("/append",{data:{ slipNo,photoIds }});
export const uploadTransferPhoto = (image: Blob, signal: AbortSignal) =>
  request<{id:string;fingerprint:string}>("/photos",{data:image,signal});
export function discardTransferPhotos(photoIds: string[]) {
  // A failed cleanup never affects committed photos. Orphan drafts expire server-side.
  if (photoIds.length) void request("/discard",{data:{photoIds}}).catch(() => {});
}
export async function downloadTransferSlip(no: string, signal: AbortSignal) {
  const blob = await request<Blob>(`/pdf?no=${encodeURIComponent(no)}`,{signal,mime:"application/pdf"});
  if (signal.aborted) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `移缸出库单-${no}.pdf`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url),60000);
}

// Normalize phone camera images sequentially. Limit memory on high resolution
// phones and avoid sending full camera originals over a mobile connection.
export async function prepareTransferImage(file: File): Promise<Blob> {
  if (!file.size || file.size > 50 * 1024 * 1024) throw new Error("请选择 50 MB 以内的照片");
  if (!file.type.startsWith("image/") || /svg|gif/i.test(file.type)) throw new Error("请选择相机照片或 JPG、PNG、WebP 图片");
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve,reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("无法读取照片，请转成 JPG 后重试"));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1,1800 / Math.max(image.naturalWidth,image.naturalHeight));
    canvas.width = Math.max(1,Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1,Math.round(image.naturalHeight * ratio));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法处理图片，请换一张较小的照片");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const result = await new Promise<Blob|null>(resolve => canvas.toBlob(resolve,"image/jpeg",0.86));
    canvas.width = canvas.height = 1;
    if (!result) throw new Error("照片处理失败，请重试");
    return result;
  } finally { URL.revokeObjectURL(url); }
}
