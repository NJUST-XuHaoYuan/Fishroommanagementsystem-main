import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, RotateCcw, Search } from "lucide-react";
import { normalizePublicArrivalDate } from "../../../server/batch-public-arrival.mjs";
import { uid, type PurchaseBatch } from "../store";
import type { ArrivalTarget } from "../utils/batchPublicArrival";
import { authJsonHeaders } from "../utils/authSession";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

const scopeLabels = { batch: "整批", species: "按品种", product: "按商品", fish: "按单鱼" };
const sourceLabels = { actual: "实际到货日", batch: "批次", species: "品种", product: "商品", fish: "单鱼" };
const hints = { species: "搜索品种名称", product: "搜索商品、规格或产地", fish: "搜索鱼名、编号、库存 ID 或缸位" };
type Scope = keyof typeof scopeLabels;
type Option = {
  id: string; name: string; detail?: string; count: number; preservedCount: number;
  value: string; fallbackDate: string; fallbackScope: keyof typeof sourceLabels;
};
type Targets = Record<ArrivalTarget["scope"], Option[]> & { batch: Option };
const compare = new Intl.Collator("zh-CN", { numeric: true });

export function BatchPublicArrivalDialog({ batch, siteId, onClose, onSave }: {
  batch: PurchaseBatch; siteId: string; onClose: () => void;
  onSave: (date: string, clientMutationId: string, target?: ArrivalTarget) => Promise<void>;
}) {
  const [targets, setTargets] = useState<Targets>();
  const [retry, setRetry] = useState(0);
  const [scope, setScope] = useState<Scope>("batch");
  const [selected, setSelected] = useState<Option>();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const [date, setDate] = useState(batch.publicArrivalDate ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [stale, setStale] = useState(false);
  const lock = useRef(false), attempt = useRef<{ key: string; id: string } | null>(null);
  const current = scope === "batch" ? targets?.batch : selected;
  const changed = !!current && date !== current.value;
  const discard = () => !changed || window.confirm("展示日期尚未保存，确定放弃修改吗？");
  const close = () => { if (!lock.current && discard()) onClose(); };

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ batchId: batch.id, siteId });
    setError("");
    fetch(`/api/batches/arrival-options?${query}`, { headers: authJsonHeaders(), signal: controller.signal })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!response.ok || !data.ok || !data.targets || data.batchId !== batch.id) throw new Error(data.error || "批次资料加载失败");
        if (data.revision !== (batch.costingRevision ?? 0) || data.receivingRevision !== (batch.receiving?.revision ?? 0)) {
          setStale(true); setError("批次资料已更新。"); return;
        }
        setTargets(data.targets);
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message || "批次资料加载失败"); });
    return () => controller.abort();
  }, [siteId, batch, retry]);

  const matches = useMemo(() => {
    if (!targets || scope === "batch") return [];
    const terms = search.trim().toLowerCase().split(/\s+/);
    return targets[scope].filter(option => {
      const text = [option.name, option.detail, option.id].join(" ").toLowerCase();
      return terms.every(term => text.includes(term));
    }).sort((a, b) => Number(!!b.value) - Number(!!a.value) || compare.compare(a.name, b.name) || compare.compare(a.detail || "", b.detail || ""));
  }, [targets, scope, search]);

  const pick = (next: Scope, item?: Option) => {
    if (lock.current || stale || !targets || !discard()) return;
    if (next !== scope) setSearch("");
    setScope(next); setSelected(item); setLimit(50); setError("");
    setDate(next === "batch" ? targets.batch.value : item?.value || "");
  };

  const save = async () => {
    if (lock.current || stale || !changed || !current) return;
    let normalized: string;
    try { normalized = normalizePublicArrivalDate(date); }
    catch { setError("请选择有效日期，或恢复跟随上级设置。"); return; }
    const key = JSON.stringify([scope, current.id, normalized]);
    if (attempt.current?.key !== key) attempt.current = { key, id: `batch-date-${uid()}-${uid()}` };
    lock.current = true; setBusy(true); setError("");
    try {
      await onSave(normalized, attempt.current.id, scope === "batch" ? undefined : { scope, id: current.id });
    } catch (cause) {
      const failure = cause as Error & { status?: number };
      if (failure.status === 409) setStale(true);
      setError(failure.message || "保存失败，填写内容已保留。");
    } finally { lock.current = false; setBusy(false); }
  };

  return <Dialog open onOpenChange={open => !open && close()}>
    <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] sm:max-w-lg" onInteractOutside={e => e.preventDefault()}>
      <DialogHeader>
        <DialogTitle>设置小程序展示日期</DialogTitle>
        <DialogDescription>仅限 {batch.batchNo} · 实际到货 {batch.arrivalDate}</DialogDescription>
      </DialogHeader>
      {!targets && !error && <p role="status" className="py-6 text-center text-sm">正在加载本批次鱼只…</p>}
      {targets && <fieldset disabled={busy || stale} className="min-w-0 space-y-4">
        <div role="group" aria-label="设置范围" className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
          {(Object.keys(scopeLabels) as Scope[]).map(key => <button type="button" key={key} aria-pressed={scope === key}
            className={`min-h-10 rounded-lg px-1 text-sm font-medium ${scope === key ? "bg-background text-primary shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => key !== scope && pick(key)}>{scopeLabels[key]}</button>)}
        </div>
        {scope !== "batch" && !selected && <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" className="pl-9" value={search} placeholder={hints[scope]} aria-label={hints[scope]}
              onChange={e => { setSearch(e.target.value); setLimit(50); }} />
          </div>
          <div className="max-h-[min(36dvh,20rem)] divide-y overflow-y-auto overscroll-contain rounded-lg border" key={scope + search}>
            {matches.slice(0, limit).map(option => <button key={option.id} type="button" onClick={() => pick(scope, option)}
              className="flex w-full items-center gap-2 px-3 py-3 text-left text-sm hover:bg-accent focus-visible:bg-accent">
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{option.name}</span>
                {scope !== "fish" && <span className="ml-2 text-xs text-muted-foreground">{option.count} 条</span>}
                {option.detail && <span className="mt-1 block break-all text-xs text-muted-foreground">{option.detail}</span>}
              </span>
              <span className="shrink-0 text-right text-xs tabular-nums">
                {option.value || option.fallbackDate}
                <span className={`mt-1 block ${option.value ? "text-primary" : "text-muted-foreground"}`}>
                  {option.value ? "已单独设置" : `跟随${sourceLabels[option.fallbackScope]}`}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>)}
            {matches.length > limit && <Button type="button" variant="ghost" className="w-full" onClick={() => setLimit(n => n + 50)}>显示更多（共 {matches.length} 项）</Button>}
            {!matches.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {search.trim() ? "没有匹配项，请更换关键词。" : `本批次暂无可选${sourceLabels[scope]}。`}
            </p>}
          </div>
        </div>}
        {current && <>
          <div className="space-y-1 rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <strong className="min-w-0 break-words">{scope === "batch" ? "批次默认日期" : current.name}</strong>
              {scope !== "batch" && <Button variant="link" type="button" className="h-8 shrink-0 p-0" onClick={() => pick(scope)}>重新选择</Button>}
            </div>
            {current.detail && <p className="break-all text-xs text-muted-foreground">{current.detail}</p>}
            <p className="text-xs leading-5 text-muted-foreground">
              {scope === "fish" ? "只修改这一条鱼。" : current.count
                ? `当前有 ${current.count - current.preservedCount} 条鱼跟随此日期。${current.preservedCount ? `另有 ${current.preservedCount} 条保留单独设置。` : ""}`
                : "后续入库的鱼只默认跟随此日期。"}
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-1">
              <Label htmlFor="batch-public-date-only">小程序展示到货日期</Label>
              {date && <Button variant="link" size="sm" type="button" className="h-8 gap-1 p-0 text-xs" onClick={() => setDate("")}>
                <RotateCcw className="size-3" />{scope === "batch" ? "恢复实际日期" : "恢复跟随"}
              </Button>}
            </div>
            <Input id="batch-public-date-only" type="date" value={date || current.fallbackDate} aria-describedby="batch-date-follow"
              onChange={event => setDate(event.target.value)} />
            <p id="batch-date-follow" aria-live="polite" className="text-xs leading-5 text-muted-foreground">
              {changed && <span>原展示 {current.value || current.fallbackDate} · </span>}
              {date ? `单独设置为 ${date}` : `跟随${sourceLabels[current.fallbackScope]} ${current.fallbackDate}`}
            </p>
          </div>
        </>}
      </fieldset>}
      {error && <p role="alert" className="text-sm text-destructive">{error}{stale && " 请刷新批次列表后重试。"}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        {!targets && error && !stale ? <Button onClick={() => setRetry(n => n + 1)}>重新加载</Button>
          : current && <Button disabled={busy || stale || !changed} onClick={save}>{busy ? "保存中…" : "保存展示日期"}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
