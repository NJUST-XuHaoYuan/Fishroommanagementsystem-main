import { useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleDollarSign, Plus, Search, SlidersHorizontal, UserRound, UsersRound, X } from "lucide-react";
import type { OrderWholesaleFilterValue } from "./OrderWholesaleTag";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "./ui/sheet";
import { Switch } from "./ui/switch";

export type OrdersToolbarProps = {
  mobile?: boolean;
  personalWorkspace?: boolean;
  scope: "mine" | "all";
  onScopeChange: (value: OrdersToolbarProps["scope"]) => void;
  status: "all" | "active" | "completed";
  onStatusChange: (value: OrdersToolbarProps["status"]) => void;
  search: string;
  onSearchChange: (value: string) => void;
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onClearOrderDates: () => void;
  today: string;
  quickShip: "" | "today" | "tomorrow";
  onQuickShipChange: (value: OrdersToolbarProps["quickShip"]) => void;
  plannedFrom: string;
  plannedTo: string;
  onPlannedFromChange: (value: string) => void;
  onPlannedToChange: (value: string) => void;
  onClearPlannedDates: () => void;
  wholesale: OrderWholesaleFilterValue;
  onWholesaleChange: (value: OrderWholesaleFilterValue) => void;
  shippingSettlement: string;
  onShippingSettlementChange: (value: string) => void;
  pendingTrackingOnly: boolean;
  onPendingTrackingChange: (value: boolean) => void;
  onClear: () => void;
  resultCount: number;
  todayCount: number;
  tomorrowCount: number;
  pendingCount: number;
  canCreate: boolean;
  onCreate: () => void;
  canClaim: boolean;
  pendingClaims: number;
  onClaim: () => void;
};

const SHIPPING_FILTERS = [
  ["all", "不限"], ["pending_fee", "运费待确定"], ["to_collect", "运费待收"],
  ["to_refund", "运费待退差额"], ["proof_pending", "运费凭证待核验"], ["settled", "运费已结清"],
] as const;

function dateRangeLabel(from: string, to: string) {
  if (from && from === to) return from;
  if (from && to) return `${from} 至 ${to}`;
  return from ? `${from} 起` : `${to} 及以前`;
}

