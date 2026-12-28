import { RefreshCw, Ticket } from "lucide-react";
import type { OrderVoucher } from "./OrderCustomerService";

export function voucherBlock(amount: number, subtotal: number, discount: number, floor: number) {
  if (!subtotal) return "请先选择商品";
  const net = Math.round(subtotal * 100) - Math.round(discount * 100) - amount * 100;
  if (net < 0) return "超过可抵商品金额";
  if (net <= Math.round(floor * 100)) return "抵扣后须高于最低回厂价";
  return "";
}

// Only one voucher is consumed. Equivalent denominations use the oldest
// available issuance first, and the selected ID never changes during refresh.
export function OrderVoucherPicker({ vouchers, selected, subtotal, discount, floor, loading, retry, onChange }: {
  vouchers?: OrderVoucher[]; selected: OrderVoucher | null; subtotal: number; discount: number; floor: number;
  loading: boolean; retry: () => void; onChange: (voucher: OrderVoucher | null) => void;
}) {
  const groups = new Map<number, OrderVoucher[]>();
  for (const voucher of vouchers ?? []) {
    const list = groups.get(voucher.amount) ?? [];
    list.push(voucher);
    groups.set(voucher.amount, list);
  }
  const expired = selected && !vouchers?.some(row => row.id === selected.id && row.amount === selected.amount);
  const error = selected && !loading && (expired ? "原选抵扣券已不可用，请重新选择" : voucherBlock(selected.amount, subtotal, discount, floor));
  const count = vouchers?.length ?? 0;
  return <div className="grid min-w-0 gap-1.5 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor="order-voucher" className="flex items-center gap-1.5 font-medium"><Ticket className="size-4" aria-hidden />
        抵扣券{vouchers && <span className="font-normal text-muted-foreground">（{count} 张）</span>}
      </label>
      <button type="button" onClick={retry} disabled={loading}
        className="inline-flex min-h-9 items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50" aria-label="刷新抵扣券">
        <RefreshCw aria-hidden className="size-3.5" />刷新
      </button>
    </div>
    <select id="order-voucher" aria-label="选择抵扣券" disabled={loading || (!count && !selected)}
      value={selected?.id || ""} aria-invalid={!!error}
      className="h-10 w-full min-w-0 max-w-full truncate rounded-md border border-input bg-background px-2 text-sm disabled:text-muted-foreground"
      onChange={event => onChange(vouchers?.find(row => row.id === event.target.value) ?? null)}>
      <option value="">{loading ? "正在核对…" : count || selected ? "不使用抵扣券" : vouchers ? "暂无可用抵扣券" : "未获取到券包"}</option>
      {expired && <option value={selected.id} disabled>¥{selected.amount} · 请重新选择</option>}
      {Array.from(groups, ([amount, rows]) => {
        const reason = voucherBlock(amount, subtotal, discount, floor);
        const first = rows.find(row => row.id === selected?.id) ?? rows[0];
        return <option key={amount} value={first.id} disabled={!!reason}>
          {["¥" + amount, rows.length > 1 && rows.length + " 张", reason].filter(Boolean).join(" · ")}
        </option>;
      })}
    </select>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p>
      : count > 0 && <p className="text-xs text-muted-foreground">每单限一张，仅抵商品金额。建单成功后扣券。</p>}
  </div>;
}
