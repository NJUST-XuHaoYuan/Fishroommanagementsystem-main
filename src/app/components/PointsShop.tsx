import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ImagePlus, Package, Pencil, Plus, RefreshCw, Search, ShoppingBag, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { usePermission } from "../utils/permissions";
import {
  compressShopImage, loadShopImage, maxVariants, pointsPerYuan, productFields, requestShop, ShopRequestError, voucherOptions,
  type Redemption, type ReviewAction, type ShopChange, type ShopData, type ShopItem, type ShopSession, type ShopVariant,
} from "../utils/pointsShop";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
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

function VoucherPicture({ amount }: { amount: number }) {
  return <img src={`/assets/vouchers-v1/${amount}.jpg`} alt="" className="block aspect-[2/1] w-full rounded-sm object-contain" />;
}

function priceLabel({ points, voucherAmounts, variants }: Pick<ShopItem, "points" | "voucherAmounts" | "variants">) {
  const ranged = (voucherAmounts?.length ?? 0) > 1 || variants?.some(variant => variant.points !== points);
  return number.format(points) + (ranged ? " 积分起" : " 积分");
}

function VariantEditor({ initial }: { initial?: ShopVariant[] }) {
  const [rows, setRows] = useState(() => (initial ?? [{ name: "", points: 0, stock: 0 }])
    .map((entry, key) => ({ key, name: entry.name, points: String(entry.points || ""), stock: String(entry.stock) })));
  const nextKey = useRef(rows.length);
  const update = (key: number, field: keyof ShopVariant, value: string) =>
    setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
  const stock = rows.reduce((sum, row) => sum + Number(row.stock), 0);
  return <div className="grid min-w-0 gap-3">
    {rows.map(({ key, name, points, stock }, index) => <div key={key}
      className="grid grid-cols-[repeat(2,minmax(0,1fr))_auto] items-end gap-2 border-b pb-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
      <label className="col-span-2 grid gap-1.5 sm:col-span-1">规格名称
        <Input name="variantName" maxLength={30} required placeholder="例如 100 克" value={name}
          onChange={event => update(key, "name", event.target.value)} />
      </label>
      <label className="col-start-1 grid gap-1.5 sm:col-start-auto">所需积分
        <Input name="variantPoints" inputMode="numeric" required placeholder="正整数" value={points}
          onChange={event => update(key, "points", event.target.value)} />
      </label>
      <label className="grid gap-1.5">可兑库存
        <Input name="variantStock" inputMode="numeric" required value={stock} onChange={event => update(key, "stock", event.target.value)} />
      </label>
      <Button type="button" size="icon" variant="ghost" className="col-start-3 row-start-1 sm:col-start-4"
        aria-label={`删除规格 ${index + 1}`} disabled={rows.length === 1}
        onClick={() => setRows(current => current.filter(row => row.key !== key))}><Trash2 aria-hidden /></Button>
    </div>)}
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" size="sm" variant="outline" disabled={rows.length >= maxVariants}
        onClick={() => setRows([...rows, { key: nextKey.current++, name: "", points: "", stock: "0" }])}><Plus aria-hidden />添加规格</Button>
      <span className="text-xs text-muted-foreground">已设 {rows.length}/{maxVariants} 个规格 · 总库存 {Number.isSafeInteger(stock) && stock >= 0 ? number.format(stock) : "—"}</span>
    </div>
  </div>;
}

