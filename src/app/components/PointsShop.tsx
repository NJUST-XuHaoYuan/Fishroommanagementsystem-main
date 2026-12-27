import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ImagePlus, Package, Pencil, Plus, RefreshCw, Search, ShoppingBag, Store } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { usePermission } from "../utils/permissions";
import {
  compressShopImage, loadShopImage, productFields, requestShop, ShopRequestError,
  type Redemption, type ReviewAction, type ShopChange, type ShopData, type ShopItem, type ShopSession,
} from "../utils/pointsShop";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Panel = { kind: "item"; item?: ShopItem } | { kind: "review"; order: Redemption; action: ReviewAction };
type Save = (change: ShopChange) => void;
const states = { pending: "待发放", fulfilled: "已发放", cancelled: "已取消" };
const number = new Intl.NumberFormat("zh-CN");
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });
const buttonSize = "min-h-11 sm:min-h-9";
const message = (error: unknown) => error instanceof TypeError ? "网络连接失败，请稍后重试。" : error instanceof Error ? error.message : "请求失败，请稍后重试。";

function ProductPhoto({ path, viewer }: { path: string; viewer: ShopSession }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let url = "";
    loadShopImage(path, viewer, controller.signal).then(image => {
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(image);
        setSource(url);
      }
    }).catch(() => { /* Keep the item usable even if its photo is unavailable. */ });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, viewer]);
  return source
    ? <img src={source} alt="" className="size-full object-cover" />
    : <Package aria-hidden className="size-6 text-muted-foreground" />;
}

