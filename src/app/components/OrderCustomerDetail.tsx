import { useMemo, useState, type ReactNode } from "react";
import { CheckCircle, ChevronLeft, ChevronRight, Headset, RefreshCw, UserRound } from "lucide-react";
import { useStore, type Customer, type Order, type Personnel } from "../store";
import { orderSourceLabel } from "../utils/orderSources";
import { storedValueMoney } from "../utils/storedValue";
import { useOrderCustomerService } from "./OrderCustomerService";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

const pageSize = 5;
const currency = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => "¥" + currency.format(value);

// Transferring the customer doesn't reassign historical orders.
export function orderOwnerName(order: Pick<Order, "contactPerson" | "contactPersonnelId">, people: Personnel[]) {
  const recorded = order.contactPerson?.trim();
  if (recorded) return recorded;
  const id = order.contactPersonnelId?.trim();
  return (id && people.find(person => person.id === id)?.name?.trim()) || "未登记";
}

function field(label: string, content: ReactNode, className = "") {
  return <div className={`min-w-0 ${className}`}>
    <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
    <dd className="mt-0.5 text-sm font-medium leading-5">{content || "—"}</dd>
  </div>;
}

export function CustomerAccountStrip({ service }: { service: ReturnType<typeof useOrderCustomerService> }) {
  if (service.error) return <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2 text-sm">
    <span>客户账户信息加载失败。{service.error}</span>
    <Button type="button" size="sm" variant="outline" onClick={service.retry}><RefreshCw className="size-3.5" />重试</Button>
  </div>;
  const { memberNo, points, storedValue, vouchers } = service.accountSummary ?? {};
  const unavailable = <span className="text-sm font-normal text-muted-foreground">无查看权限</span>;
  const pending = service.loading ? <span className="text-sm font-normal text-muted-foreground">查询中…</span> : null;
  return <dl aria-label="会员、储值与抵扣券" aria-busy={service.loading} className={"order-customer-account grid grid-cols-2 gap-y-4 rounded-lg bg-muted/60 py-4 tabular-nums " + (vouchers ? "md:grid-cols-5" : "md:grid-cols-4")}>
    <div><dt>微信小程序</dt><dd>{pending ?? (service.miniProgramBound
      ? <span className="inline-flex items-center gap-1.5 text-primary"><CheckCircle className="size-4" />已绑定</span> : "未绑定")}</dd></div>
    <div><dt>小程序用户编号</dt><dd className="select-all">{pending ?? (memberNo === undefined ? unavailable : memberNo ?? "—")}</dd></div>
    <div><dt>小程序积分余额</dt><dd>{pending ?? (points === undefined ? unavailable : points === null ? "—" :
      <>{points.toLocaleString("zh-CN")} <span className="text-xs font-normal text-muted-foreground">分</span></>)}</dd></div>
    <div><dt className="flex flex-wrap items-center gap-x-2">储值余额{storedValue?.enabled && <span className="font-medium text-primary">已开通</span>}</dt>
      <dd>{pending ?? (!storedValue ? unavailable : storedValue.enabled && storedValue.balanceFen !== null
        ? storedValueMoney(storedValue.balanceFen) : "未开通")}</dd></div>
    {vouchers && <div className="max-md:col-span-2"><dt>可用抵扣券</dt>
      <dd>{vouchers.count} 张{vouchers.count > 0 && <span className="text-sm font-medium"> · ¥{vouchers.total.toLocaleString("zh-CN")}</span>}</dd></div>}
  </dl>;
}

type DetailProps = {
  customer: Customer;
  orders: Order[];
  amountDue: (order: Order) => number;
  renderStatus: (order: Order) => ReactNode;
  onOpenOrder: (order: Order) => void;
  onClose: () => void;
};

