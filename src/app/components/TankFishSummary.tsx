import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { Product, StockItem } from "../store";

type FishCount = { name: string; count: number; buckets: Map<string, number> };
const COLLAPSED_NAMES = 6;

/** Read-only summary of the exact stock set shown by the parent tank card. */
export function TankFishSummary({ items, products, filtered = false, groupName }: {
  items: StockItem[];
  products: Product[];
  filtered?: boolean;
  groupName: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  useEffect(() => setExpanded(false), [groupName, filtered]);
  const { inTank, treatment } = useMemo(() => {
    const names = new Map(products.map(product => [product.id, String(product.name ?? "").trim() || "未命名鱼只"]));
    const inTank = new Map<string, FishCount>();
    const treatment = new Map<string, FishCount>();
    for (const item of items) {
      const name = names.get(item.productId) || "未命名鱼只";
      const active = item.offTankTreatment;
      const bucket = active?.id?.trim() && active.bucketNo?.trim() ? active.bucketNo.trim() : "";
      const target = bucket ? treatment : inTank;
      const row = target.get(name) || { name, count: 0, buckets: new Map<string, number>() };
      row.count += 1;
      if (bucket) row.buckets.set(bucket, (row.buckets.get(bucket) || 0) + 1);
      target.set(name, row);
    }
    const sorted = (rows: Map<string, FishCount>) => [...rows.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
    return { inTank: sorted(inTank), treatment: sorted(treatment) };
  }, [items, products]);
  const hasMore = inTank.length > COLLAPSED_NAMES || treatment.length > COLLAPSED_NAMES;
  const renderNames = (rows: FishCount[], withBuckets = false) => <>
    {(expanded ? rows : rows.slice(0, COLLAPSED_NAMES)).map((row, index) => <Fragment key={row.name}>
      {index > 0 && <span aria-hidden="true"> · </span>}
      <span className="[overflow-wrap:anywhere]">
        {row.name} <span className="whitespace-nowrap tabular-nums">{row.count}条</span>
        {withBuckets && <span>（{[...row.buckets].sort(([a], [b]) => a.localeCompare(b, "zh-CN", { numeric: true })).map(([bucket, count]) => `桶 ${bucket}${row.buckets.size > 1 ? ` ${count}条` : ""}`).join("、")}）</span>}
      </span>
    </Fragment>)}
    {!expanded && rows.length > COLLAPSED_NAMES && <span className="whitespace-nowrap"> · 另 {rows.length - COLLAPSED_NAMES} 种</span>}
  </>;
  return <section aria-label={`${groupName}鱼只简介`} className="min-w-0 max-w-full text-xs leading-relaxed text-slate-700 md:ml-auto md:max-w-[72%] md:flex-1 md:text-right">
    {filtered && <p className="mb-0.5 text-[11px] text-slate-600">筛选结果</p>}
    <div id={contentId} className="grid gap-0.5">
      <p><span className="font-medium">在缸：</span>{inTank.length ? renderNames(inTank) : <span className="text-slate-600">暂无在缸鱼只</span>}</p>
      {treatment.length > 0 && <p><span className="font-medium">缸外治疗：</span>{renderNames(treatment, true)}</p>}
    </div>
    {hasMore && <button type="button" aria-expanded={expanded} aria-controls={contentId} className="mt-0.5 inline-flex min-h-10 items-center gap-1 rounded px-1 text-xs font-medium text-sky-800 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600" onClick={() => setExpanded(value => !value)}>
      {expanded ? "收起" : "展开全部"}{expanded ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
    </button>}
  </section>;
}
