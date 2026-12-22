import type { BioRecordSaveChange, StockItem } from "../store";

/** Old sick fish did not record appetite separately. Never infer it from illness. */
export function mobileFishFeeding(item: Pick<StockItem, "status" | "feeding">): boolean | null {
  if (item.feeding === null) return null;
  if (typeof item.feeding === "boolean") return item.feeding;
  return item.status === "feeding" ? true : item.status === "healthy" ? false : null;
}

export function mobileFishFeedingType(item: Pick<StockItem, "status" | "feeding" | "feedingType">): string {
  return mobileFishFeeding(item) === true && typeof item.feedingType === "string" ? item.feedingType.trim() : "";
}

export function mobileFishDiseaseNote(item: Pick<StockItem, "status" | "diseaseNote">): string {
  return item.status === "sick" && typeof item.diseaseNote === "string" ? item.diseaseNote.trim() : "";
}

export function mobileFishHealthChange(item: StockItem, healthStatus: "healthy" | "sick", diseaseNote = ""): BioRecordSaveChange {
  return {
    action: "saveDetails", stockItemId: item.id, expectedSubTankId: item.subTankId,
    expectedOffTankTreatmentRevision: item.offTankTreatmentRevision ?? "",
    expectedDetails: { status: item.status, feeding: mobileFishFeeding(item), feedingType: mobileFishFeedingType(item), diseaseNote: mobileFishDiseaseNote(item) },
    details: { healthStatus, diseaseNote: healthStatus === "sick" ? diseaseNote.trim() : "" },
  };
}

export function mobileFishFeedingChange(item: StockItem, feeding: boolean, feedingType = ""): BioRecordSaveChange {
  return {
    action: "saveDetails",
    stockItemId: item.id,
    expectedSubTankId: item.subTankId,
    expectedOffTankTreatmentRevision: item.offTankTreatmentRevision ?? "",
    expectedDetails: { status: item.status, feeding: mobileFishFeeding(item), feedingType: mobileFishFeedingType(item), diseaseNote: mobileFishDiseaseNote(item) },
    details: { feeding, feedingType: feeding ? feedingType.trim() : "" },
  };
}

export function mobileFishStatusChange(item: StockItem, dimension: "health" | "feeding"): BioRecordSaveChange {
  const feeding = mobileFishFeeding(item);
  return {
    action: "saveDetails",
    stockItemId: item.id,
    expectedSubTankId: item.subTankId,
    expectedOffTankTreatmentRevision: item.offTankTreatmentRevision ?? "",
    expectedDetails: { status: item.status, feeding, feedingType: mobileFishFeedingType(item), diseaseNote: mobileFishDiseaseNote(item) },
    details: dimension === "health"
      ? { healthStatus: item.status === "sick" ? "healthy" : "sick" }
      : { feeding: feeding !== true, feedingType: "" },
  };
}

export function mobileFishStatusSummary(status: unknown, feeding: unknown, feedingType?: unknown, diseaseNote?: unknown): string {
  if (!status) return "初始状态";
  const health = status === "sick" ? "疾病" : status === "healthy" || status === "feeding" ? "健康" : "健康未记录";
  const type = feeding === true && typeof feedingType === "string" ? feedingType.trim() : "";
  const note = status === "sick" && typeof diseaseNote === "string" ? diseaseNote.trim() : "";
  const appetite = feeding === true ? `开口${type ? `（${type}）` : ""}` : feeding === false ? "不开口" : "开口未记录";
  return `${health}${note ? `（${note}）` : ""} · ${appetite}`;
}

export function mobileRecordContentError(kind: string, text: string, photos: string[], videos: string[]): string {
  if (kind === "拍照／视频") return photos.length || videos.length ? "" : "请先添加照片或视频。";
  return text.trim() ? "" : "请填写本次观察、治疗或维护的实际情况。";
}