export function OrderCustomerDetail({ customer, orders, amountDue, renderStatus, onOpenOrder, onClose }: DetailProps) {
  const { state, activeSiteId } = useStore();
  const service = useOrderCustomerService(customer.id, activeSiteId, { include: "account" });
  const [page, setPage] = useState(1);
  // Use the current workspace's visible orders, independent of list search and pagination.
  const history = useMemo(() => orders.filter(order => order.customerId === customer.id)
    .sort((a, b) => b.date.localeCompare(a.date)), [orders, customer.id]);
  const completed = history.filter(order => order.status === "completed").length;
  const cancelled = history.filter(order => order.status === "cancelled").length;
  const total = history.reduce((sum, order) => sum + amountDue(order), 0);
  const pages = Math.max(1, Math.ceil(history.length / pageSize));
  const current = Math.min(page, pages);
  const visible = history.slice((current - 1) * pageSize, current * pageSize);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent aria-describedby={undefined} className="order-customer-detail flex max-h-[90dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:w-[calc(100%-2rem)] sm:max-w-[60rem] sm:p-0">
      <DialogHeader className="max-h-[40dvh] shrink-0 overflow-y-auto border-b py-4 pl-4 pr-14 sm:pl-6 sm:pr-16">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-5 gap-y-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="hidden size-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary sm:flex"><UserRound className="size-5" /></span>
            <div className="min-w-0">
              <DialogTitle className="text-lg leading-6">{customer.name || "客户详情"}</DialogTitle>
              <p className="mt-1 flex flex-wrap gap-x-3 text-xs leading-5 text-muted-foreground">
                <span>{customer.customerType === "B" ? "B 端（批发）" : customer.customerType === "C" ? "C 端（零售）" : "类型未设置"}</span>
                <span>来源 {customer.source || "未登记"}</span><span>{customer.addedDate ? customer.addedDate + " 添加" : "添加时间未登记"}</span>
              </p>
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <Headset className="size-4 shrink-0 text-primary" /><span className="shrink-0 text-muted-foreground">当前专属客服</span>
            <strong>{service.loading ? "查询中…" : service.error ? "暂无法获取" : service.owner?.ownerName || "未分配"}</strong>
          </div>
        </div>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
        <CustomerAccountStrip service={service} />
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3 py-5 sm:grid-cols-3">
          {field("手机号", customer.phone)}
          {field("微信号", customer.wechat)}
          {field("抖音号", customer.douyin)}
          {field("常用地址", customer.address, "col-span-full sm:col-span-2")}
          {field("客户备注", customer.notes, "col-span-full whitespace-pre-wrap sm:col-span-1")}
        </dl>

        <section aria-label="历史订单" className="border-t pt-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="text-base font-semibold">历史订单 <span className="text-sm font-medium text-muted-foreground">{history.length} 单</span></h3>
              <span className="text-xs text-muted-foreground">未完成 {history.length - completed - cancelled} · 已完成 {completed}{cancelled > 0 && " · 已取消 " + cancelled}</span>
            </div>
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
              累计订单应收 <strong className="text-lg tabular-nums text-foreground">{money(total)}</strong>
            </p>
          </div>
          {history.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">暂无订单</p> :
            <div className="overflow-hidden rounded-lg border">
              <div aria-hidden="true" className="order-customer-row hidden bg-muted/60 py-2.5 text-xs font-medium text-muted-foreground md:grid">
                <span>订单号 / 下单日期</span><span>订单负责人</span><span>状态</span><span className="text-right">订单应收</span>
              </div>
              <ul className="divide-y md:border-t">
                {visible.map(order => <li key={order.id} className="order-customer-row grid items-center gap-y-1.5 py-3 text-sm hover:bg-muted/25">
                  <div className="min-w-0">
                    <button type="button" onClick={() => onOpenOrder(order)} aria-label={`查看历史订单 ${order.orderNo}`}
                      className="text-left font-semibold tabular-nums text-primary underline-offset-4 hover:underline focus-visible:underline max-md:-m-2 max-md:p-2">{order.orderNo}</button>
                    <div className="mt-0.5 hidden flex-wrap gap-x-2 text-xs text-muted-foreground md:flex">
                      <span>{order.date}</span><span>{orderSourceLabel(order.source)}</span>
                    </div>
                  </div>
                  <div className="order-customer-byline flex flex-wrap gap-x-3 text-xs text-muted-foreground md:text-sm md:text-foreground">
                    <span className="md:hidden">{order.date} · {orderSourceLabel(order.source)}</span>
                    <span><span className="md:sr-only">订单负责人 </span>{orderOwnerName(order, state.personnel ?? [])}</span>
                  </div>
                  <div className="order-customer-status min-w-0">{renderStatus(order)}</div>
                  <div className="order-customer-amount text-right font-semibold tabular-nums">
                    <span className="sr-only">订单应收 </span>{money(amountDue(order))}
                  </div>
                </li>)}
              </ul>
            </div>}
          {pages > 1 && <nav aria-label="历史订单分页" className="mt-3 flex items-center justify-end gap-3">
            <Button variant="outline" size="sm" className="max-md:min-h-[44px]" disabled={current === 1} onClick={() => setPage(current - 1)}><ChevronLeft className="size-4" />上一页</Button>
            <span aria-live="polite" className="text-sm tabular-nums text-muted-foreground">{current} / {pages}</span>
            <Button variant="outline" size="sm" className="max-md:min-h-[44px]" disabled={current === pages} onClick={() => setPage(current + 1)}>下一页<ChevronRight className="size-4" /></Button>
          </nav>}
        </section>
      </div>
    </DialogContent>
  </Dialog>;
}