function FilterChip({ children, onRemove }: { children: React.ReactNode; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-xs text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`移除筛选：${children}`}
      title="点击移除此条件"
    >
      <span className="min-w-0 truncate">{children}</span>
      <X className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

export function OrdersToolbar(props: OrdersToolbarProps) {
  const scopePanelId = useId();
  const scopeLabel = props.scope === "mine" ? "我的订单" : "全部订单";
  const statusLabel = props.status === "active" ? "未完成" : props.status === "completed" ? "已完成" : "全部状态";
  const [filterOpen, setFilterOpen] = useState(false);
  const [focusPlannedDate, setFocusPlannedDate] = useState(false);
  const plannedDateRef = useRef<HTMLInputElement>(null);
  const hasOrderDates = Boolean(props.dateFrom || props.dateTo);
  const hasPlannedDates = Boolean(props.quickShip || props.plannedFrom || props.plannedTo);
  const customPlannedDates = !props.quickShip && hasPlannedDates;
  const filterTitleRef = useRef<HTMLSpanElement>(null);
  const filterCount = [hasOrderDates, hasPlannedDates, props.wholesale !== "all", props.pendingTrackingOnly, props.shippingSettlement !== "all"].filter(Boolean).length;
  const hasFilters = filterCount > 0 || (!props.personalWorkspace && props.scope !== "all") || props.status !== "all" || Boolean(props.search.trim());
  const dateFromMax = props.dateTo && props.dateTo < props.today ? props.dateTo : props.today;

  const openFilters = (focusDates = false) => {
    setFocusPlannedDate(focusDates);
    setFilterOpen(true);
  };

  const planChoices = (
    <div className="fr-segments inline-flex items-center rounded-lg bg-muted p-1" role="group" aria-label="发货计划快捷筛选">
      <Button type="button" size="sm" className="h-9 px-3" variant={!hasPlannedDates ? "default" : "ghost"} aria-pressed={!hasPlannedDates} onClick={props.onClearPlannedDates}>不限</Button>
      <Button type="button" size="sm" className="h-9 px-3" variant={props.quickShip === "today" ? "default" : "ghost"} aria-pressed={props.quickShip === "today"} onClick={() => props.onQuickShipChange(props.quickShip === "today" ? "" : "today")} title={`当前场地预计今天发货 ${props.todayCount} 单，包含已发货订单`}>
        今天
      </Button>
      <Button type="button" size="sm" className="h-9 px-3" variant={props.quickShip === "tomorrow" ? "default" : "ghost"} aria-pressed={props.quickShip === "tomorrow"} onClick={() => props.onQuickShipChange(props.quickShip === "tomorrow" ? "" : "tomorrow")} title={`当前场地预计明天发货 ${props.tomorrowCount} 单，包含已发货订单`}>
        明天
      </Button>
      <Button type="button" size="sm" className="h-9 px-3" variant={customPlannedDates ? "default" : "ghost"} aria-pressed={customPlannedDates} onClick={() => openFilters(true)}>
        自定义 <ChevronDown className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );

  return (
    <section className="fr-order-tools flex min-w-0 flex-col gap-3" aria-label="订单查找与筛选">
      <h1 className="sr-only">订单管理</h1>
      {props.mobile ? <>
        <div className="mo-toolbar-top">
          <nav aria-label="订单范围">
            {([["all", "全部"], ["mine", "我的"]] as const).map(([scope, text]) =>
              <button key={scope} type="button" aria-pressed={scope === props.scope} aria-label={text + "订单"}
                onClick={() => props.onScopeChange(scope)}>{text}</button>)}
          </nav>
          {props.canClaim && <Button type="button" variant="ghost" onClick={props.onClaim}
            aria-label={"待认领收款 " + props.pendingClaims + " 笔"}>
            认领收款{props.pendingClaims > 0 && <strong>{props.pendingClaims}</strong>}
          </Button>}
          {props.canCreate && <Button type="button" onClick={props.onCreate}><Plus className="size-4" aria-hidden="true" />新建订单</Button>}
        </div>
        <div className="mo-tools">
          <div className="mo-search">
            <div>
              <Search aria-hidden="true" />
              <Input aria-label="搜索订单" placeholder="单号、客户、鱼号、商品" enterKeyHint="search"
                value={props.search} onChange={e => props.onSearchChange(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
              {props.search && <button type="button" aria-label="清除搜索关键词" onClick={() => props.onSearchChange("")}><X aria-hidden="true" /></button>}
            </div>
            <Button type="button" variant="outline" onClick={() => openFilters()} aria-expanded={filterOpen}
              aria-label={filterCount ? "更多筛选，已选 " + filterCount + " 个条件" : "更多筛选"}>
              <SlidersHorizontal aria-hidden="true" />筛选{filterCount > 0 && <span>{filterCount}</span>}
            </Button>
          </div>
          <div role="group" className="mo-states" aria-label="订单状态">
            {([["all", "全部状态"], ["active", "未完成"], ["completed", "已完成"]] as const).map(([status, text]) =>
              <button key={status} type="button" aria-pressed={props.status === status} onClick={() => props.onStatusChange(status)}>{text}</button>)}
            <button type="button" aria-pressed={props.quickShip === "today"}
              onClick={() => props.onQuickShipChange(props.quickShip === "today" ? "" : "today")}>今天发货</button>
          </div>
        </div>
      </> : <div className="fr-order-panel fishroom-card min-w-0">
        <div className="fr-order-head flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b">
          <nav className="-mb-px flex gap-5 sm:gap-7" aria-label="订单范围">
            {([["mine", "我的订单", UserRound], ["all", "全部订单", UsersRound]] as const).filter(([value]) => !props.personalWorkspace || value === "mine").map(([value, label, Icon]) => (
              <button
                key={value}
                id={`${scopePanelId}-${value}`}
                type="button"
                aria-pressed={props.scope === value}
                aria-controls={scopePanelId}
                title={value === "mine" ? "由我负责的订单" : "当前场地内有权限查看的全部订单"}
                onClick={() => props.onScopeChange(value)}
                className={`flex min-h-14 items-center justify-center gap-2 border-b-2 px-1 text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${props.scope === value ? "border-primary font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              >
                <Icon className="size-4" aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>
          {(props.canClaim || props.canCreate) && (
            <div className="flex flex-wrap items-center justify-end gap-2 py-2.5" role="group" aria-label="订单操作">
              {props.canClaim && (
                <Button type="button" variant="outline" onClick={props.onClaim} className="gap-2 px-3" title="查看并处理待认领收款，不改变订单筛选">
                  <CircleDollarSign className={`size-4 ${props.pendingClaims > 0 ? "text-amber-600" : "text-muted-foreground"}`} aria-hidden="true" />
                  待认领收款
                  {props.pendingClaims > 0 && <span className="rounded bg-amber-100 px-1.5 font-semibold tabular-nums text-amber-900">{props.pendingClaims}</span>}
                </Button>
              )}
              {props.canCreate && <Button type="button" onClick={props.onCreate} className="px-4"><Plus className="size-4" aria-hidden="true" />新建订单</Button>}
            </div>
          )}
        </div>
        <div id={scopePanelId} role="region" aria-labelledby={`${scopePanelId}-${props.scope}`} className="fr-order-filters fr-grid">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="订单状态">
            <span className="text-sm text-muted-foreground">完成状态</span>
            <div className="fr-segments flex min-w-0 items-center rounded-lg bg-muted p-1">
              {([["all", "全部状态"], ["active", "未完成"], ["completed", "已完成"]] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`min-h-9 flex-1 whitespace-nowrap rounded-md px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none ${props.status === value ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:bg-card hover:text-foreground"}`}
                  aria-pressed={props.status === value}
                  title={value === "all" ? "包含已取消订单" : undefined}
                  onClick={() => props.onStatusChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 text-sm text-muted-foreground">预计发货</span>
            {planChoices}
          </div>
          <div className="fr-order-search flex min-w-0 items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={props.search} onChange={event => props.onSearchChange(event.target.value)} placeholder="订单号、鱼号、库存 ID、客户或商品" aria-label="搜索订单" className="fishroom-control h-10 pl-9 pr-9" />
              {props.search && <button type="button" aria-label="清除搜索关键词" onClick={() => props.onSearchChange("")} className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" aria-hidden="true" /></button>}
            </div>
            <Button type="button" variant="outline" className="h-10 gap-2 px-3" onClick={() => openFilters()} aria-expanded={filterOpen} aria-label={filterCount ? `更多筛选，已选 ${filterCount} 个条件` : "更多筛选"}>
              <SlidersHorizontal className="size-4" aria-hidden="true" />
              更多筛选 {filterCount > 0 && <span className="flex size-5 items-center justify-center rounded bg-primary text-xs text-primary-foreground">{filterCount}</span>}
            </Button>
          </div>
        </div>
      </div>}

      {(!props.mobile || filterCount > 0) && <div className="mo-filter-chips flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!props.mobile && <span className="mr-1 inline-flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground" aria-live="polite">
            <span>{scopeLabel}</span><ChevronRight className="size-3.5" aria-hidden="true" /><span>{statusLabel}</span>
            <span className="mx-0.5" aria-hidden="true">·</span><span>共 <strong className="font-semibold tabular-nums text-foreground">{props.resultCount.toLocaleString("zh-CN")}</strong> 单</span>
          </span>}
          {hasOrderDates && <FilterChip onRemove={props.onClearOrderDates}>{`下单：${dateRangeLabel(props.dateFrom, props.dateTo)}`}</FilterChip>}
          {hasPlannedDates && <FilterChip onRemove={props.onClearPlannedDates}>{`预计发货：${props.quickShip === "today" ? "今天" : props.quickShip === "tomorrow" ? "明天" : dateRangeLabel(props.plannedFrom, props.plannedTo)}`}</FilterChip>}
          {props.wholesale !== "all" && <FilterChip onRemove={() => props.onWholesaleChange("all")}>{props.wholesale === "wholesale" ? "批发订单" : "未标记批发"}</FilterChip>}
          {props.pendingTrackingOnly && <FilterChip onRemove={() => props.onPendingTrackingChange(false)}>已出库待发货</FilterChip>}
          {props.shippingSettlement !== "all" && <FilterChip onRemove={() => props.onShippingSettlementChange("all")}>{SHIPPING_FILTERS.find(([value]) => value === props.shippingSettlement)?.[1] || "运费待办"}</FilterChip>}
        </div>
        {hasFilters && <Button type="button" variant="ghost" size="sm" className="h-8 text-muted-foreground" onClick={props.onClear}>清除全部筛选</Button>}
      </div>}

      <Sheet open={filterOpen} onOpenChange={setFilterOpen}>
        <SheetContent className="mo-filter-sheet w-full gap-0 sm:max-w-md" onOpenAutoFocus={event => {
          if (props.mobile) {
            event.preventDefault();
            // Focus the sheet title instead of opening the phone's date picker on entry.
            filterTitleRef.current?.focus();
          } else if (focusPlannedDate && plannedDateRef.current) {
            event.preventDefault();
            plannedDateRef.current.focus();
          }
        }}>
          <SheetHeader className="border-b px-6 py-5">
            <SheetTitle><span ref={filterTitleRef} tabIndex={-1} className="outline-none">筛选订单</span></SheetTitle>
            <SheetDescription>{props.mobile ? scopeLabel + " · " + statusLabel + "，修改后立即生效。" : "条件可组合，修改后立即生效。"}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold">下单日期筛选</legend>
              <div className="grid grid-cols-2 gap-3">
                <label className="min-w-0 space-y-1.5 text-xs text-muted-foreground">开始日期<Input type="date" value={props.dateFrom} max={dateFromMax} onChange={event => props.onDateFromChange(event.target.value)} aria-label="下单开始日期" className="mt-1.5 h-10 min-w-0 w-full text-sm" /></label>
                <label className="min-w-0 space-y-1.5 text-xs text-muted-foreground">结束日期<Input type="date" value={props.dateTo} min={props.dateFrom || undefined} max={props.today} onChange={event => props.onDateToChange(event.target.value)} aria-label="下单结束日期" className="mt-1.5 h-10 min-w-0 w-full text-sm" /></label>
              </div>
              {hasOrderDates && <button type="button" className="text-xs text-muted-foreground underline underline-offset-4" onClick={props.onClearOrderDates}>清除下单日期</button>}
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="w-full border-t pt-5 text-sm font-semibold">预计发货日期筛选</legend>
              <div className="flex flex-wrap gap-2" role="group" aria-label="抽屉内发货日期快捷筛选">
                <Button type="button" size="sm" variant={!hasPlannedDates ? "default" : "outline"} onClick={props.onClearPlannedDates} aria-pressed={!hasPlannedDates}>不限</Button>
                <Button type="button" size="sm" variant={props.quickShip === "today" ? "default" : "outline"} onClick={() => props.onQuickShipChange(props.quickShip === "today" ? "" : "today")} aria-pressed={props.quickShip === "today"}>今天</Button>
                <Button type="button" size="sm" variant={props.quickShip === "tomorrow" ? "default" : "outline"} onClick={() => props.onQuickShipChange(props.quickShip === "tomorrow" ? "" : "tomorrow")} aria-pressed={props.quickShip === "tomorrow"}>明天</Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="min-w-0 text-xs text-muted-foreground">开始日期<Input ref={plannedDateRef} type="date" value={props.plannedFrom} max={props.plannedTo || undefined} onChange={event => props.onPlannedFromChange(event.target.value)} aria-label="预计发货开始日期" className="mt-1.5 h-10 min-w-0 w-full text-sm" /></label>
                <label className="min-w-0 text-xs text-muted-foreground">结束日期<Input type="date" value={props.plannedTo} min={props.plannedFrom || undefined} onChange={event => props.onPlannedToChange(event.target.value)} aria-label="预计发货结束日期" className="mt-1.5 h-10 min-w-0 w-full text-sm" /></label>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">包含已发货订单。仅看已出库待发货订单，请在下方开启对应筛选。</p>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="w-full border-t pt-5 text-sm font-semibold">批发标记</legend>
              <div className="flex flex-wrap gap-2" role="group" aria-label="筛选订单批发标记">
                {([["all", "全部"], ["wholesale", "批发订单"], ["unmarked", "未标记批发"]] as const).map(([value, label]) => <Button key={value} type="button" size="sm" variant={props.wholesale === value ? "default" : "outline"} aria-pressed={props.wholesale === value} onClick={() => props.onWholesaleChange(value)}>{label}</Button>)}
              </div>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="w-full border-t pt-5 text-sm font-semibold">运费结算</legend>
              <div className="flex flex-wrap gap-2" role="group" aria-label="运费结算筛选">
                {SHIPPING_FILTERS.map(([value, label]) => <Button key={value} type="button" size="sm" variant={props.shippingSettlement === value ? "default" : "outline"} aria-pressed={props.shippingSettlement === value} onClick={() => props.onShippingSettlementChange(value)}>{label}</Button>)}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">仅筛选使用新运费结算方式的订单。历史订单保留原计费规则。</p>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="w-full border-t pt-5 text-sm font-semibold">发货进度</legend>
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border p-3">
                <span className="text-sm">已出库待发货<span className="mt-1 block text-xs text-muted-foreground">当前场地 {props.pendingCount} 单，不含自提</span></span>
                <Switch checked={props.pendingTrackingOnly} onCheckedChange={props.onPendingTrackingChange} aria-label="只看已出库待发货订单" />
              </label>
            </fieldset>
          </div>
          <SheetFooter className="flex-row items-center justify-between border-t px-6 py-4">
            <Button type="button" variant="outline" disabled={!hasFilters} onClick={props.onClear}>清除全部</Button>
            <Button type="button" onClick={() => setFilterOpen(false)}>查看 {props.resultCount.toLocaleString("zh-CN")} 个订单</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </section>
  );
}