function ItemEditor({ item, categories, viewer, save, back }: {
  item?: ShopItem; categories: string[]; viewer: ShopSession; save: Save; back: () => void;
}) {
  const [multiple, setMultiple] = useState(!!item?.variants);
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
      const detail = fields.voucherAmounts
        ? "可选面额为 " + fields.voucherAmounts.join("、") + " 元，每元 " + pointsPerYuan + " 积分，共可兑换 " + fields.stock + " 张。"
        : "「" + fields.name + "」将以 " + priceLabel(fields) + " 展示，共可兑换 " + fields.stock + " 件。";
      if (fields.enabled && !confirmWrite(item?.voucherAmounts ? "保存并开放兑券？" : "保存并上架商品？", detail)) return;
      setError("");
      save({ kind: "item", body: { ...fields, mutationId: createOrderFollowupMutationId() } });
    } catch (cause) { setError(message(cause)); }
  }

  return <form onSubmit={submit} className="grid min-w-0 gap-4 text-sm">
    {!item?.voucherAmounts && <div className="flex items-center gap-4">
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
    </div>}
    {item?.voucherAmounts ? <>
      <input type="hidden" name="name" value={item.name} />
      <input type="hidden" name="category" value={item.category} />
      <input type="hidden" name="sortOrder" value={item.sortOrder} />
    </> : <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <label className="grid gap-1.5">商品名称
        <Input name="name" required maxLength={60} defaultValue={item?.name} placeholder="在小程序中展示的名称" />
      </label>
      <label className="grid gap-1.5">商品分类
        <Input name="category" maxLength={20} list="points-shop-categories" defaultValue={item?.category} placeholder="选填，可选择已有分类或输入新分类" />
        <datalist id="points-shop-categories">{categories.map(category => <option key={category} value={category} />)}</datalist>
      </label>
    </div>}
    {item?.voucherAmounts && <fieldset className="min-w-0">
      <legend>可兑换面额</legend>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">每 1 元抵用金额需 {pointsPerYuan} 积分，所有面额共用库存。</p>
      <div className="mt-2 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 md:grid-cols-4 md:gap-3">
        {[...voucherOptions].reverse().map(amount => <label key={amount}
          className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-md border p-2 tabular-nums has-checked:border-primary has-checked:bg-accent/40">
          <VoucherPicture amount={amount} />
          <span className="flex items-center gap-1">
            <span className="font-semibold">{number.format(amount)} 元</span>
            <input type="checkbox" name="voucherAmounts" value={amount} defaultChecked={item.voucherAmounts?.includes(amount)} className="ml-auto size-4 min-h-0! shrink-0 accent-primary" />
          </span>
          <span className="-mt-1 text-xs text-muted-foreground">{number.format(amount * pointsPerYuan)} 积分</span>
        </label>)}
      </div>
    </fieldset>}
    {!item?.voucherAmounts && <>
      <div className="flex flex-wrap items-center gap-x-5">
        <span>商品规格</span>
        {[false, true].map(mode => <label key={String(mode)} className="flex min-h-10 cursor-pointer items-center gap-2">
          <input type="radio" name="variantMode" value={mode ? "multiple" : "single"} checked={multiple === mode}
            className="size-4 accent-primary" onChange={() => setMultiple(mode)} />
          {mode ? "多规格" : "单规格"}
        </label>)}
      </div>
      <fieldset hidden={!multiple} disabled={!multiple} className="min-w-0">
        <VariantEditor initial={item?.variants} />
      </fieldset>
    </>}
    <fieldset hidden={multiple} disabled={multiple} className="min-w-0">
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
        {!item?.voucherAmounts && <label className="grid gap-1.5">所需积分
          <Input type="text" inputMode="numeric" name="points" required defaultValue={item?.variants ? undefined : item?.points} placeholder="正整数" />
        </label>}
        <label className="grid gap-1.5">可兑库存{item?.voucherAmounts ? "（张）" : ""}
          <Input type="text" inputMode="numeric" name="stock" required defaultValue={item?.variants ? undefined : item?.stock} placeholder={item?.voucherAmounts ? "张数" : "件数"} />
        </label>
      </div>
    </fieldset>
    <label className="grid gap-1.5">{item?.voucherAmounts ? "兑换补充说明" : "商品说明"}
      <Textarea className="min-h-24" name="description" maxLength={500} defaultValue={item?.description}
        placeholder={item?.voucherAmounts ? "选填，显示在确认兑换页" : "选填，可说明规格、领取方式和使用条件"} />
    </label>
    <div className="flex flex-wrap items-end justify-between gap-3">
      {!item?.voucherAmounts && <label className="grid gap-1.5">排序（从小到大）
        <Input className="max-w-32" type="text" inputMode="numeric" name="sortOrder" required defaultValue={item?.sortOrder ?? 0} />
      </label>}
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input type="checkbox" name="enabled" className="size-4 accent-primary" defaultChecked={item?.enabled ?? false} />
        {item?.voucherAmounts ? "开放积分兑券，关闭不影响已到账的券" : "在小程序上架"}
      </label>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex justify-end gap-2 border-t pt-4">
      <Button type="button" variant="outline" onClick={back}>取消</Button>
      <Button type="submit" disabled={processing}>{item?.voucherAmounts ? "保存设置" : "保存商品"}</Button>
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
    {order.voucherAmount && <div className="max-w-xs"><VoucherPicture amount={order.voucherAmount} /></div>}
    <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-4">
      <strong className="text-base">{order.itemName}</strong>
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
      ? "取消后，系统会退还本次兑换的 " + number.format(order.points) + " 积分，并恢复 " + (order.quantity ?? 1) + (order.voucherAmount ? " 张库存。" : " 件库存。")
      : order.voucherAmount ? "旧版待发放记录。核对后确认，抵扣券将直接进入客户券包，积分不会重复扣除。"
      : "交付前请刷新商城，核对兑换状态和客户收货信息。实际交付后再确认发放，系统不会再次扣分。"}</p>
    <label className="grid gap-1.5">{cancelling ? "取消原因（必填，客户可见）" : "发放备注（选填，客户可见）"}
      <Textarea maxLength={200} value={note} onChange={e => setNote(e.target.value)}
        placeholder={cancelling ? "说明取消原因" : order.voucherAmount ? "可填写发放方式或使用说明" : "可填写领取方式或快递单号"} />
    </label>
    <div className="flex justify-end gap-2 border-t pt-4">
      <Button variant="outline" onClick={back}>返回</Button>
      <Button variant={cancelling ? "destructive" : "default"} disabled={cancelling ? !note.trim() : !customer || !!order.blockReason}
        onClick={() => save({ kind: "review", id: order.id, body: { action, note: note.trim() } })}>
        {cancelling ? "确认取消并退分" : order.voucherAmount ? "确认发到券包" : "确认已发放"}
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
    const detail = enabled ? "下架后，待发放的兑换仍需处理。" : "上架后在小程序显示 " + priceLabel(item) + "。";
    if (!confirmWrite("确认" + (enabled ? "下架" : "上架") + "「" + name + "」？", detail)) return;
    save({ kind: "item", body: {
      id, revision, name, description, category: item.category ?? "", points, stock, sortOrder, enabled: !enabled, mutationId: createOrderFollowupMutationId(),
      ...(item.voucherAmounts ? { voucherAmounts: item.voucherAmounts } : {}),
      ...(item.variants ? { variants: item.variants } : {}),
    } });
  }
  return <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 py-4 text-sm md:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:gap-4">
    <div className="w-24 sm:w-36">
      {item.voucherAmounts ? <VoucherPicture amount={item.voucherAmounts[0]} />
        : <div className="mx-auto grid size-16 place-items-center overflow-hidden rounded-lg bg-muted">
          <ProductPhoto key={item.imageUrl} path={item.imageUrl} viewer={viewer} />
        </div>}
    </div>
    <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong>{item.name}</strong>
        {item.category && <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{item.category}</span>}
        <span className={item.enabled && item.stock ? "text-xs font-medium text-emerald-700 dark:text-emerald-300" : "text-xs text-muted-foreground"}>{itemStatus(item)}</span>
      </div>
      {item.voucherAmounts && <p className="text-xs leading-5">面额 {item.voucherAmounts.join("、")}&nbsp;元</p>}
      {item.variants && <details className="text-xs leading-5">
        <summary className="cursor-pointer text-primary">{item.variants.length} 个规格 · {item.variants.slice(0, 3).map(v => v.name).join("、")}{item.variants.length > 3 ? "…" : ""}</summary>
        <ul className="divide-y tabular-nums">{item.variants.map(variant => <li key={variant.name} className="flex flex-wrap justify-between gap-x-2 py-1">
          <span>{variant.name}</span><span>{number.format(variant.points)} 积分 · 库存 {number.format(variant.stock)}</span>
        </li>)}</ul>
      </details>}
      {item.description && <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">{item.description}</p>}
    </div>
    <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums md:col-span-1 md:gap-x-5">
      <span className="font-semibold md:min-w-28 md:text-right">{priceLabel(item)}</span>
      <span className="text-xs text-muted-foreground md:min-w-24">库存 {number.format(item.stock)} {item.voucherAmounts ? "张" : "件"}</span>
      <span className="text-xs text-muted-foreground md:min-w-16">排序 {item.sortOrder}</span>
    </div>
    {canManage && <div className="col-span-2 flex justify-end gap-2 md:col-span-1">
      <Button size="sm" variant="ghost" className={buttonSize} onClick={toggle}>{item.enabled ? "下架" : "上架"}</Button>
      <Button size="sm" variant="outline" className={buttonSize} onClick={edit}><Pencil aria-hidden /> 编辑</Button>
    </div>}
  </li>;
}

