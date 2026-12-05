import type { BioRecordSaveChange, StockItem } from "../store";

/** Old sick fish did not record appetite separately. Never infer it from illness. */
export function mobileFishFeeding(item: Pick<StockItem, "status" | "feeding">): boolean | null {
  if (item.feeding === null) return null;
  if (typeof item.feeding === "boolean") return item.feeding;
  return item.status === "feeding" ? true : item.status === "healthy" ? false : null;
}

export function mobileFishStatusChange(item: StockItem, dimension: "health" | "feeding"): BioRecordSaveChange {
  const feeding = mobileFishFeeding(item);
  return {
    action: "saveDetails",
    stockItemId: item.id,
    expectedSubTankId: item.subTankId,
    expectedDetails: { status: item.status, feeding },
    details: dimension === "health"
      ? { healthStatus: item.status === "sick" ? "healthy" : "sick" }
      : { feeding: feeding !== true },
  };
}

export function mobileFishStatusSummary(status: unknown, feeding: unknown): string {
  if (!status) return "初始状态";
  const health = status === "sick" ? "疾病" : status === "healthy" || status === "feeding" ? "健康" : "健康未记录";
  const appetite = feeding === true ? "开口" : feeding === false ? "不开口" : "开口未记录";
  return `${health} · ${appetite}`;
}

export function mobileRecordContentError(kind: string, text: string, photos: string[], videos: string[]): string {
  if (kind === "拍照／视频") return photos.length || videos.length ? "" : "请先添加照片或视频。";
  return text.trim() ? "" : "请填写本次观察、治疗或维护的实际情况。";
}
