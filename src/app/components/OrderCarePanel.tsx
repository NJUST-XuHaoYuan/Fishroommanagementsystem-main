import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, NotebookPen, Pencil, Plus, RefreshCw } from "lucide-react";
import { useStore, type Order, type OrderCare, type OrderItem } from "../store";
import { authJsonHeaders, getAuthSessionExpiresAt } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { OrderCareDraftDialog } from "./OrderCareDraftDialog";
import { Button } from "./ui/button";

type Props = {
  order: Order; canManage: boolean;
  onCareChange?: (items: Array<{ stockItemId: string; care?: OrderCare }>) => void;
};
type CareView = OrderCare & {
  stockItemId: string; revision: string; cleared?: boolean;
  updatedAt?: string; operator?: string;
};

function originalId(item: OrderItem) {
  return item.saleStockItemId || item.stockItemId;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0 space-y-1">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="break-words font-medium tabular-nums">{children}</dd>
  </div>;
}

function MemoFacts({ memo }: { memo: OrderCare }) {
  const { fee, used, expiresOn, replacementFees } = memo;
  if (fee == null && !expiresOn && used == null && !replacementFees?.some(value => value != null)) return null;
  return <dl className="grid grid-cols-2 gap-4 rounded-md bg-muted/50 p-3 sm:grid-cols-3">
    {fee != null && <Fact label="Care 金额">¥{fee.toFixed(2)}</Fact>}
    {expiresOn && <Fact label="到期日">{expiresOn}</Fact>}
    {used != null && <Fact label="已换新">{used} 次</Fact>}
    {replacementFees?.map((value, i) => value == null ? null :
      <Fact key={i} label={`第 ${i + 1} 次换新费`}>¥{value.toFixed(2)}</Fact>)}
  </dl>;
}

export function OrderCarePanel({ order, canManage, onCareChange }: Props) {
  const { state, activeSiteId } = useStore();
  const session = captureNewCustomerSession();
  const [, refreshSession] = useState(0);
  useEffect(() => {
    const changed = () => refreshSession(v => v + 1);
    const expires = getAuthSessionExpiresAt();
    const timer = expires ? window.setTimeout(changed, Math.max(1, Math.min(expires - Date.now() + 10, 2147483647))) : undefined;
    window.addEventListener("storage", changed);
    window.addEventListener("focus", changed);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", changed);
      window.removeEventListener("focus", changed);
    };
  }, [session?.key]);
  if (!session || !isNewCustomerSessionCurrent(session, state.user)) return <p role="alert">登录状态已变化，请刷新后重试。</p>;
  const site = order.siteId || "nanjing";
  if (!order.id || (activeSiteId !== "all" && site !== activeSiteId)) return <p role="alert">请选择订单所在的场地。</p>;
  const context = JSON.stringify([session.key, activeSiteId, site, canManage, order.id,
    order.items.map(item => [originalId(item), item.stockItemId])]);
  return <CareRecord key={context} order={order} session={session} canManage={canManage} onCareChange={onCareChange} />;
}