function VoucherOverview({ item, canManage, edit }: { item: ShopItem; canManage: boolean; edit: () => void }) {
  const amounts = [...(item.voucherAmounts ?? [])].sort((a, b) => b - a);
  return <section className="mb-1 space-y-4 border-b pb-5" aria-label="券包兑换设置">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="flex flex-wrap items-center gap-3 text-base font-semibold">积分兑券
          <span className={item.enabled && item.stock ? "text-sm text-emerald-700 dark:text-emerald-300" : "text-sm text-muted-foreground"}>
            {!item.enabled ? "暂停兑换" : item.stock ? "开放中" : "已兑完"}
          </span>
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">剩余 <strong className="text-foreground">{number.format(item.stock)}</strong> 张 · 全部面额共用库存，兑换后立即到账</p>
      </div>
      {canManage && <Button variant="outline" onClick={edit}><Pencil aria-hidden />兑换设置</Button>}
    </div>
    <ul className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4 xl:grid-cols-7">
      {amounts.map(amount => <li key={amount} className="min-w-0 tabular-nums">
        <VoucherPicture amount={amount} />
        <div className="mt-1.5 text-sm font-semibold">{number.format(amount)} 元</div>
        <p className="text-xs text-muted-foreground">{number.format(amount * pointsPerYuan)} 积分</p>
      </li>)}
    </ul>
  </section>;
}

