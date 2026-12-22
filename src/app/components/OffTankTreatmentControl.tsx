import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Droplets, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { uid, useStore, type OffTankBucketOccupant, type OffTankTreatmentChange, type StockItem } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { getInventoryOutStockIds, isPhysicallyInTank } from "../utils/inventory";
import { usePermission } from "../utils/permissions";
import { isoToDatetimeLocal } from "../utils/localDateTime";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

type Snapshot = {
  stockItem: StockItem;
  revision: string;
  buckets: { bucketNo: string; occupants: OffTankBucketOccupant[] }[];
};
type Action = OffTankTreatmentChange["action"];
const normalizeBucket = (value: string) => value.normalize("NFKC").trim().toUpperCase();

/** Treatment is a temporary location; all writes and occupancy checks are server-owned. */
export function OffTankTreatmentControl({ item, disabled = false, onSaved }: {
  item: StockItem;
  disabled?: boolean;
  onSaved?: () => void;
}) {
  const { state, activeSiteId, saveOffTankTreatment } = useStore();
  const permission = usePermission("daily");
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action>("start");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [bucketNo, setBucketNo] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [confirmation, setConfirmation] = useState<OffTankBucketOccupant[] | null>(null);
  const request = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const saveLock = useRef(false);
  const mutationId = useRef(uid());
  const trigger = useRef<HTMLButtonElement | null>(null);
  const context = JSON.stringify([activeSiteId, state.user, captureNewCustomerSession()?.key, item.id]);
  const currentContext = useRef(context); currentContext.current = context;
  const viewer = useRef(state.user); viewer.current = state.user;
  const available = isPhysicallyInTank(item, getInventoryOutStockIds(state)) && !item.neverEnteredTank;
  const treatment = item.offTankTreatment;
  const productName = state.products.find(product => product.id === item.productId)?.name || "鱼只";
  const origin = (stock: StockItem) => {
    const id = stock.offTankTreatment?.originSubTankId || stock.subTankId;
    const group = state.tankGroups.find(group => group.subTanks.some(tank => tank.id === id));
    const tank = group?.subTanks.find(tank => tank.id === id);
    return group && tank ? `${group.name} / ${tank.name}` : id || "未记录";
  };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; request.current?.abort(); };
  }, []);
  useEffect(() => {
    request.current?.abort(); setOpen(false); setSnapshot(null); setSaving(false); setLoading(false);
    setError(""); setStale(false); setConfirmation(null); saveLock.current = false;
  }, [context]);
  useEffect(() => { if (!open) request.current?.abort(); }, [open]);

  async function load(selectedAction: Action) {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    const captured = currentContext.current;
    const session = captureNewCustomerSession();
    const current = () => alive.current && currentContext.current === captured && !controller.signal.aborted && isNewCustomerSessionCurrent(session, viewer.current);
    setLoading(true); setError(""); setSnapshot(null); setConfirmation(null); setStale(false);
    mutationId.current = uid();
    try {
      const response = await fetch(`/api/stock/off-tank-treatment?stockItemId=${encodeURIComponent(item.id)}`, { headers: authJsonHeaders(), signal: controller.signal, cache: "no-store" });
      const body = await response.json();
      if (!current()) return;
      if (!response.ok || body.ok !== true) throw new Error(body.error || "无法读取治疗桶，请重试");
      if (!body.stockItem || body.stockItem.id !== item.id || typeof body.revision !== "string" || !Array.isArray(body.buckets)) throw new Error("治疗信息不完整，请重新加载");
      setSnapshot({ stockItem: body.stockItem, revision: body.revision, buckets: body.buckets });
      const active = body.stockItem.offTankTreatment;
      // A changed treatment state is shown explicitly; it must never silently change the intended action.
      if (selectedAction === "start" && active || selectedAction !== "start" && !active) {
        setError(active ? `这条鱼已在 ${active.bucketNo} 号桶治疗，请关闭后重新选择操作。` : "这条鱼已不在治疗桶，请关闭后刷新。");
        setStale(true);
      }
      setBucketNo(active?.bucketNo || "");
    } catch (cause) {
      if (current()) setError(cause instanceof Error ? cause.message : "无法读取治疗桶，请重试");
    } finally { if (current()) setLoading(false); }
  }
  const begin = (next: Action, button: HTMLButtonElement) => {
    if (disabled || !available || !permission.requirePermission("update")) return;
    trigger.current = button; setAction(next); setOpen(true); void load(next);
  };
  const bucket = normalizeBucket(bucketNo);
  const occupants = (snapshot?.buckets.find(row => normalizeBucket(row.bucketNo) === bucket)?.occupants || []).filter(fish => fish.stockItemId !== item.id);
  const save = async (acknowledged?: OffTankBucketOccupant[]) => {
    if (!snapshot || stale || loading || saveLock.current || disabled || !permission.requirePermission("update")) return;
    if (action !== "end" && (!bucket || bucket.length > 32)) return setError("请填写桶编号，最多 32 个字符。");
    if (action === "changeBucket" && bucket === normalizeBucket(snapshot.stockItem.offTankTreatment?.bucketNo || "")) return setError("请选择另一个桶编号。");
    if (action !== "end" && !acknowledged && occupants.length) { setConfirmation(occupants); setError(""); return; }
    const captured = currentContext.current;
    const session = captureNewCustomerSession();
    const current = () => alive.current && currentContext.current === captured && isNewCustomerSessionCurrent(session, viewer.current);
    saveLock.current = true; setSaving(true); setError("");
    try {
      const result = await saveOffTankTreatment({ action, stockItemId: item.id, expectedRevision: snapshot.revision,
        expectedSubTankId: snapshot.stockItem.subTankId, clientMutationId: mutationId.current,
        ...(action !== "end" ? { bucketNo: bucket, acknowledgedOccupantIds: (acknowledged || []).map(fish => fish.stockItemId).sort() } : {}),
      });
      if (!current()) return;
      if (!result.ok) {
        if (["OFF_TANK_BUCKET_OCCUPIED", "OFF_TANK_OCCUPANCY_CHANGED"].includes(result.code || "") && Array.isArray(result.occupants)) {
          setConfirmation(result.occupants.filter(fish => fish.stockItemId !== item.id));
          setError(result.error || "桶内鱼只已变化，请重新核对后确认。");
        } else {
          setError(result.error || "保存失败，请重试。");
          if (result.conflict || result.code?.includes("STALE") || result.code?.includes("LOCATION")) { setStale(true); setConfirmation(null); }
        }
        return;
      }
      setOpen(false); setConfirmation(null); onSaved?.();
      toast.success(action === "end" ? "已回到原缸，后续记录将记在缸内" : action === "changeBucket" ? "已更换治疗桶" : "已记录缸外治疗");
    } catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : "保存失败，请重试。"); }
    finally { if (current()) { saveLock.current = false; setSaving(false); } }
  };

  if (!treatment && (!available || !permission.canUpdate)) return null;
  const title = action === "end" ? "确认回到缸内" : confirmation !== null ? "确认共用治疗桶" : action === "changeBucket" ? "更换治疗桶" : "开始缸外治疗";
  return <>
    <section className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${treatment ? "border-violet-200 bg-violet-50" : "bg-muted/20"}`} aria-label="缸外治疗">
      <div className="min-w-0 flex-[1_1_10rem] text-sm">
        <div className="flex items-center gap-2 font-medium">
          <Droplets className="size-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{treatment ? `治疗桶 ${treatment.bucketNo}` : "当前在缸内"}</span>
        </div>
        <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">
          {treatment ? `原缸位 ${origin(item)}。回缸前的单鱼记录会自动标注桶号。` : "健康鱼也可分配治疗桶。"}
        </p>
      </div>
      {permission.canUpdate && available && <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11" disabled={disabled} onClick={event => begin(treatment ? "changeBucket" : "start", event.currentTarget)}>{treatment ? "更换桶号" : "缸外治疗"}</Button>
        {treatment && <Button type="button" className="min-h-11" disabled={disabled} onClick={event => begin("end", event.currentTarget)}>回到缸内</Button>}
      </div>}
    </section>
    <Dialog open={open} onOpenChange={value => { if (!saving) setOpen(value); }}>
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={event => { event.preventDefault(); if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); }} onEscapeKeyDown={event => { if (saving) event.preventDefault(); }} onPointerDownOutside={event => { if (saving) event.preventDefault(); }}>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{productName} · {item.code || item.id}</DialogDescription></DialogHeader>
        {loading ? <p role="status" className="flex items-center gap-2 py-6 text-sm"><Loader2 className="size-4 animate-spin" />正在读取桶号和占用情况…</p> : snapshot && <>
          <p className="text-sm text-muted-foreground">原缸位：{origin(snapshot.stockItem)}</p>
          {action === "changeBucket" && <p className="text-sm [overflow-wrap:anywhere]">当前治疗桶 {snapshot.stockItem.offTankTreatment?.bucketNo}</p>}
          {action === "end" ? <div className="grid gap-2 text-sm"><p>当前治疗桶：<strong>{snapshot.stockItem.offTankTreatment?.bucketNo}</strong></p><p>请先将这条鱼放回原缸位。确认后，新记录将归入缸内，之前的记录保留原桶号。</p><p className="text-muted-foreground">回缸不会改变健康或开口标记。</p></div> : confirmation !== null ? <div className="grid gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="alert">
            <p className="flex items-start gap-2 font-medium"><AlertTriangle className="size-4 shrink-0" />{confirmation.length ? `${bucket} 号桶已有 ${confirmation.length} 条鱼` : `${bucket} 号桶目前已空，请再次确认`}</p>
            {confirmation.length > 0 && <ul className="grid max-h-48 gap-2 overflow-y-auto">{confirmation.map(fish => <li key={fish.stockItemId} className="break-words">{fish.productName || "鱼只"} · {fish.code || fish.stockItemId}</li>)}</ul>}
            <p>确认后仍可放入，系统会记录本次操作。</p>
          </div> : <div className="grid gap-2">
            <Label htmlFor={listId}>{action === "changeBucket" ? "新治疗桶编号" : "治疗桶编号"}</Label>
            <Input id={listId} list={`${listId}-buckets`} value={bucketNo} maxLength={32} disabled={saving || stale} autoComplete="off" placeholder="选择或输入桶号" onChange={event => { setBucketNo(event.target.value); setError(""); setConfirmation(null); mutationId.current = uid(); }} />
            <datalist id={`${listId}-buckets`}>{snapshot.buckets.map(row => <option key={row.bucketNo} value={row.bucketNo}>{row.occupants.filter(fish => fish.stockItemId !== item.id).length} 条鱼占用</option>)}</datalist>
            <p className="text-xs text-muted-foreground">可输入新编号或选择本场地已有的桶。确认后，新记录将自动标注这个桶号。</p>
            {occupants.length > 0 && <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p>{bucket} 号桶已被占用：</p><ul className="mt-1 grid gap-1">{occupants.map(fish => <li key={fish.stockItemId} className="break-words">{fish.productName || "鱼只"} · {fish.code || fish.stockItemId}</li>)}</ul></div>}
          </div>}
          {snapshot.stockItem.offTankTreatment?.startedAt && <p className="text-xs text-muted-foreground">开始时间：{isoToDatetimeLocal(snapshot.stockItem.offTankTreatment.startedAt).replace("T", " ")}</p>}
        </>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <DialogFooter className="gap-2">
          {confirmation !== null && !stale ? <Button type="button" variant="outline" disabled={saving} onClick={() => { setConfirmation(null); setError(""); mutationId.current = uid(); }}><ArrowLeft className="size-4" />重新选桶</Button> : <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>取消</Button>}
          {!loading && (!snapshot || stale) ? <Button type="button" onClick={() => void load(action)}><RefreshCw className="size-4" />重新读取</Button> : <Button type="button" disabled={loading || saving || !snapshot || disabled || action !== "end" && !bucket} onClick={() => void save(confirmation === null ? undefined : confirmation)}>{saving ? "正在保存…" : action === "end" ? "确认已回缸" : confirmation !== null ? "确认放入此桶" : occupants.length ? "下一步：确认占用" : action === "changeBucket" ? "确认更换桶号" : "确认入桶"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