function CareRecord({ order, session, canManage, onCareChange }: Pick<Props, "order" | "canManage" | "onCareChange"> & { session: NewCustomerSession }) {
  const { state } = useStore();
  const [selectedId, select] = useState("");
  const [views, setViews] = useState<CareView[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editor, edit] = useState(false);
  const [saving, setSaving] = useState(false);
  const changed = useRef(onCareChange); changed.current = onCareChange;
  const request = useRef<AbortController | null>(null);
  const pending = useRef<{ payload: string; id: string } | null>(null);
  const current = () => isNewCustomerSessionCurrent(session, state.user);
  async function sync(change?: OrderCare & { stockItemId: string; revision: string; action: "save" | "clear" }) {
    if (!current() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSuccess(""); setError("");
    if (change) setSaving(true); else setLoading(true);
    try {
      const endpoint = "/api/orders/care";
      let url = endpoint + "?orderId=" + encodeURIComponent(order.id);
      let write: RequestInit = {};
      if (change) {
        const payload = JSON.stringify(change);
        if (pending.current?.payload !== payload) {
          try { pending.current = { payload, id: createOrderFollowupMutationId() }; }
          catch { throw new Error("无法生成 Care 操作编号，请刷新重试。"); }
        }
        url = endpoint;
        write = { method: "POST", body: JSON.stringify({ orderId: order.id, ...change, clientMutationId: pending.current.id }) };
      }
      const resp = await fetch(url, { ...write, headers: authJsonHeaders(), signal: controller.signal, cache: "no-store" });
      const data = await resp.json().catch(() => null);
      if (!current() || controller.signal.aborted) return;
      if (!resp.ok || !data?.ok) {
        const message = resp.status === 409 ? "Care 备忘已变更，请刷新后核对最新记录。" :
          typeof data?.error === "string" ? data.error : "暂时无法读取 Care 备忘，请重试。";
        if (change && ![401, 403, 404, 409].includes(resp.status)) { setError(message); return; }
        setError(message); setViews(null); edit(false);
        return;
      }
      if (!Array.isArray(data.items) || (data.orderId && data.orderId !== order.id)
        || data.items.some((item: CareView) => !item?.stockItemId || typeof item.revision !== "string")
        || (change && !data.items.some((item: CareView) => item.stockItemId === change.stockItemId
          && Boolean(item.cleared) === (change.action === "clear")))) {
        setError("Care 备忘与当前订单不一致，请刷新核对。"); setViews(null); edit(false);
        return;
      }
      setViews(data.items);
      pending.current = null;
      changed.current?.(data.items.map(({ stockItemId, cleared, fee, expiresOn, replacementFees, used, note }: CareView) => ({
        stockItemId, care: cleared ? undefined : { fee, expiresOn, replacementFees, used, note },
      })));
      if (change) { edit(false); setSuccess(change.action === "clear" ? "已清除这条鱼的 Care 备忘" : "Care 备忘已保存"); }
    } catch (cause) {
      if (!current() || controller.signal.aborted) return;
      if (change) {
        setError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "无法确认是否已保存，直接重试不会重复登记。");
        return;
      }
      setViews(null); setError("无法加载 Care 备忘，请刷新重试。");
    } finally {
      if (request.current === controller) { request.current = null; setLoading(false); setSaving(false); }
    }
  }
  useEffect(() => {
    void sync();
    return () => { request.current?.abort(); request.current = null; };
  }, []);

  const products = new Map(state.products.map(p => [p.id, p]));
  const byId = new Map(views?.map(v => [v.stockItemId, v]));
  const rows = order.items.map(item => {
    const id = originalId(item);
    const product = products.get(item.productId);
    const name = product?.name || item.productId;
    const size = product?.size;
    const view = byId.get(id);
    const memo = view?.cleared ? undefined : view;
    return { id, name, size, item, view, memo };
  });
  const recorded = rows.filter(row => row.memo);
  const selected = rows.find(row => row.id === selectedId) || recorded[0] || rows[0];
  const memo = selected?.memo;
  return <section aria-label="海森 Care 备忘" className="min-w-0 space-y-4 text-sm">
    <header className="flex items-start justify-between gap-2">
      <div className="min-w-0 space-y-1">
        <h3 className="flex flex-wrap items-center gap-2 font-semibold"><NotebookPen className="size-5 text-primary" />海森 Care
          {views && <span className="text-xs font-normal text-muted-foreground">{recorded.length} / {rows.length} 条已记录</span>}
        </h3>
        <p className="text-xs leading-5 text-muted-foreground">按鱼只记录约定和换新情况，仅供备忘，不影响收款、库存或发货。</p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void sync()}>
        <RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} />刷新
      </Button>
    </header>
    {error && !editor && <p role="alert" className="text-destructive">{error}</p>}
    {success && <p role="status" className="text-primary">{success}</p>}
    {loading && !views && <p role="status" className="text-muted-foreground">正在加载 Care 备忘…</p>}
    {views && !selected && <p>本单暂无鱼只。</p>}
    {views && selected && <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(13rem,28%)_minmax(0,1fr)]">
      <nav aria-label="选择订单鱼只" className="max-h-48 divide-y overflow-y-auto rounded-lg border md:max-h-[55vh]">
        {rows.map(({ id, name, size, item, memo: rowMemo }, i) =>
          <button type="button" key={id + i} aria-pressed={selected.id === id}
            className="flex min-h-16 w-full items-center justify-between gap-2 px-3 py-3 text-left hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
            onClick={() => { select(id); setSuccess(""); }}>
            <span className="grid min-w-0 gap-1">
              <span className="break-words font-medium">{name} <span className="text-xs">{size}</span></span>
              <span className="break-all text-xs text-muted-foreground">{item.fishCode || id}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-xs">{rowMemo ? "已记录" : "未记录"}<ChevronRight className="size-3.5" /></span>
          </button>)}
      </nav>
      <article key={selected.id} className="min-w-0 space-y-4 rounded-lg border p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h4 className="break-words text-base font-semibold">{selected.name} {selected.size}</h4>
            <p className="break-all text-xs text-muted-foreground">库存编号 {selected.id}</p>
          </div>
          {canManage && <Button type="button" disabled={loading} onClick={() => { select(selected.id); edit(true); }}>
            {memo ? <><Pencil />编辑备忘</> : <><Plus />添加 Care 备忘</>}
          </Button>}
        </header>
        {memo ? <>
          <div className="space-y-1">
            <h5 className="font-medium text-primary">已记 Care</h5>
            {memo.note && <p className="whitespace-pre-wrap break-words leading-6">{memo.note}</p>}
          </div>
          <MemoFacts memo={memo} />
          {(memo.updatedAt || memo.operator) && <footer className="border-t pt-3 text-xs text-muted-foreground">
            {[memo.updatedAt?.replace("T", " ").slice(0, 16), memo.operator].filter(Boolean).join(" · ")}
          </footer>}
        </> : <p className="text-muted-foreground">该鱼暂无 Care 备忘。</p>}
        {editor && canManage && <OrderCareDraftDialog
          care={memo} name={[selected.name, selected.size, selected.id].filter(Boolean).join(" · ")}
          error={error} busy={saving} close={() => { if (!saving) { edit(false); setError(""); } }}
          save={fields => void sync({ ...fields, stockItemId: selected.id, revision: selected.view?.revision || "", action: fields ? "save" : "clear" })} />}
      </article>
    </div>}
  </section>;
}