function RedemptionRow({ order, review }: { order: Redemption; review: (action: ReviewAction) => void }) {
  return <li className="grid min-w-0 gap-3 py-4 text-sm [overflow-wrap:anywhere] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
    <div className="flex min-w-0 items-center gap-3">
      {order.voucherAmount && <div className="w-20 shrink-0 sm:w-32"><VoucherPicture amount={order.voucherAmount} /></div>}
      <div className="grid min-w-0 gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <strong>{order.itemName}</strong><span className="tabular-nums">{number.format(order.points)} 积分</span>
        </div>
        <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{order.customerName || "客户档案待核对"}</span>
          <span className="select-all tabular-nums">{order.memberNo}</span>
          <time>{date.format(new Date(order.createdAt))}</time>
        </div>
        {order.status === "pending" && order.blockReason && <p className="text-sm font-medium text-destructive">{order.blockReason}</p>}
        {order.usedAt && <p className="text-xs tabular-nums">{order.orderNo && "订单 " + order.orderNo + " · "}{date.format(new Date(order.usedAt))} 抵扣</p>}
        {order.note && <p className="whitespace-pre-wrap leading-5">{order.note}</p>}
        {order.handledBy && <p className="text-xs text-muted-foreground">
          经办人 {order.handledBy} · {order.completedAt && date.format(new Date(order.completedAt))}
        </p>}
      </div>
    </div>
    {order.status === "pending" ? <div className="flex items-center justify-end gap-2">
      <Button size="sm" variant="ghost" className={buttonSize} onClick={() => review("cancelled")}>取消兑换</Button>
      <Button size="sm" className={buttonSize} onClick={() => review("fulfilled")}>核对发放</Button>
    </div> : <span className="text-sm text-muted-foreground">{order.usedAt ? "已抵扣" : order.voucherAmount && order.status === "fulfilled" ? "可使用" : states[order.status]}</span>}
  </li>;
}

