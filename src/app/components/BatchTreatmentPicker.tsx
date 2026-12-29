import { useState } from "react";
import { Search } from "lucide-react";
import type { StockItem } from "../store";
import { matchingBucketFish, toggleTreatmentFish, type TreatmentBucket } from "../utils/treatmentBuckets";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type PickerProps = {
  buckets: TreatmentBucket[];
  selectedIds: string[];
  name: (fish: StockItem) => string;
  onSelect: (ids: string[]) => void;
};

export function BatchTreatmentPicker({ buckets, selectedIds, name, onSelect }: PickerProps) {
  const [query, setQuery] = useState("");
  const selected = new Set(selectedIds);
  const results = buckets.map(bucket => ({ bucket, items: matchingBucketFish(bucket, query, name) }))
    .filter(group => group.items.length > 0);
  const matches = results.flatMap(group => group.items);
  const allSelected = (items: StockItem[]) => items.every(item => selected.has(item.id));
  const toggle = (items: StockItem[]) => onSelect(toggleTreatmentFish(selectedIds, items));

  return <>
    <div className="sticky top-0 z-10 border-b bg-background px-4 pt-3 sm:px-5">
      <div className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" aria-label="筛选治疗鱼只" placeholder="搜索桶号、鱼名或编号" value={query}
          className="min-h-11 pl-9 text-base" onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm">
        <span className="text-muted-foreground">{results.length} 个桶 · {matches.length} 条鱼</span>
        <Button type="button" variant="ghost" size="sm" className="min-h-11 px-1 text-primary" disabled={!matches.length} onClick={() => toggle(matches)}>
          {matches.length && allSelected(matches) ? "取消全选" : "全选"}{query.trim() && "搜索结果"}
        </Button>
      </div>
    </div>
    {!matches.length && <p role="status" className="p-6 text-center text-sm text-muted-foreground">没有匹配的鱼只，请换个关键词。</p>}
    <div className="grid items-start gap-3 p-4 sm:grid-cols-2 sm:p-5">
      {results.map(({ bucket, items }) => {
        const selectedCount = bucket.items.filter(item => selected.has(item.id)).length;
        const filtered = items.length < bucket.items.length;
        return <section key={bucket.bucketNo} aria-label={"治疗桶 " + bucket.bucketNo}
          className={"min-w-0 overflow-hidden rounded-lg border " + (selectedCount ? "border-primary/50" : "")}>
          <div className="flex min-h-11 flex-wrap items-center gap-x-2 bg-muted/60 px-3">
            <strong className="min-w-0 [overflow-wrap:anywhere]">桶 {bucket.bucketNo}</strong>
            <span className="text-xs tabular-nums text-muted-foreground">已选 {selectedCount}/{bucket.items.length}</span>
            {items.length > 1 && <Button type="button" variant="ghost" size="sm" className="ml-auto min-h-11 px-0 text-primary" onClick={() => toggle(items)}>
              {filtered ? (allSelected(items) ? "取消匹配项" : "全选匹配项") : (allSelected(items) ? "取消本桶全选" : "全选整桶")}
            </Button>}
          </div>
          <div className="divide-y">
            {items.map(fish => <label key={fish.id} className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/50 has-[:checked]:bg-primary/5">
              <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={selected.has(fish.id)} onChange={() => toggle([fish])} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="font-medium">{name(fish)}</span>
                <span className="ml-2 text-sm text-muted-foreground">{fish.code || fish.id}</span>
                {fish.status === "sick" && fish.diseaseNote && <span className="block text-sm text-muted-foreground">{fish.diseaseNote}</span>}
              </span>
              <span className={"shrink-0 text-xs " + (fish.status === "sick" ? "text-destructive" : "text-muted-foreground")}>
                {fish.status === "sick" ? "疾病" : "健康"}
              </span>
            </label>)}
          </div>
        </section>;
      })}
    </div>
  </>;
}
