import type { Order, OrderItemHistory, Product, Shipment, ShipmentDamageReplacement } from "../store";
import { getOrderReceivable } from "../utils/orderFees";
import { getRegisteredOrderCashSummary } from "../utils/shippingSettlement";
import { businessTime } from "../../../server/order-refund-rules.mjs";
import { isShippingRefund, registeredOrderCashEntries } from "../../../server/shipping-settlement.mjs";

type Props = { order: Order; shipments: Shipment[]; getProduct: (id: string) => Product | undefined };
type Original = OrderItemHistory["items"][number];
type Event = { key: string; time?: string; title: string; lines: string[]; note?: string };
const money = (n: number) => "¥" + n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const displayTime = (time?: string) => {
  const value = businessTime(time);
  if (!Number.isFinite(value)) return "时间未留存";
  if (time?.length === 10) return time;
  return new Date(value + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
};

// A cancellation of an outbound shipment does not by itself remove any goods.
export function orderHandlingLabels(order: Order, shipments: Shipment[]) {
  const history = order.orderItemHistory ?? [];
  const labels: string[] = [];
  const empty = order.items.length === 0;
  const returned = history.some(h => h.kind === "return");
  const removed = history.some(h => h.kind === "remove");
  const cancelled = history.some(h => h.kind === "cancel_outbound");
  const damage = shipments.filter(s => s.orderId === order.id && s.status === "damaged");
  const reship = damage.some(s => s.damageResolution === "reship" || s.damageEvents?.some(e => e.resolution === "reship"));
  if (reship) labels.push("报损补发");
  if (damage.some(s => s.damageResolution === "refund")) labels.push("发货后报损");
  if (!labels.length && (order.status === "damaged" || damage.length)) labels.push("已报损");
  if (cancelled && (empty || !shipments.some(s => s.orderId === order.id && s.status !== "preparing"))) labels.push("已取消出库");
  if (returned) labels.push(empty && !removed ? "商品已退完" : "已退商品");
  if (removed) labels.push(empty && !returned ? "商品已移除" : "曾移除商品");
  if (empty && !returned && !removed && order.status !== "cancelled") labels.push("商品去向待核对");
  const fees = getOrderReceivable(order, shipments);
  if (fees.afterSalesRefundAdjustment > 0) labels.push("售后退款");
  if (!empty && !fees.calculatedReceivable && fees.discount > 0 && !fees.damageRefundAdjustment && !fees.afterSalesRefundAdjustment) {
    labels.push("优惠全额抵扣");
  }
  if (!empty && !fees.calculatedReceivable && !labels.length && order.status !== "cancelled") labels.push("零应收待核对");
  return labels;
}

export function itemDamageLabel(itemId: string, shipments: Shipment[]) {
  if (shipments.some(s => s.status === "damaged" && s.damageResolution === "refund" && s.damageItemStockIds?.includes(itemId))) return "发货后报损";
  if (shipments.some(s => s.status === "damaged" && s.damageReplacements?.some(pair => pair.replacementStockItemId === itemId))) return "补发商品";
  return "";
}

function originalLine(item: Original) {
  return [item.name, item.size, item.fishCode && "编号 " + item.fishCode,
    typeof item.price === "number" && "原售价 " + money(item.price)].filter(Boolean).join(" · ");
}

export function processingEvents({ order, shipments, getProduct }: Props) {
  const events: Event[] = (order.orderItemHistory ?? []).map(entry => ({
    key: entry.id, time: entry.time,
    title: { return: "退商品", remove: "编辑移除商品", cancel_outbound: "取消出库" }[entry.kind],
    lines: entry.items.map(originalLine),
    note: entry.itemCount && entry.itemCount > entry.items.length
      ? "共 " + entry.itemCount + " 件，" + (entry.items.length ? "部分明细未留存" : "商品明细未留存")
      : (entry.source === "log" || entry.source === "archive") && entry.items.some(i => i.price == null)
        ? "历史记录未留存原售价" : undefined,
  }));
  const original = (id: string) => {
    const item = order.items.find(i => i.stockItemId === id);
    const snapshot = order.orderItemHistory?.flatMap(h => h.items).find(i => i.stockItemId === id);
    if (!item) return snapshot ? originalLine(snapshot) : "库存 ID " + id;
    const product = getProduct(item.productId);
    return originalLine({ ...item, name: product?.name ?? snapshot?.name ?? "商品名称未留存", size: product?.size });
  };
  const pairLine = (r: ShipmentDamageReplacement) => {
    const fish = (name?: string, code?: string, productId?: string, id?: string) =>
      [name || (productId && getProduct(productId)?.name) || (id ? "库存 ID " + id : "名称未留存"), code && "编号 " + code].filter(Boolean).join(" · ");
    return "原鱼 " + fish(r.originalProductName, r.originalFishCode, r.originalProductId, r.originalStockItemId)
      + " → 补发 " + fish(r.replacementProductName, r.replacementFishCode, r.replacementProductId, r.replacementStockItemId);
  };
  for (const s of shipments) {
    if (s.orderId !== order.id || s.status !== "damaged") continue;
    const records = s.damageEvents?.length ? s.damageEvents : [{
      id: s.id, time: s.damagedAt, resolution: s.damageResolution, replacements: s.damageReplacements ?? [],
    }];
    records.forEach((record, i) => {
      // Older events may not have identified damaged fish. Never infer them from the entire shipment.
      const latest = i === records.length - 1 && s.damageResolution === record.resolution;
      const reship = record.resolution === "reship";
      const lines = reship ? (record.replacements ?? []).map(pairLine) : latest ? (s.damageItemStockIds ?? []).map(original) : [];
      events.push({
        key: "damage-" + record.id, time: record.time,
        title: reship ? "报损补发" : "发货后报损", lines: lines.length ? lines : ["未留存具体报损商品"],
        note: latest && !reship && s.damageRefundAmount != null ? "登记调减 " + money(s.damageRefundAmount) : undefined,
      });
    });
  }
  for (const payment of registeredOrderCashEntries(order).payments) {
    if (payment.type !== "refund") continue;
    const title = isShippingRefund(payment) ? "退运费" : payment.refundStage === "after_shipment"
      ? "发货后退款" : payment.refundStage === "before_shipment" ? "发货前退款" : "登记退款";
    events.push({ key: "refund-" + (payment.id || events.length), time: payment.refundOccurredAt || payment.time,
      title, lines: [money(payment.amount) + (payment.verificationStatus === "pending" ? " · 待财务核验" : " · 已核验")] });
  }
  return events.sort((a, b) => (businessTime(b.time) || 0) - (businessTime(a.time) || 0));
}

export function OrderProcessingHistory(props: Props) {
  const { order, shipments } = props;
  const events = processingEvents(props);
  const fees = getOrderReceivable(order, shipments);
  const empty = !order.items.length;
  const zero = fees.calculatedReceivable === 0;
  if (!events.length && !zero && !empty) return null;

  const cash = getRegisteredOrderCashSummary(order);
  const missing = empty && !order.orderItemHistory?.some(e => e.kind === "return" || e.kind === "remove");
  const adjustments = [
    empty && (missing ? "当前没有商品，移除原因待核对" : "当前没有在单商品"),
    fees.discount > 0 && "优惠抵扣 " + money(fees.discount),
    fees.damageRefundAdjustment > 0 && "报损调减 " + money(fees.damageRefundAdjustment),
    fees.afterSalesRefundAdjustment > 0 && "售后调减 " + money(fees.afterSalesRefundAdjustment),
  ].filter(Boolean);
  const hasExcess = fees.recordedDiscount != null || fees.recordedDamageRefundAdjustment != null;
  return <section aria-label="原商品与处理记录" className="min-w-0 rounded-lg border text-sm [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
      <h3 className="font-semibold">原商品与处理记录</h3>
      <span className="text-muted-foreground">当前应收 <strong className="tabular-nums text-foreground">{money(fees.calculatedReceivable)}</strong></span>
    </header>
    {(adjustments.length > 0 || zero || hasExcess) && <div className="space-y-1 border-t bg-muted/40 px-4 py-2.5 text-xs leading-5">
      {adjustments.length > 0 && <p>{adjustments.join(" · ")}</p>}
      {hasExcess && <p>原{fees.recordedDiscount != null ? "优惠 " + money(fees.recordedDiscount) : ""}
        {fees.recordedDiscount != null && fees.recordedDamageRefundAdjustment != null && "、"}
        {fees.recordedDamageRefundAdjustment != null && "报损调减 " + money(fees.recordedDamageRefundAdjustment)}，超出应收的部分未抵扣。</p>}
      {zero && <p className="tabular-nums">登记收款 {money(cash.recordedReceived)} · 登记退款 {money(cash.recordedRefunded)}
        {cash.netRecorded !== 0 && <span className="block font-medium text-amber-800 sm:ml-2 sm:inline">登记净收 {money(cash.netRecorded)}，请核对收支</span>}</p>}
    </div>}
    {events.length > 0 && <ol className="divide-y border-t">
      {events.map(event => <li key={event.key} className="grid gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[9rem_8rem_1fr]">
        <span className="text-xs leading-5 tabular-nums text-muted-foreground">{displayTime(event.time)}</span>
        <span className="font-medium leading-5">{event.title}</span>
        <div className="min-w-0 space-y-1 leading-5">
          {event.lines.map((line, i) => <p key={i}>{line}</p>)}
          {event.note && <p className="text-muted-foreground">{event.note}</p>}
        </div>
      </li>)}
    </ol>}
  </section>;
}
