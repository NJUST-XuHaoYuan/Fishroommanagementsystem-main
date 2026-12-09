import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, ExternalLink, Search } from "lucide-react";
import { useStore, type Order, type Shipment } from "../store";
import { getInventoryOutStockIds, isPhysicallyInTank } from "../utils/inventory";
import { buildFishArchiveRelations, fishArchiveLabels, matchesFishArchiveQuery, matchesFishArchiveScope, type FishArchiveScope } from "../utils/fishArchive";
import { mobileFishStatusSummary } from "../utils/mobileFishStatus";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { StockMaintenanceHistory } from "./StockMaintenanceHistory";
import { StockStatusHistoryPanel } from "./StockStatusHistoryPanel";

const SCOPES: Array<{ value: FishArchiveScope; label: string }> = [
  { value: "all", label: "全部鱼只" }, { value: "available", label: "在库未售" },
  { value: "sold", label: "已售" }, { value: "lost", label: "已报损" },
];
const ORDER_LABELS: Record<string, string> = { pending: "待发货", confirmed: "已确认", shipped: "发货中", completed: "已完成", damaged: "售后处理中", cancelled: "已取消" };

/** Archive lookup deliberately has no stock-selection or mutation actions. */
export function FishArchiveSearch({ initialQuery = "", orders, shipments, onOpenOrder }: {
  initialQuery?: string; orders?: Order[]; shipments?: Shipment[]; onOpenOrder?: (id: string) => void;
}) {
  const { state, activeSiteId } = useStore();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<FishArchiveScope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [limit, setLimit] = useState(30);
  useEffect(() => { setOpen(false); setSelectedId(null); }, [activeSiteId, state.user?.username]);
  useEffect(() => { setLimit(30); }, [query, scope]);
  const outIds = useMemo(() => getInventoryOutStockIds(state), [state.shipments, state.orders, state.inventoryProjection]);
  // The provider supplies only the current authorised site's stock; do not reach into allStock.
  const rows = useMemo(() => {
    if (!open) return [];
    const productMap = new Map(state.products.map(item => [item.id, item]));
    const batchMap = new Map(state.batches.map(item => [item.id, item]));
    const locations = new Map(state.tankGroups.flatMap(group => group.subTanks.map(tank => [tank.id, `${group.name} / ${tank.name}`] as const)));
    const relations = buildFishArchiveRelations(orders ?? state.orders, shipments ?? state.shipments);
    return state.stock.map(item => {
      const product = productMap.get(item.productId);
      const batch = batchMap.get(item.batchId);
      const location = locations.get(item.subTankId) || "未记录缸位";
      const { orders: links, historicalCodes } = relations.get(item.id) || { orders: [], historicalCodes: [] };
      return { item, product, batch, location, links, historicalCodes, text: [product?.name, product?.size, batch?.batchNo, location].filter(Boolean).join(" ") };
    });
  }, [open, state.stock, state.products, state.batches, state.tankGroups, state.orders, state.shipments, orders, shipments]);
  const matching = rows.filter(row => matchesFishArchiveScope(row.item, scope, outIds) && matchesFishArchiveQuery(row.item, query, row.text, row.links, row.historicalCodes));
  const selected = selectedId ? rows.find(row => row.item.id === selectedId) : null;
  const labels = (item: typeof state.stock[number]) => <div className="flex flex-wrap gap-1.5">{fishArchiveLabels(item, outIds).map(label => <Badge key={label} variant="outline" className={label === "已报损" ? "border-rose-200 bg-rose-50 text-rose-800" : label === "已售" ? "border-amber-200 bg-amber-50 text-amber-900" : ""}>{label}</Badge>)}</div>;

  return <>
    <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => { setQuery(initialQuery); setScope("all"); setSelectedId(null); setOpen(true); }}>
      <Search className="size-4" aria-hidden="true" />查已售 / 报损鱼
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{selected ? "鱼只档案" : "查找鱼只档案"}</DialogTitle>
          <DialogDescription>包含已售、已出库和已报损鱼只，可查看历史及关联订单。</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain pr-1">
          {selected ? <div className="space-y-5">
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => setSelectedId(null)}><ArrowLeft className="size-4" />返回查找结果</Button>
            <section className="space-y-3 rounded-lg border p-4" aria-label="鱼只档案信息">
              <div className="flex flex-wrap items-start justify-between gap-3"><h3 className="font-semibold">{selected.product?.name || "未命名商品"}</h3>{labels(selected.item)}</div>
              <p className="break-all text-sm">鱼只编号：{selected.item.code || "未填写"} · 库存 ID：{selected.item.id}</p>
              <p className="text-sm">{isPhysicallyInTank(selected.item, outIds) ? "当前缸位" : "留存缸位"}：{selected.location}</p>
              <p className="text-sm">{selected.item.lost ? "留存健康标注" : "健康与开口"}：{mobileFishStatusSummary(selected.item.status, selected.item.feeding, selected.item.feedingType, selected.item.diseaseNote)}</p>
              {selected.batch && <p className="text-sm">采购批次：{selected.batch.batchNo}</p>}
              {selected.item.lost && <p className="text-sm">报损：{selected.item.lossDate || "日期未记录"} · {selected.item.lossReason || "原因未填写"}</p>}
              {selected.item.notes && <p className="whitespace-pre-wrap break-words text-sm">备注：{selected.item.notes}</p>}
            </section>
            <section aria-label="鱼只关联订单">
              <h3 className="mb-2 text-sm font-semibold">关联订单</h3>
              {selected.links.length ? <ul className="divide-y rounded-lg border">{selected.links.map(order => <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div><p className="font-medium">{order.orderNo} · {ORDER_LABELS[order.status] || order.status}</p><p className="mt-1 text-muted-foreground">负责人：{order.contactPerson || "未登记"}</p></div>
                {onOpenOrder && <Button type="button" variant="outline" className="min-h-11" aria-label={`查看订单 ${order.orderNo}`} onClick={() => { setOpen(false); onOpenOrder(order.id); }}>查看订单<ExternalLink className="size-4" /></Button>}
              </li>)}</ul> : <p className="text-sm text-muted-foreground">当前可查看范围内暂无关联订单。</p>}
            </section>
            <StockStatusHistoryPanel key={`status:${selected.item.id}`} stockItemId={selected.item.id} />
            <StockMaintenanceHistory key={selected.item.id} stockItemId={selected.item.id} />
          </div> : <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Input value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 min-w-0 flex-1 basis-52" aria-label="搜索鱼只档案" placeholder="鱼号、库存 ID、商品、缸位或订单号" />
              <select aria-label="鱼只档案范围" value={scope} onChange={event => setScope(event.target.value as FishArchiveScope)} className="min-h-11 rounded-md border bg-background px-3 text-sm">{SCOPES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            </div>
            <p className="text-xs text-muted-foreground" role="status">找到 {matching.length} 条 · 仅查看档案，不用于选鱼入单</p>
            <ul className="divide-y rounded-lg border">{matching.slice(0, limit).map(row => <li key={row.item.id}>
              <button type="button" className="flex min-h-20 w-full items-center gap-3 p-3 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`查看 ${row.product?.name || "鱼只"} ${row.item.code || row.item.id} 档案`} onClick={() => setSelectedId(row.item.id)}>
                <div className="min-w-0 flex-1 space-y-1.5"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{row.product?.name || "未命名商品"}</span>{labels(row.item)}</div>
                  <p className="break-all text-xs">{row.item.code ? `编号 ${row.item.code} · ` : ""}库存 ID：{row.item.id}</p>
                  <p className="text-xs text-muted-foreground">{isPhysicallyInTank(row.item, outIds) ? "当前" : "留存"}缸位：{row.location}</p>
                  {row.links.length > 0 && <p className="text-xs text-muted-foreground">{row.links[0].orderNo} · 负责人：{row.links[0].contactPerson || "未登记"}{row.links.length > 1 ? ` · 共 ${row.links.length} 单` : ""}</p>}
                </div><ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            </li>)}</ul>
            {!matching.length && <p className="py-6 text-center text-sm text-muted-foreground">没有匹配的鱼只。可切换“全部鱼只”或换用库存 ID 查找。</p>}
            {matching.length > limit && <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setLimit(count => count + 30)}>显示更多（已显示 {Math.min(limit, matching.length)} / {matching.length}）</Button>}
          </div>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
