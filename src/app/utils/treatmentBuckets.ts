import type { BatchTreatmentTarget, BioRecord, StockItem, TreatmentBucketTarget } from "../store";
import { maintenanceStockExpectedSnapshot, type MaintenanceChangeWithoutId } from "./maintenanceMutation";

export type TreatmentBucket = {
  siteId: string;
  bucketNo: string;
  items: StockItem[];
  lastCareAt?: string;
  lastObservationAt?: string;
  lastTreatmentAt?: string;
};
export type BucketHistoryRow = BioRecord & { fishCode?: string; productName?: string };
type RecordFields = {
  selectedIds: string[];
  date: string;
  text: string;
  photos: string[];
  videos: string[];
};
export type BucketDraft = RecordFields & Pick<TreatmentBucketTarget, "scope" | "kind">;
export type BatchTreatmentDraft = RecordFields & Pick<BatchTreatmentTarget, "scope" | "kind">;
type RecordChange = Extract<MaintenanceChangeWithoutId, { mode: "record" }>;

export function matchingBucketFish(bucket: TreatmentBucket, query: string, name: (item: StockItem) => string) {
  const normalize = (text: string) => text.normalize("NFKC").trim().toUpperCase();
  const key = normalize(query);
  if (!key || normalize(bucket.bucketNo).includes(key)) return bucket.items;
  return bucket.items.filter(item => [item.code || "", item.id, name(item)].some(value => normalize(value).includes(key)));
}

export function bucketMatches(bucket: TreatmentBucket, query: string, name: (item: StockItem) => string) {
  return matchingBucketFish(bucket, query, name).length > 0;
}

export function toggleTreatmentFish(selectedIds: string[], items: StockItem[]) {
  const selected = new Set(selectedIds);
  const remove = items.every(item => selected.has(item.id));
  for (const item of items) {
    if (remove) selected.delete(item.id);
    else selected.add(item.id);
  }
  return [...selected];
}

// Always derive the audience from the original unfiltered snapshot. A search
// can narrow the next selection, but cannot change one already made.
export function selectedTreatmentGroups(buckets: TreatmentBucket[], selectedIds: string[]) {
  const selected = new Set(selectedIds);
  return buckets.map(bucket => ({ bucket, items: bucket.items.filter(item => selected.has(item.id)) }))
    .filter(group => group.items.length > 0);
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

function assertPlacement(bucket: TreatmentBucket, items: StockItem[]) {
  if (items.some(item =>
    !item.offTankTreatmentRevision || item.offTankTreatment?.bucketNo !== bucket.bucketNo ||
    (item.offTankTreatment.siteId && item.offTankTreatment.siteId !== bucket.siteId))) {
    throw new Error("桶内鱼只已变化，请重新核对");
  }
}

function recordChange(items: StockItem[], draft: BucketDraft | BatchTreatmentDraft, treatmentBucket: TreatmentBucketTarget | BatchTreatmentTarget): RecordChange {
  if (!items.length) throw new Error("请选择要记录的鱼只");
  if (draft.scope !== "all" && (items.length !== draft.selectedIds.length || new Set(items.map(item => item.id)).size !== items.length)) {
    throw new Error("桶内鱼只已变化，请重新核对");
  }
  const recordText = draft.text.trim();
  if (!recordText) throw new Error("请填写" + draft.kind + "内容");
  if (!draft.date) throw new Error("请选择记录时间");
  return {
    mode: "record",
    treatmentBucket,
    itemIds: items.map(item => item.id),
    expectedItems: items.map(maintenanceStockExpectedSnapshot),
    recordDate: draft.date,
    recordText,
    recordPhotos: draft.photos,
    recordVideos: draft.videos,
  };
}

export function bucketRecordChange(bucket: TreatmentBucket, draft: BucketDraft): RecordChange {
  const items = draft.scope === "all" ? bucket.items : bucket.items.filter(item => draft.selectedIds.includes(item.id));
  assertPlacement(bucket, items);
  return recordChange(items, draft, { siteId: bucket.siteId, bucketNo: bucket.bucketNo, scope: draft.scope, kind: draft.kind });
}

export function batchTreatmentChange(siteId: string, buckets: TreatmentBucket[], draft: BatchTreatmentDraft): RecordChange {
  const groups = selectedTreatmentGroups(buckets, draft.selectedIds);
  const target: BatchTreatmentTarget = {
    siteId, scope: "batch", kind: "治疗",
    buckets: groups.map(({ bucket, items }) => {
      if (bucket.siteId !== siteId) throw new Error("治疗桶场地已变化，请重新核对");
      assertPlacement(bucket, items);
      return { bucketNo: bucket.bucketNo, scope: bucket.items.length === items.length ? "all" : "selected", itemIds: items.map(item => item.id) };
    }),
  };
  return recordChange(groups.flatMap(group => group.items), draft, target);
}