function ItemEditor({ item, viewer, save, back }: {
  item?: ShopItem; viewer: ShopSession; save: Save; back: () => void;
}) {
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);

  async function selectPhoto(file?: File) {
    if (!file || processing) return;
    setProcessing(true);
    setError("");
    try { setPhoto(await compressShopImage(file)); }
    catch (cause) { setError(message(cause)); }
    finally { setProcessing(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (processing) return;
    try {
      const fields = productFields(new FormData(event.currentTarget), item, photo);
      if (fields.enabled && !confirmWrite("保存并上架商品？", "「" + fields.name + "」将以 " + number.format(fields.points) + " 积分展示，可兑 " + fields.stock + " 件。")) return;
      setError("");
      save({ kind: "item", body: { ...fields, mutationId: createOrderFollowupMutationId() } });
    } catch (cause) { setError(message(cause)); }
  }

  return <form onSubmit={submit} className="grid min-w-0 gap-4 text-sm">
    <div className="flex items-center gap-4">
      <div className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-lg border bg-muted">
        {photo ? <img alt="商品预览" className="size-full object-cover" src={photo} />
          : <ProductPhoto key={photo ?? item?.imageUrl} path={photo ?? item?.imageUrl ?? ""} viewer={viewer} />}
      </div>
      <div>
        <input hidden type="file" aria-label="选择商品照片" accept="image/png,image/jpeg,image/webp" ref={picker}
          onChange={event => { void selectPhoto(event.target.files?.[0]); event.target.value = ""; }} />
        <div className="flex flex-wrap gap-1">
          <Button type="button" size="sm" className={buttonSize} variant="outline" disabled={processing} onClick={() => picker.current?.click()}>
            <ImagePlus aria-hidden />{processing ? "正在压缩…" : (photo ?? item?.imageUrl) ? "更换照片" : "添加照片"}
          </Button>
          {(photo ?? item?.imageUrl) && <Button type="button" size="sm" variant="ghost" disabled={processing} onClick={() => setPhoto("")}>移除</Button>}
        </div>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">选填，建议使用方图。上传时自动压缩。</p>
      </div>
    </div>
    <label className="grid gap-1.5">商品名称
      <Input name="name" required maxLength={60} defaultValue={item?.name} placeholder="在小程序中展示的名称" />
    </label>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <label className="grid gap-1.5">所需积分
        <Input type="text" inputMode="numeric" name="points" required defaultValue={item?.points} placeholder="正整数" />
      </label>
      <label className="grid gap-1.5">可兑库存
        <Input type="text" inputMode="numeric" name="stock" required defaultValue={item?.stock} placeholder="件数" />
      </label>
      <label className="col-span-2 grid gap-1.5 sm:col-span-1">排序（从小到大）
        <Input type="text" inputMode="numeric" name="sortOrder" required defaultValue={item?.sortOrder ?? 0} />
      </label>
    </div>
    <label className="grid gap-1.5">商品说明
      <Textarea className="min-h-24" name="description" maxLength={500} defaultValue={item?.description} placeholder="选填，可说明规格、领取方式和使用条件" />
    </label>
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" name="enabled" className="size-4 accent-primary" defaultChecked={item?.enabled ?? false} />
      在小程序上架
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex justify-end gap-2 border-t pt-4">
      <Button type="button" variant="outline" onClick={back}>取消</Button>
      <Button type="submit" disabled={processing}>保存商品</Button>
    </div>
  </form>;
}

function Review({ order, action, customers, save, back }: {
  order: Redemption; action: ReviewAction; customers: Customer[]; save: Save; back: () => void;
}) {
  const [note, setNote] = useState("");
  const cancelling = action === "cancelled";
  const matches = customers.filter(customer => customer.id === order.customerId);
  const customer = matches.length === 1 && order.customerName && matches[0].name.trim() === order.customerName.trim() ? matches[0] : null;

  return <div className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-4">
      <strong className="text-base">{order.itemName} × 1</strong>
      <span className="font-semibold tabular-nums">{number.format(order.points)} 积分</span>
    </div>
    <dl className="grid grid-cols-[5em_1fr] gap-2">
      <dt className="text-muted-foreground">兑换时间</dt><dd>{date.format(new Date(order.createdAt))}</dd>
      <dt className="text-muted-foreground">客户</dt><dd>{order.customerName} · {order.memberNo}</dd>
      {customer && <>
        <dt className="text-muted-foreground">微信号</dt><dd className="select-all">{customer.wechat || "未填写"}</dd>
        <dt className="text-muted-foreground">联系电话</dt><dd className="select-all">{customer.phone || "未填写"}</dd>
        <dt className="text-muted-foreground">档案地址</dt><dd>{customer.address || "未填写"}</dd>
      </>}
    </dl>
    {order.blockReason && <p role="alert" className="font-medium text-destructive">{order.blockReason}</p>}
    {!customer && <p role="alert" className="text-destructive">客户档案缺失或已变化，请刷新客户管理页面，联系专属客服核实后再发放。</p>}
    <p className="rounded-md bg-muted p-3 leading-6">{cancelling
      ? "取消后，系统会退还本次兑换的 " + number.format(order.points) + " 积分，并恢复 1 件库存。"
      : "交付前请刷新商城，核对兑换状态和客户收货信息。实际交付后再确认发放，系统不会再次扣分。"}</p>
    <label className="grid gap-1.5">{cancelling ? "取消原因（必填，客户可见）" : "发放备注（选填，客户可见）"}
      <Textarea maxLength={200} value={note} onChange={e => setNote(e.target.value)} placeholder={cancelling ? "说明取消原因" : "可填写领取方式或快递单号"} />
    </label>
    <div className="flex justify-end gap-2 border-t pt-4">
      <Button variant="outline" onClick={back}>返回</Button>
      <Button variant={cancelling ? "destructive" : "default"} disabled={cancelling ? !note.trim() : !customer || !!order.blockReason}
        onClick={() => save({ kind: "review", id: order.id, body: { action, note: note.trim() } })}>
        {cancelling ? "确认取消并退分" : "确认已发放"}
      </Button>
    </div>
  </div>;
}

const pageSize = 20;
function itemStatus(item: ShopItem) {
  return !item.enabled ? "已下架" : item.stock === 0 ? "已兑完" : "上架中";
}

function ItemRow({ item, viewer, canManage, edit, save }: {
  item: ShopItem; viewer: ShopSession; canManage: boolean; edit: () => void; save: Save;
}) {
  function toggle() {
    const { id, revision, name, description, points, stock, sortOrder, enabled } = item;
    const detail = enabled ? "下架后，待发放的兑换仍需处理。" : "上架后会员可用 " + number.format(points) + " 积分兑换。";
    if (!confirmWrite("确认" + (enabled ? "下架" : "上架") + "「" + name + "」？", detail)) return;
    save({ kind: "item", body: {
      id, revision, name, description, points, stock, sortOrder, enabled: !enabled, mutationId: createOrderFollowupMutationId(),
    } });
  }
  return <li className="grid grid-cols-[3.75rem_minmax(0,1fr)] items-center gap-3 py-4 text-sm sm:grid-cols-[3.75rem_minmax(0,1fr)_auto]">
    <div className="grid size-[3.75rem] place-items-center overflow-hidden rounded-lg bg-muted">
      <ProductPhoto key={item.imageUrl} path={item.imageUrl} viewer={viewer} />
    </div>
    <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong>{item.name}</strong>
        <span className={item.enabled && item.stock ? "text-xs font-medium text-emerald-700 dark:text-emerald-300" : "text-xs text-muted-foreground"}>{itemStatus(item)}</span>
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
        <span className="font-medium text-foreground">{number.format(item.points)} 积分</span>
        <span>库存 {number.format(item.stock)}</span><span>排序 {item.sortOrder}</span>
      </div>
      {item.description && <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">{item.description}</p>}
    </div>
    {canManage && <div className="col-span-2 flex justify-end gap-2 sm:col-span-1">
      <Button size="sm" variant="ghost" className={buttonSize} onClick={toggle}>{item.enabled ? "下架" : "上架"}</Button>
      <Button size="sm" variant="outline" className={buttonSize} onClick={edit}><Pencil aria-hidden /> 编辑</Button>
    </div>}
  </li>;
}

function RedemptionRow({ order, review }: { order: Redemption; review: (action: ReviewAction) => void }) {
  return <li className="grid min-w-0 gap-3 py-4 text-sm [overflow-wrap:anywhere] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <strong>{order.itemName}</strong><span className="tabular-nums">{number.format(order.points)} 积分</span>
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{order.customerName || "客户档案待核对"}</span>
        <span className="select-all tabular-nums">{order.memberNo}</span>
        <time>{date.format(new Date(order.createdAt))}</time>
      </div>
      {order.status === "pending" && order.blockReason && <p className="text-sm font-medium text-destructive">{order.blockReason}</p>}
      {order.note && <p className="whitespace-pre-wrap leading-5">{order.note}</p>}
      {order.handledBy && <p className="text-xs text-muted-foreground">
        经办人 {order.handledBy} · {order.completedAt && date.format(new Date(order.completedAt))}
      </p>}
    </div>
    {order.status === "pending" ? <div className="flex items-center justify-end gap-2">
      <Button size="sm" variant="ghost" className={buttonSize} onClick={() => review("cancelled")}>取消兑换</Button>
      <Button size="sm" className={buttonSize} onClick={() => review("fulfilled")}>核对发放</Button>
    </div> : <span className="text-sm text-muted-foreground">{states[order.status]}</span>}
  </li>;
}

export function PointsShop({ customers }: { customers: Customer[] }) {
  const { state } = useStore();
  const permission = usePermission("customers");
  const [viewer] = useState(() => ({ session: captureNewCustomerSession(), user: state.user }));
  const [open, setOpen] = useState(false);
  const [itemsTab, setItemsTab] = useState(permission.isAdmin);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [data, setData] = useState<ShopData | null>(null);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<ShopChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("pending");
  const [limit, setLimit] = useState(pageSize);
  const current = useRef<AbortController | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [panel, itemsTab, status, query, error]);

  const canManage = permission.isAdmin && data?.canManage === true;
  const writing = useRef(false);
  function changeOpen(next: boolean) {
    if (writing.current) return;
    setOpen(next);
    setPanel(null);
    setQuery("");
    setStatus("pending");
    setLimit(pageSize);
    if (next) void run();
    else {
      current.current?.abort();
      current.current = null;
      setBusy(false);
      setData(null);
      setError("");
      setUncertain(null);
    }
  }

  async function run(change?: ShopChange) {
    if (current.current || !permission.canUpdate || (change?.kind === "item" && !canManage)) return;
    const controller = new AbortController();
    current.current = controller;
    setError("");
    setUncertain(null);
    setBusy(true);
    writing.current = !!change;
    let posting = !!change;
    const timeout = window.setTimeout(() => controller.abort(), 25_000);
    try {
      if (change) {
        await requestShop(viewer, controller.signal, change);
        if (current.current !== controller) return;
        posting = false;
        toast.success(change.kind === "item" ? "商品已保存" : change.body.action === "fulfilled" ? "已登记发放" : "兑换已取消，积分和库存已退回");
        if (change.kind === "item" && !change.body.id) setQuery("");
      }
      setPanel(null);
      setData(null);
      const result = await requestShop(viewer, controller.signal);
      if (current.current === controller) setData(result);
    } catch (cause) {
      if (current.current !== controller) return;
      const same = isNewCustomerSessionCurrent(viewer.session, viewer.user);
      if (!same || (cause instanceof ShopRequestError && [401, 403].includes(cause.status))) {
        setPanel(null);
        setData(null);
        setError(same ? message(cause) : "登录状态已变化，请重新登录。");
      } else if (posting && change && (!(cause instanceof ShopRequestError) || cause.status >= 500 || cause.status < 400)) {
        setUncertain(change);
        setError("提交结果暂时无法确认。可重试原操作，或刷新列表核对结果。");
      } else {
        setError(controller.signal.aborted ? "请求超时，请重试。" : message(cause));
      }
    } finally {
      window.clearTimeout(timeout);
      if (current.current === controller) {
        current.current = null;
        writing.current = false;
        setBusy(false);
      }
    }
  }

  if (!permission.canUpdate) return null;
  const term = query.trim().toLowerCase();
  const items = data?.items.filter(item => (item.name + " " + item.description).toLowerCase().includes(term)) ?? [];
  const orders = data?.redemptions.filter(row => (status === "all" || status === row.status)
    && [row.itemName, row.customerName, row.memberNo].some(value => value.toLowerCase().includes(term))) ?? [];
  const pending = data?.redemptions.filter(order => order.status === "pending").length ?? 0;
  const total = itemsTab ? items.length : orders.length;
  const title = !panel ? "积分商城" : panel.kind === "item" ? panel.item ? "编辑商品" : "新增商品"
    : panel.action === "fulfilled" ? "核对发放" : "取消兑换";
  function back() { setPanel(null); setError(""); }
  function switchTab(value: boolean) { setItemsTab(value); setQuery(""); setLimit(pageSize); setError(""); }
  const save: Save = change => { void run(change); };

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0"><Store className="size-3.5" aria-hidden />积分商城</Button>
    </DialogTrigger>
    <DialogContent ref={body} className="grid-cols-[minmax(0,1fr)] sm:max-w-2xl max-sm:[&_button]:min-h-[44px] max-sm:[&_input:not([type=checkbox])]:min-h-[44px] max-sm:[&_select]:min-h-[44px]" onInteractOutside={event => {
      if (panel || uncertain) event.preventDefault();
    }}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {panel && <Button variant="ghost" size="icon" disabled={busy || !!uncertain} aria-label="返回商城列表" onClick={back}><ArrowLeft aria-hidden /></Button>}
          {title}
        </DialogTitle>
        <DialogDescription className={panel ? "sr-only" : ""}>会员确认兑换后，系统扣除积分和库存。客服核对后安排发放。</DialogDescription>
      </DialogHeader>
      {error && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
        <p role="alert" className="min-w-0 grow text-destructive [overflow-wrap:anywhere]">{error}</p>
        {uncertain && <Button variant="outline" onClick={() => save(uncertain)}>重试原操作</Button>}
        <Button variant="outline" onClick={() => run()}>刷新列表</Button>
      </div>}
      {busy && <p className="text-sm text-muted-foreground" role="status">{writing.current ? "正在提交…" : "正在加载…"}</p>}
      {data && <fieldset disabled={busy || !!uncertain} className="min-w-0">
        {panel?.kind === "item" && canManage ? <ItemEditor item={panel.item} viewer={viewer} save={save} back={back} />
          : panel?.kind === "review" ? <Review {...panel} customers={customers} save={save} back={back} />
          : <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
            <div className="flex items-center gap-4 border-b text-sm">
              <button type="button" className="min-h-11 border-b-2 border-transparent text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-foreground"
                aria-pressed={itemsTab} onClick={() => switchTab(true)}>兑换商品</button>
              <button type="button" className="flex min-h-11 items-center gap-1.5 border-b-2 border-transparent text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-foreground"
                aria-pressed={!itemsTab} onClick={() => switchTab(false)}>兑换记录
                {pending > 0 && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">待发 {pending}</span>}
              </button>
              <Button size="icon" variant="ghost" aria-label="刷新商城" className="ml-auto" onClick={() => run()}><RefreshCw aria-hidden /></Button>
            </div>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input type="search" className="h-11 pl-9" aria-label={itemsTab ? "搜索商品" : "搜索兑换记录"}
                  value={query} placeholder={itemsTab ? "搜索商品名称或说明" : "客户、会员编号或商品"}
                  onChange={e => { setQuery(e.target.value); setLimit(pageSize); }} />
              </div>
              {itemsTab ? canManage && <Button className="h-11" onClick={() => setPanel({ kind: "item" })}><Plus aria-hidden />新增商品</Button>
                : <select className="h-11 rounded-md border bg-card px-2 text-sm" aria-label="兑换状态" value={status}
                  onChange={e => { setStatus(e.target.value); setLimit(pageSize); }}>
                  <option value="pending">待发放</option><option value="fulfilled">已发放</option>
                  <option value="cancelled">已取消</option><option value="all">全部</option>
                </select>}
            </div>
            {itemsTab ? <p className="text-xs text-muted-foreground">共 {items.length} 件商品 · {canManage ? "按排序值从小到大展示" : "商品由管理员维护"}</p>
              : <p className="text-xs text-muted-foreground">交付前请刷新核对。显示全部待发放和最近 200 条已处理记录。</p>}
            {total ? <ul className="divide-y border-t">
              {itemsTab ? items.slice(0, limit).map(item => <ItemRow key={item.id} item={item} viewer={viewer} canManage={canManage} save={save}
                edit={() => setPanel({ kind: "item", item })} />)
                : orders.slice(0, limit).map(order => <RedemptionRow key={order.id} order={order} review={action => setPanel({ kind: "review", action, order })} />)}
            </ul> : <div className="grid justify-items-center gap-3 border-t px-4 py-10 text-center text-sm text-muted-foreground">
              <ShoppingBag aria-hidden className="size-7" />
              <span>{term ? "没有找到匹配的结果" : itemsTab ? "商城还没有商品" : status === "pending" ? "暂时没有待发放的兑换" : "暂无相关兑换记录"}</span>
              {term && <Button variant="outline" onClick={() => setQuery("")}>清空搜索</Button>}
            </div>}
            {total > limit && <Button variant="outline" onClick={() => setLimit(limit + pageSize)}>加载更多（还剩 {total - limit} 条）</Button>}
          </div>}
      </fieldset>}
    </DialogContent>
  </Dialog>;
}
