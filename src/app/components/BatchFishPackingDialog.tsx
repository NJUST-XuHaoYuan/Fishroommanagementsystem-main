import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Package, RefreshCw, Search } from "lucide-react";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createMaintenanceClientMutationId } from "../utils/maintenanceMutation";
import { applyBatchApiResult } from "../utils/purchaseBatchApi";
import { filterPackingFish, packingFishStatus, packingSelectionError, type BatchPackingFilter, type BatchPackingSnapshot } from "../utils/batchPacking";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SearchableSelect } from "./SearchableSelect";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

const initialFilter: BatchPackingFilter = { query: "", productId: "", location: "", assignment: "all" };
export function BatchFishPackingDialog({ batchId, onClose, onSaved }: { batchId: string; onClose: () => void; onSaved?: () => void }) {
  const { state, activeSiteId, setState } = useStore();
  const [snapshot, setSnapshot] = useState<BatchPackingSnapshot | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [filter, setFilter] = useState(initialFilter), [selected, setSelected] = useState<string[]>([]), [boxNo, setBoxNo] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false), alive = useRef(true), requestId = useRef(0), attempt = useRef<{ fingerprint: string; body: object } | null>(null);
  const context = `${activeSiteId}:${batchId}:${state.user?.username}:${captureNewCustomerSession()?.key}`;
  const contextRef = useRef(context); contextRef.current = context;
  useEffect(() => { alive.current = true; return () => { alive.current = false; requestId.current++; }; }, []);
  const load = useCallback(async () => {
    const current = ++requestId.current, session = captureNewCustomerSession(), captured = context;
    setLoading(true); setError(""); setSelected([]); attempt.current = null;
    try {
      if (!session || !isNewCustomerSessionCurrent(session)) throw new Error("登录状态已变化，请重新登录。");
      const response = await fetch(`/api/batches/packing?${new URLSearchParams({ siteId: activeSiteId, batchId })}`, { headers: authJsonHeaders(), cache: "no-store" });
      const result = await response.json();
      if (!alive.current || requestId.current !== current || contextRef.current !== captured || !isNewCustomerSessionCurrent(session)) return;
      if (!response.ok || !result.ok) throw new Error(result.error || "鱼只分箱清单加载失败。");
      setSnapshot(result);
    } catch (cause) { if (alive.current && current === requestId.current && contextRef.current === captured) { setSnapshot(null); setError(cause instanceof Error ? cause.message : "加载失败，请重试。"); } }
    finally { if (alive.current && current === requestId.current) setLoading(false); }
  }, [activeSiteId, batchId, context]);
  useEffect(() => { void load(); }, [load]);
  const visible = useMemo(() => filterPackingFish(snapshot?.fish || [], filter), [snapshot, filter]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const products = useMemo(() => Array.from(new Map((snapshot?.fish || []).map(row => [row.productId, { value: row.productId, label: [row.productName, row.size, row.origin].filter(Boolean).join(" · ") }])).values()), [snapshot]);
  const locations = useMemo(() => Array.from(new Set((snapshot?.fish || []).map(row => row.tankLocation).filter(Boolean))).sort(), [snapshot]);
  const changeFilter = (patch: Partial<BatchPackingFilter>) => { setFilter(current => ({ ...current, ...patch })); setSelected([]); setNotice(""); };
  const allSelected = visible.length > 0 && visible.every(row => selectedSet.has(row.stockItemId));
  const close = () => { if (!lock.current && (!selected.length || window.confirm("已选鱼只尚未保存分箱，确定关闭吗？"))) onClose(); };
  const save = async (unassign = false) => {
    if (!snapshot || lock.current) return;
    const problem = packingSelectionError(snapshot, selected, boxNo, unassign); if (problem) return setError(problem);
    const session = captureNewCustomerSession(), captured = context;
    if (!session || !isNewCustomerSessionCurrent(session, state.user)) return setError("登录状态已变化，请重新登录。");
    const fields = { siteId: activeSiteId, batchId, stockItemIds: [...new Set(selected)].sort(), boxNo: unassign ? "" : boxNo.trim() };
    const fingerprint = JSON.stringify(fields);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, body: { ...fields, expectedRevision: snapshot.revision, expectedCostingRevision: snapshot.costingRevision, clientMutationId: createMaintenanceClientMutationId() } };
    lock.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/batches/packing", { method: "POST", headers: authJsonHeaders(), body: JSON.stringify(attempt.current.body) });
      const result = await response.json();
      if (!alive.current || contextRef.current !== captured || !isNewCustomerSessionCurrent(session)) return;
      if (!response.ok || !result.ok) {
        if (response.status === 409) { attempt.current = null; await load(); }
        throw new Error(result.error || "分箱保存失败，选择已保留，请重试。");
      }
      setSnapshot(result); setSelected([]); attempt.current = null;
      applyBatchApiResult(setState, result, { session, shouldApply: () => contextRef.current === captured });
      setNotice(unassign ? `已取消 ${fields.stockItemIds.length} 条鱼的分箱。` : `已将 ${fields.stockItemIds.length} 条鱼归入箱 ${fields.boxNo}。`);
      onSaved?.();
    } catch (cause) { if (alive.current && contextRef.current === captured) setError(cause instanceof Error ? cause.message : "网络中断，请重试。重试不会重复分箱。"); }
    finally { if (alive.current) { lock.current = false; setBusy(false); } }
  };
  return <Dialog open onOpenChange={open => !open && close()}><DialogContent className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl sm:p-0" onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={event => busy && event.preventDefault()}>
    <DialogHeader className="shrink-0 border-b px-4 py-4 text-left sm:px-6"><DialogTitle className="pr-8">鱼只分箱 · {snapshot?.batch.batchNo || state.batches.find(b => b.id === batchId)?.batchNo || "采购批次"}</DialogTitle><DialogDescription>选中具体鱼只，再指定来源箱号。已售和损耗鱼也保留在这里。</DialogDescription></DialogHeader>
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
      {error && <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {loading ? <p className="py-12 text-center text-sm text-muted-foreground">正在加载鱼只…</p> : !snapshot ? <Button variant="outline" onClick={() => void load()}><RefreshCw className="size-4" />重新加载</Button> : <>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="text-sm">共 <strong>{snapshot.summary.total}</strong> 条<span className="mx-2 text-muted-foreground">/</span>已分箱 <strong>{snapshot.summary.assigned}</strong> 条<span className="mx-2 text-muted-foreground">/</span><span className={snapshot.summary.unassigned ? "font-medium text-amber-800" : "text-muted-foreground"}>未分箱 {snapshot.summary.unassigned} 条</span></p><Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => void load()}><RefreshCw className="size-4" />刷新</Button></div>
        {!snapshot.canAssign && <p role="status" className="mb-4 rounded-md border bg-muted/30 p-3 text-sm">{snapshot.blockedReason || "仅可查看分箱记录。"}</p>}
        <fieldset disabled={busy} className="mb-4 grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_160px_200px]"><div className="relative"><Search className="absolute left-3 top-3 size-4 text-muted-foreground" /><Input aria-label="搜索具体鱼只" className="pl-9" placeholder="搜索编号、商品、缸位或箱号" value={filter.query} onChange={e => changeFilter({ query: e.target.value })} /></div><SearchableSelect label="筛选商品" value={filter.productId} disabled={busy} searchPlaceholder="搜索商品、规格或产地" options={[{ value: "", label: "全部商品" }, ...products]} onChange={productId => { if (productId !== filter.productId) changeFilter({ productId }); }} /><SearchableSelect label="筛选缸位" value={filter.location} disabled={busy} searchPlaceholder="搜索缸组或缸位" options={[{ value: "", label: "全部缸位" }, ...locations.map(location => ({ value: location, label: location }))]} onChange={location => { if (location !== filter.location) changeFilter({ location }); }} /></fieldset>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div className="flex rounded-md bg-muted p-1" aria-label="分箱筛选">{([["all", "全部"], ["unassigned", "未分箱"], ["assigned", "已分箱"]] as const).map(([value, label]) => <button type="button" key={value} disabled={busy} aria-pressed={filter.assignment === value} className={`min-h-10 rounded px-3 text-sm ${filter.assignment === value ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`} onClick={() => changeFilter({ assignment: value })}>{label}</button>)}</div><span className="text-xs text-muted-foreground">符合筛选 {visible.length} 条</span></div>
        {snapshot.canAssign && visible.length > 0 && <label className="flex min-h-11 cursor-pointer items-center gap-3 border-y px-2 text-sm"><input type="checkbox" className="size-4 accent-teal-800" checked={allSelected} disabled={busy} onChange={e => { setSelected(e.target.checked ? visible.slice(0, 500).map(row => row.stockItemId) : []); setError(visible.length > 500 && e.target.checked ? "已选择前 500 条，请分次保存。" : ""); }} />全选当前筛选{visible.length > 500 ? "的前 500 条" : ` ${visible.length} 条`}</label>}
        <div className="divide-y border-b">{visible.map(row => <label key={row.stockItemId} className={`flex min-h-24 items-start gap-3 px-2 py-3 ${snapshot.canAssign ? "cursor-pointer hover:bg-muted/40" : ""} ${selectedSet.has(row.stockItemId) ? "bg-teal-50/60" : ""}`}>
          {snapshot.canAssign && <input type="checkbox" className="mt-1 size-4 shrink-0 accent-teal-800" aria-label={`选择鱼只 ${row.code || row.stockItemId}`} disabled={busy} checked={selectedSet.has(row.stockItemId)} onChange={e => { setSelected(current => e.target.checked ? [...current, row.stockItemId] : current.filter(id => id !== row.stockItemId)); setError(""); }} />}
          <div className="min-w-0 flex-1"><div className="flex flex-wrap items-start justify-between gap-2"><div><span className="font-medium">{row.productName}</span><span className="ml-2 text-xs text-muted-foreground">{[row.size, row.origin].filter(Boolean).join(" · ")}</span></div><span className={`shrink-0 rounded border px-2 py-0.5 text-xs ${row.boxId ? "text-teal-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}>{row.boxId ? `箱 ${row.boxNo}` : "未分箱"}</span></div>
          <p className="mt-1 break-all text-sm">{row.code ? `编号 ${row.code}` : `档案 ${row.stockItemId.slice(-8)}`}<span className="ml-2 text-xs text-muted-foreground">{packingFishStatus(row)}</span></p><p className="mt-1 text-xs leading-5 text-muted-foreground">{row.tankLocation || (row.entryDisposition === "arrival_dead" ? "到货死亡，未入缸" : "无当前缸位")} · {row.entryDisposition === "arrival_dead" ? "到货登记" : "入库"} {row.date || "日期未记录"}</p>{!row.retained && <p className="mt-1 text-xs text-amber-800">档案已删除，按原接收记录分箱</p>}</div>
        </label>)}{!visible.length && <p className="py-10 text-center text-sm text-muted-foreground">{snapshot.fish.length ? "没有符合筛选的鱼只，试试清除筛选。" : "本批次还没有接收鱼只，请先入库活鱼或登记到货死亡。"}</p>}</div>
      </>}
    </div>
    {snapshot?.canAssign && <div className="shrink-0 space-y-3 border-t bg-background px-4 py-3 sm:px-6">
      {notice && <p role="status" className="flex items-center gap-2 text-sm text-teal-800"><Check className="size-4 shrink-0" />{notice}</p>}
      <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">已选 {selected.length} 条</p>{selected.length > 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected([])}>取消选择</Button>}</div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end"><label className="min-w-0 flex-1 text-sm"><span className="mb-1 block">放入哪个来源箱？</span><Input aria-label="目标箱号" list="batch-packing-boxes" placeholder="选择已有箱号，或输入新箱号" maxLength={120} disabled={busy} value={boxNo} onChange={e => setBoxNo(e.target.value)} /><datalist id="batch-packing-boxes">{snapshot.boxes.map(box => <option key={box.boxId} value={box.boxNo} />)}</datalist></label><Button className="min-h-11" disabled={busy || !selected.length || !boxNo.trim()} onClick={() => void save()}><Package className="size-4" />{busy ? "正在保存…" : "保存分箱"}</Button>{selected.some(id => snapshot.fish.find(row => row.stockItemId === id)?.boxId) && <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => void save(true)}>取消分箱</Button>}</div>
    </div>}
  </DialogContent></Dialog>;
}
