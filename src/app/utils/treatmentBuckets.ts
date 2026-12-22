import type { BioRecord, StockItem, TreatmentBucketTarget } from "../store";
import { maintenanceStockExpectedSnapshot, type MaintenanceChangeWithoutId } from "./maintenanceMutation";

export type TreatmentBucket = {
  siteId: string;
  bucketNo: string;
  items: StockItem[];
  lastCareAt?: string;
  lastObservationAt?: string;
};
export type BucketHistoryRow = BioRecord & { fishCode?: string; productName?: string };
export type BucketDraft = {
  scope: TreatmentBucketTarget["scope"];
  kind: TreatmentBucketTarget["kind"];
  selectedIds: string[];
  date: string;
  text: string;
  photos: string[];
  videos: string[];
};

export function bucketMatches(bucket: TreatmentBucket, query: string, name: (item: StockItem) => string) {
  const normalize = (text: string) => text.normalize("NFKC").trim().toUpperCase();
  const key = normalize(query);
  return !key || [bucket.bucketNo, ...bucket.items.flatMap(item => [item.code || "", item.id, name(item)])]
    .some(value => normalize(value).includes(key));
}

export function bucketHistory(rows: BucketHistoryRow[]) {
  // A single submission creates one archive entry per fish. Don't combine unrelated
  // records just because their content, date or bucket number happen to coincide.
  const groups = new Map<string, BucketHistoryRow[]>();
  for (const row of rows) {
    const key = row.bucketRecordId ? "group:" + row.bucketRecordId : "fish:" + row.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return [...groups.values()];
}

export function bucketRecordChange(bucket: TreatmentBucket, draft: BucketDraft): MaintenanceChangeWithoutId {
  const items = draft.scope === "all" ? bucket.items : bucket.items.filter(item => draft.selectedIds.includes(item.id));
  if (!items.length) throw new Error("请选择要记录的鱼只");
  if ((draft.scope === "selected" && items.length !== draft.selectedIds.length) || items.some(item =>
    !item.offTankTreatmentRevision || item.offTankTreatment?.bucketNo !== bucket.bucketNo ||
    (item.offTankTreatment.siteId && item.offTankTreatment.siteId !== bucket.siteId))) {
    throw new Error("桶内鱼只已变化，请重新核对");
  }
  const recordText = draft.text.trim();
  if (!recordText) throw new Error("请填写" + draft.kind + "内容");
  if (!draft.date) throw new Error("请选择记录时间");
  return {
    mode: "record",
    treatmentBucket: { siteId: bucket.siteId, bucketNo: bucket.bucketNo, scope: draft.scope, kind: draft.kind },
    itemIds: items.map(item => item.id),
    expectedItems: items.map(maintenanceStockExpectedSnapshot),
    recordDate: draft.date,
    recordText,
    recordPhotos: draft.photos,
    recordVideos: draft.videos,
  };
}