export function PointsShop({ customers, wallet = false }: { customers: Customer[]; wallet?: boolean }) {
  const { state } = useStore();
  const permission = usePermission("customers");
  const [viewer] = useState(() => ({ session: captureNewCustomerSession(), user: state.user, wallet }));
  const [itemsTab, setItemsTab] = useState(!wallet && permission.isAdmin);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [data, setData] = useState<ShopData | null>(null);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<ShopChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState(wallet ? "all" : "pending");
  const [limit, setLimit] = useState(pageSize);
  const current = useRef<AbortController | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (permission.canUpdate) void run();
    return () => { current.current?.abort(); current.current = null; };
  }, [permission.canUpdate]);
  useEffect(() => {
    body.current?.closest(".fishroom-content")?.scrollTo(0, 0);
  }, [panel, itemsTab, error]);

  const canManage = permission.isAdmin && data?.canManage === true;
  const writing = useRef(false);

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
        toast.success(change.kind === "item" ? wallet ? "兑换设置已保存" : "商品已保存" : change.body.action === "fulfilled" ? "已登记发放" : "兑换已取消，积分和库存已退回");
        if (change.kind === "item") {
          if (!change.body.id) setQuery("");
          if (category && category !== change.body.category) setCategory("");
        }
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
  const categories = Array.from(new Set(data?.items.map(item => item.category).filter(Boolean)));
  const items = data?.items.filter(item => (!category || item.category === category) &&
    [item.name, item.description, item.category, ...(item.variants?.map(v => v.name) ?? []), ...(item.voucherAmounts ?? [])]
      .some(value => String(value ?? "").toLowerCase().includes(term))) ?? [];
  const orders = data?.redemptions.filter(row => (status === "all" || status === (row.usedAt ? "used" : row.status))
    && [row.itemName, row.customerName, row.memberNo, row.orderNo ?? ""].some(value => value.toLowerCase().includes(term))) ?? [];
  const pending = data?.redemptions.filter(order => order.status === "pending").length ?? 0;
  const total = itemsTab ? items.length : orders.length;
  const title = !panel ? wallet ? "抵扣券管理" : "积分商城" : panel.kind === "item" ? wallet ? "兑换设置" : panel.item ? "编辑商品" : "新增商品"
    : panel.action === "fulfilled" ? "核对发放" : "取消兑换";
  function back() { setPanel(null); setError(""); }
  function switchTab(value: boolean) { setItemsTab(value); setQuery(""); setCategory(""); setLimit(pageSize); setError(""); }
  const save: Save = change => { void run(change); };

  return <div ref={body} className="fr-stack max-sm:[&_button]:min-h-[44px] max-sm:[&_input:not([type=checkbox])]:min-h-[44px] max-sm:[&_select]:min-h-[44px]">
    <div className="fr-page-head">
      <div className="flex items-center gap-2">
        {panel && <Button variant="ghost" size="icon" disabled={busy || !!uncertain} aria-label={wallet ? "返回抵扣券管理" : "返回商城列表"} onClick={back}><ArrowLeft aria-hidden /></Button>}
        <h2>{title}</h2>
      </div>
      {!panel && <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" disabled={busy || !!uncertain} aria-label={wallet ? "刷新抵扣券" : "刷新商城"} onClick={() => run()}><RefreshCw aria-hidden /></Button>
        {!wallet && itemsTab && canManage && <Button disabled={busy || !!uncertain} onClick={() => setPanel({ kind: "item" })}><Plus aria-hidden />新增商品</Button>}
      </div>}
    </div>
    {error && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
      <p role="alert" className="min-w-0 grow text-destructive [overflow-wrap:anywhere]">{error}</p>
      {uncertain && <Button variant="outline" onClick={() => save(uncertain)}>重试原操作</Button>}
      <Button variant="outline" onClick={() => run()}>刷新列表</Button>
    </div>}
    {busy && <p className="text-sm text-muted-foreground" role="status">{writing.current ? "正在提交…" : "正在加载…"}</p>}
    {data && <fieldset disabled={busy || !!uncertain} className={"fishroom-card min-w-0 p-3 sm:p-5" +
      (panel?.kind === "item" && panel.item?.voucherAmounts ? " max-w-4xl" : panel ? " max-w-2xl" : "")}>
      {panel?.kind === "item" && canManage ? <ItemEditor item={panel.item} categories={categories} viewer={viewer} save={save} back={back} />
        : panel?.kind === "review" ? <Review {...panel} customers={customers} save={save} back={back} />
        : <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
          {wallet && data.items[0] && <VoucherOverview item={data.items[0]} canManage={canManage}
            edit={() => setPanel({ kind: "item", item: data.items[0] })} />}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {wallet ? <h3 className="text-base font-semibold">兑券与抵扣记录
              {pending > 0 && <span className="ml-2 text-sm text-amber-800">待发放 {pending}</span>}
            </h3> : <div className="flex flex-wrap items-center gap-x-5 border-b text-sm max-md:w-full md:border-0">
              <button type="button" className="min-h-11 border-b-2 border-transparent text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-foreground"
                aria-pressed={itemsTab} onClick={() => switchTab(true)}>兑换商品</button>
              <button type="button" className="flex min-h-11 items-center gap-1.5 border-b-2 border-transparent text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-foreground"
                aria-pressed={!itemsTab} onClick={() => switchTab(false)}>兑换记录
                {pending > 0 && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">待发 {pending}</span>}
              </button>
            </div>}
            <div className="flex w-full min-w-0 gap-2 md:w-96">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input type="search" className="h-11 pl-9" aria-label={itemsTab ? "搜索商品" : "搜索兑换记录"}
                  value={query} placeholder={wallet ? "客户 / 编号 / 面额 / 订单号" : itemsTab ? "商品 / 分类 / 规格" : "客户 / 编号 / 商品"}
                  onChange={e => { setQuery(e.target.value); setLimit(pageSize); }} />
              </div>
              {itemsTab && categories.length > 0 && <select aria-label="筛选商品分类" className="h-11 max-w-[40%] rounded-md border bg-card px-2 text-sm" value={category}
                onChange={e => { setCategory(e.target.value); setLimit(pageSize); }}>
                <option value="">全部分类</option>
                {categories.map(value => <option key={value} value={value}>{value}</option>)}
              </select>}
              {!itemsTab && <select className="h-11 rounded-md border bg-card px-2 text-sm" aria-label="兑换状态" value={status}
                  onChange={e => { setStatus(e.target.value); setLimit(pageSize); }}>
                  <option value="pending">待发放</option><option value="fulfilled">{wallet ? "可使用" : "已发放"}</option>
                  {wallet && <option value="used">已抵扣</option>}
                  <option value="cancelled">已取消</option><option value="all">全部</option>
                </select>}
            </div>
          </div>
          {itemsTab ? <p className="text-xs text-muted-foreground">共 {items.length} 件商品 · {canManage ? "按排序值从小到大展示" : "商品由管理员维护"}</p>
            : <p className="text-xs text-muted-foreground">{wallet ? "显示最近 200 条已处理记录和全部待发放记录。每笔订单限抵一张。" : "交付前请刷新核对。显示全部待发放和最近 200 条已处理记录。"}</p>}
          {total ? <ul className="divide-y border-t">
            {itemsTab ? items.slice(0, limit).map(item => <ItemRow key={item.id} item={item} viewer={viewer} canManage={canManage} save={save}
              edit={() => setPanel({ kind: "item", item })} />)
              : orders.slice(0, limit).map(order => <RedemptionRow key={order.id} order={order} review={action => setPanel({ kind: "review", action, order })} />)}
          </ul> : <div className="grid justify-items-center gap-3 border-t px-4 py-10 text-center text-sm text-muted-foreground">
            <ShoppingBag aria-hidden className="size-7" />
            <span>{term || category ? "没有找到匹配的结果" : itemsTab ? "商城还没有商品" : status === "pending" ? "暂时没有待发放的兑换" : "暂无相关兑换记录"}</span>
            {(term || category) && <Button variant="outline" onClick={() => { setQuery(""); setCategory(""); }}>清空筛选</Button>}
          </div>}
          {total > limit && <Button variant="outline" onClick={() => setLimit(limit + pageSize)}>加载更多（还剩 {total - limit} 条）</Button>}
        </div>}
    </fieldset>}
  </div>;
}
