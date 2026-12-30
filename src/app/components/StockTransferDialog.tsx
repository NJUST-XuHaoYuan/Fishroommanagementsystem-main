import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightLeft, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { useStore, type StockTransferHistoryItem, type StockTransferListItem } from "../store";
import { authHeaders } from "../utils/authSession";
import { usePermission } from "../utils/permissions";
import { createMaintenanceClientMutationId, maintenanceMutationTicket, type MaintenanceMutationTicket } from "../utils/maintenanceMutation";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { TransferSlipLink, TransferSlipList } from "./TransferSlipDialog";
import { normalizeSiteId } from "../utils/sites";
import { ImageWithFallback } from "./figma/ImageWithFallback";

export type StockTransferTarget = { subTankId: string; tankName: string };
const TRANSFERS_CHANGED = "fishroom-stock-transfers-changed";
const PAGE_SIZE = 50;
type StockTransferView = "active" | "recent" | "slips";

export function filterStockTransferTarget(items: StockTransferListItem[], siteId: string, tankId: string, returning = false) {
  return items.filter(item => returning
    ? !!item.plannedSiteId && item.plannedSiteId !== siteId && item.fromSiteId === siteId && item.fromSubTankId === tankId
    : !item.plannedSiteId || item.plannedSiteId === siteId);
}

export function stockTransferRecordLabel(sourceType?: string): string {
  if (sourceType === "stockMove") return "移缸记录";
  if (sourceType === "stockTransferIssued") return "移缸签发";
  if (sourceType === "stockTransferReceived") return "移缸签收";
  if (sourceType === "stockTransferDispatched") return "在途直接出库";
  if (sourceType === "stockTransferDispatchCancelled") return "撤销在途出库（恢复在途）";
  return "";
}

/** Notify mounted pool counters without putting cross-site data into global state. */
export function notifyStockTransfersChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TRANSFERS_CHANGED));
}

export function transferSelectionKey(item: Pick<StockTransferListItem, "stockItemId" | "transferId">) {
  return JSON.stringify([item.stockItemId, item.transferId]);
}

export function transferHistoryKey(item: StockTransferHistoryItem) {
  return JSON.stringify([item.stockItemId, item.transferId, item.transferStatus, item.completedAt]);
}

export function filterStockTransfers<T extends StockTransferListItem>(items: T[], search: string, fromSiteId: string) {
  const term = search.trim().toLocaleLowerCase();
  return items.filter((item) => (!fromSiteId || item.fromSiteId === fromSiteId) && (!term ||
    [item.productName, item.size, item.origin, item.code, item.fromSiteName, item.fromTankName, item.issuedBy, item.notes, item.slipNo, item.plannedSiteName]
      .join(" ").toLocaleLowerCase().includes(term)));
}

export function filterStockTransferHistory(items: StockTransferHistoryItem[], search: string, fromSiteId: string) {
  const term = search.trim().toLocaleLowerCase();
  return items.filter((item) => (!fromSiteId || item.fromSiteId === fromSiteId) && (!term ||
    [item.productName, item.size, item.origin, item.code, item.fromSiteName, item.fromTankName, item.issuedBy,
      item.notes, item.slipNo, item.plannedSiteName, item.completedBy, item.toSiteName, item.toTankName, item.dispatchSiteName,
      item.transferStatus === "dispatched" ? "已出库" : "已签收"].join(" ").toLocaleLowerCase().includes(term)));
}

/** A re-issued fish is a different transfer and must be explicitly selected again. */
export function retainTransferSelection(selection: Set<string>, items: StockTransferListItem[]) {
  const available = new Set(items.map(transferSelectionKey));
  return new Set([...selection].filter((key) => available.has(key)));
}

export function toggleTransferPageSelection(selection: Set<string>, pageItems: StockTransferListItem[]) {
  const next = new Set(selection);
  const remove = pageItems.length > 0 && pageItems.every((item) => next.has(transferSelectionKey(item)));
  pageItems.forEach((item) => { const key = transferSelectionKey(item); if (remove) next.delete(key); else next.add(key); });
  return next;
}

export function stockTransferReceipt(targetSubTankId: string, selected: Set<string>, items: StockTransferListItem[]) {
  return {
    mode: "transferReceive" as const,
    targetSubTankId,
    items: items.filter((item) => selected.has(transferSelectionKey(item)))
      .map(({ stockItemId, transferId }) => ({ stockItemId, transferId })),
  };
}

export function stockTransferListPath(view: StockTransferView = "active") {
  return view === "recent" ? "/api/stock/transfers?view=recent" : "/api/stock/transfers";
}

function useStockTransferList<T extends StockTransferListItem>(active: boolean, refreshKey?: unknown, view: StockTransferView = "active") {
  const { state } = useStore();
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    setLoading(true);
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setItems([]);
    const failureMessage = view === "recent" ? "最近完成记录加载失败，请重试" : "在途列表加载失败，请重试";
    void fetch(stockTransferListPath(view), { headers: authHeaders(), signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || data.ok !== true || !Array.isArray(data.items)) {
          throw new Error(data.error || failureMessage);
        }
        if (!controller.signal.aborted) setItems(data.items);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : failureMessage);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, revision, refreshKey, state.user?.username, view]);
  useEffect(() => {
    if (!active) return;
    window.addEventListener(TRANSFERS_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(TRANSFERS_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [active, refresh]);
  return { items, loading, error, refresh };
}

function useStockTransferPool(active: boolean, refreshKey?: unknown) {
  return useStockTransferList<StockTransferListItem>(active, refreshKey);
}

function issuedTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("sv-SE", { timeZone: "Asia/Shanghai", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
}

function StockTransferFishDescription({ item }: { item: StockTransferListItem }) {
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-medium">{item.productName || item.productId}</span>
      <Badge variant="outline">{item.status === "sick" ? "疾病" : item.status === "feeding" ? "开口" : "正常"}</Badge>
      {item.sold && <Badge variant="outline">已售</Badge>}
    </div>
    <p className="text-xs text-muted-foreground">{[item.size, item.origin, item.code ? `编号 ${item.code}` : "未编号"].filter(Boolean).join(" · ")}</p>
    <p className="text-sm">来源：{item.fromSiteName || "未知场地"} / {item.fromTankName || "未知缸位"}</p>
    {item.plannedSiteName && <p className="text-sm font-medium">目的场地　{item.plannedSiteName}</p>}
    {item.slipNo && <TransferSlipLink no={item.slipNo} />}
    <p className="text-xs text-muted-foreground">签发：{issuedTime(item.issuedAt)} · {item.issuedBy || "—"}</p>
    {item.notes && <p className="whitespace-pre-wrap text-xs text-muted-foreground">备注：{item.notes}</p>}
  </>;
}

export function StockTransferRows({ items, selectable = false, selected = new Set<string>(), disabled = false, onToggle }: {
  items: StockTransferListItem[];
  selectable?: boolean;
  selected?: Set<string>;
  disabled?: boolean;
  onToggle?: (key: string) => void;
}) {
  return <ul className="divide-y rounded-lg border" aria-label="移缸在途鱼列表">
    {items.map((item) => {
      const key = transferSelectionKey(item);
      return <li key={key} className="flex min-w-0 gap-3 p-3">
        {selectable && <label className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-start justify-center pt-2">
          <input type="checkbox" className="size-4 accent-slate-800" checked={selected.has(key)} disabled={disabled}
            aria-label={`选择 ${item.productName}${item.code ? `，编号 ${item.code}` : ""}，${item.fromSiteName} ${item.fromTankName}`}
            onChange={() => onToggle?.(key)} />
        </label>}
        {item.imageUrl && <ImageWithFallback src={item.imageUrl} alt="" className="mt-1 hidden size-12 shrink-0 rounded-md border object-cover sm:block" />}
        <div className="min-w-0 flex-1 space-y-1 break-words">
          <StockTransferFishDescription item={item} />
        </div>
      </li>;
    })}
  </ul>;
}

export function StockTransferHistoryRows({ items }: { items: StockTransferHistoryItem[] }) {
  return <ul className="divide-y rounded-lg border" aria-label="移缸最近完成记录">
    {items.map((item) => <li key={transferHistoryKey(item)} className="flex min-w-0 gap-3 p-3">
      {item.imageUrl && <ImageWithFallback src={item.imageUrl} alt="" className="mt-1 size-12 shrink-0 rounded-md border object-cover" />}
      <div className="min-w-0 flex-1 space-y-1 break-words">
        <StockTransferFishDescription item={item} />
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <Badge variant="secondary">{item.transferStatus === "dispatched" ? "已出库" : "已签收"}</Badge>
          <span className="text-xs text-muted-foreground">{issuedTime(item.completedAt)} · {item.completedBy || "—"}</span>
        </div>
        <p className="text-sm">{item.transferStatus === "dispatched"
          ? `实际发货场地：${item.dispatchSiteName || "未知场地"}（在途直接出库）`
          : `签收入缸：${[item.toSiteName, item.toTankName].filter(Boolean).join(" / ") || "未知缸位"}`}</p>
      </div>
    </li>)}
  </ul>;
}

export function StockTransferDialog({ open, onOpenChange, target, onReceived }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target?: StockTransferTarget;
  onReceived?: () => void;
}) {
  const { state, saveMaintenanceAction } = useStore();
  const permission = usePermission("daily");
  const [view, setView] = useState<StockTransferView>("active");
  const isRecent = !target && view === "recent";
  const isSlips = !target && view === "slips";
  const [returning, setReturning] = useState(false);
  const pool = useStockTransferPool(open && permission.canUpdate && !isRecent && !isSlips);
  const history = useStockTransferList<StockTransferHistoryItem>(open && permission.canUpdate && isRecent, undefined, "recent");
  const group = target && state.tankGroups.find(group => group.subTanks.some(tank => tank.id === target.subTankId));
  const targetSiteId = group ? normalizeSiteId(group.siteId) : "";
  const targetTankId = target?.subTankId || "";
  const incoming = useMemo(() => targetTankId
    ? filterStockTransferTarget(pool.items, targetSiteId, targetTankId) : pool.items, [pool.items,targetSiteId,targetTankId]);
  const returns = useMemo(() => targetTankId
    ? filterStockTransferTarget(pool.items, targetSiteId, targetTankId, true) : [], [pool.items,targetSiteId,targetTankId]);
  const receivable = returning && targetTankId ? returns : incoming;
  const currentList = isRecent ? history : { ...pool, items:receivable };
  const [search, setSearch] = useState("");
  const [fromSiteId, setFromSiteId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const requestLock = useRef(false);
  const ticketRef = useRef<MaintenanceMutationTicket | null>(null);
  const targetAvailable = !!group;
  const canReceive = !!target && permission.canUpdate && targetAvailable;
  const sources = useMemo(() => [...new Map(currentList.items.map((item) => [item.fromSiteId, item.fromSiteName])).entries()], [currentList.items]);
  const filtered = useMemo(() => isRecent ? filterStockTransferHistory(history.items, search, fromSiteId) : filterStockTransfers(receivable, search, fromSiteId), [isRecent, history.items, receivable, search, fromSiteId]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageItems = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const selectedItems = receivable.filter((item) => selected.has(transferSelectionKey(item)));
  const hiddenSelectedCount = selectedItems.filter((item) => !filtered.includes(item)).length;
  const allPageSelected = pageItems.length > 0 && pageItems.every((item) => selected.has(transferSelectionKey(item)));
  useEffect(() => {
    if (!open) return;
    setView("active"); setReturning(false); setSearch(""); setFromSiteId(""); setPage(0); setSelected(new Set()); setSaveError(""); setConflict(false);
    ticketRef.current = null;
  }, [open, target?.subTankId]);
  useEffect(() => {
    if (pool.loading || pool.error) return;
    setSelected((current) => retainTransferSelection(current, receivable));
  }, [receivable, pool.loading, pool.error]);
  const toggle = (key: string) => setSelected((current) => {
    const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next;
  });
  const receive = async () => {
    if (requestLock.current || !target || !permission.requirePermission("update")) return;
    if (!targetAvailable) return setSaveError("目标缸不可用或无场地权限，请关闭后重新选择目标缸。");
    if (!selectedItems.length || pool.loading || pool.error || conflict) return;
    const change = stockTransferReceipt(target.subTankId, selected, receivable);
    const ticket = maintenanceMutationTicket(ticketRef.current, change, createMaintenanceClientMutationId);
    ticketRef.current = ticket;
    requestLock.current = true; setSaving(true); setSaveError("");
    try {
      const result = await saveMaintenanceAction({ ...change, clientMutationId: ticket.clientMutationId });
      if (!result.ok) {
        setConflict(result.conflict === true);
        setSaveError(`${result.error || "签收失败，请重试"}${result.conflict ? "。请刷新在途列表后重新确认，仍在途的选择会保留。" : ""}`);
        return;
      }
      setSelected(new Set()); ticketRef.current = null;
      toast.success(`已签收入缸 ${selectedItems.length} 条`);
      notifyStockTransfersChanged(); onReceived?.();
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : "签收失败，请重试；已选鱼仍保留。");
    } finally { requestLock.current = false; setSaving(false); }
  };
  const refresh = () => { if (requestLock.current) return; setConflict(false); setSaveError(""); currentList.refresh(); };
  const changeView = (next: string) => {
    if (requestLock.current) return;
    setView(next === "recent" || next === "slips" ? next : "active");
    setSearch(""); setFromSiteId(""); setPage(0); setSelected(new Set()); setSaveError(""); setConflict(false);
  };
  if (!permission.canUpdate) return null;
  const listContent = <div className="space-y-3" aria-busy={currentList.loading}>
    {isRecent && <p className="text-sm text-muted-foreground">查看你有场地权限的最近 30 天签收、在途直接出库记录，最多 200 条，按完成时间倒序。已完成记录仅供查看，不能再次签收。</p>}
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div className="relative col-span-2 min-w-0 sm:col-span-1"><Search className="absolute left-3 top-3.5 size-4 text-muted-foreground" /><Input className="h-11 pl-9" aria-label={isRecent ? "搜索移缸完成记录" : "搜索在途鱼"} placeholder={isRecent ? "商品 / 编号 / 来源或去向" : "商品 / 编号 / 来源缸 / 单号"} value={search} disabled={saving} onChange={(event) => { setSearch(event.target.value); setPage(0); }} /></div>
      <Select value={fromSiteId || "all"} disabled={saving} onValueChange={(value) => { setFromSiteId(value === "all" ? "" : value); setPage(0); }}>
        <SelectTrigger className="h-11 w-full sm:w-40" aria-label="筛选来源场地"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="all">全部来源场地</SelectItem>{sources.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
      </Select>
      <Button className="min-h-11" variant="outline" onClick={refresh} disabled={saving || currentList.loading}><RefreshCw className="mr-1 size-4" />刷新</Button>
    </div>
    {saveError && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{saveError}</div>}
    {currentList.loading ? <div role="status" className="space-y-3 py-4"><p className="text-center text-sm text-muted-foreground">{isRecent ? "正在加载最近完成记录…" : "正在加载在途列表…"}</p><div aria-hidden="true" className="h-24 rounded-md bg-muted" /><div aria-hidden="true" className="h-24 rounded-md bg-muted" /></div> : currentList.error ?
      <div role="alert" className="py-6 text-center text-sm"><p>{currentList.error}</p><Button className="mt-2 min-h-11" variant="outline" onClick={refresh}>重试</Button></div> : <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="text-muted-foreground">符合筛选 {filtered.length} / {isRecent ? "已加载" : "全部"} {currentList.items.length} 条</span>
          {canReceive && <><span>已选 {selectedItems.length} 条{hiddenSelectedCount > 0 ? `（筛选外 ${hiddenSelectedCount} 条）` : ""}</span>
            <Button size="sm" variant="ghost" className="min-h-11" disabled={saving || !pageItems.length} onClick={() => setSelected((current) => toggleTransferPageSelection(current, pageItems))}>{allPageSelected ? "取消本页" : "全选本页"}</Button>
            {selected.size > 0 && <Button size="sm" variant="ghost" className="min-h-11" disabled={saving} onClick={() => setSelected(new Set())}>清空选择</Button>}</>}
        </div>
        {filtered.length ? isRecent ? <StockTransferHistoryRows items={pageItems as StockTransferHistoryItem[]} /> : <StockTransferRows items={pageItems} selectable={canReceive} selected={selected} disabled={saving} onToggle={toggle} /> :
          <div className="space-y-2 py-8 text-center text-sm text-muted-foreground">
            <p>{currentList.items.length ? "没有符合条件的记录，可修改搜索或来源筛选。" : isRecent ? "最近 30 天暂无你有权限查看的移缸完成记录。" : target ? (returning ? "暂无可退回原缸的鱼。" : "本场地暂无待签收的鱼。") : "暂无移缸在途的鱼。签发移缸后会出现在这里。"}</p>
            {!isRecent && !target && !pool.items.length && <><p>鱼签收或直接出库后会移出待签收列表，可查看最近完成记录确认去向。</p><Button className="min-h-11" variant="outline" onClick={() => changeView("recent")}>查看最近完成</Button></>}
          </div>}
        {pageCount > 1 && <div className="flex items-center justify-center gap-3 text-sm"><Button className="min-h-11" variant="outline" disabled={saving || currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button><span>{currentPage + 1} / {pageCount}</span><Button className="min-h-11" variant="outline" disabled={saving || currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button></div>}
      </>}
  </div>;
  return <Dialog open={open} onOpenChange={(next) => { if (!requestLock.current) onOpenChange(next); }}>
    <DialogContent aria-describedby="stock-transfer-description" data-order-operation="" className="flex min-w-0 max-h-[90dvh] sm:max-w-3xl flex-col overflow-hidden p-4 sm:p-6">
      <DialogHeader className="shrink-0 pr-6"><DialogTitle>{target ? "签收入缸" : "移缸在途"}</DialogTitle></DialogHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        <div id="stock-transfer-description" className="space-y-1 text-sm">
          {target ? <><p className="break-words font-medium">目标缸：{target.tankName}</p><p className="text-muted-foreground">{returning ? "仅勾选已退回此缸的鱼。签回后，目的场地将不能再签收。" : "勾选已到达本场地的鱼，可分批签收。"}</p>
            {(returns.length > 0 || returning) && <Button type="button" variant="outline" className="min-h-11" disabled={saving}
              onClick={() => { setReturning(!returning); changeView("active"); }}>
              {returning ? "返回正常签收" : `误签退回原缸 · ${returns.length} 条可核对`}
            </Button>}</> :
            <p className="text-muted-foreground">{isSlips ? "查看发出或到达你负责场地的移缸出库单，照片仅供内部核对。" : "鱼到达后，在目标子缸点「签收入缸」。跨场地移缸可查看出库单和照片。"}</p>}
        </div>
        {!permission.canUpdate || (target && !canReceive) ? <p role="alert" className="text-sm text-destructive">无签收权限或目标缸不可用，请返回已授权场地的目标缸。</p> : null}
        {target ? listContent : <Tabs value={view} onValueChange={changeView} className="min-w-0 gap-3">
          <TabsList aria-label="移缸记录范围" className="grid h-auto w-full min-w-0 grid-cols-3 rounded-lg bg-muted p-1 [&>button]:min-w-0 [&>button]:px-1">
            <TabsTrigger value="active" className="min-h-11 rounded-md data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">待签收</TabsTrigger>
            <TabsTrigger value="recent" className="min-h-11 rounded-md data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">最近完成</TabsTrigger>
            <TabsTrigger value="slips" className="min-h-11 rounded-md data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">移缸出库单</TabsTrigger>
          </TabsList>
          <TabsContent value={view} className="min-w-0">{isSlips ? <TransferSlipList /> : listContent}</TabsContent>
        </Tabs>}
      </div>
      <DialogFooter className="shrink-0 border-t pt-3"><Button className="min-h-11" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>关闭</Button>
        {canReceive && <Button className="min-h-11" onClick={receive} disabled={saving || pool.loading || !!pool.error || conflict || !selectedItems.length}>{saving ? "签收中…" : returning ? `确认退回 ${selectedItems.length} 条` : `确认签收 ${selectedItems.length} 条`}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function StockTransferPoolButton({ className, refreshKey }: { className?: string; refreshKey?: unknown }) {
  const [open, setOpen] = useState(false);
  const permission = usePermission("daily");
  const pool = useStockTransferPool(permission.canUpdate, refreshKey);
  if (!permission.canUpdate) return null;
  return <>
    <Button type="button" variant="outline" className={className} onClick={() => setOpen(true)}>
      <ArrowRightLeft className="mr-1 size-4" />移缸在途{pool.loading ? " …" : pool.error ? "（待刷新）" : ` ${pool.items.length}`}
    </Button>
    <StockTransferDialog open={open} onOpenChange={setOpen} />
  </>;
}
