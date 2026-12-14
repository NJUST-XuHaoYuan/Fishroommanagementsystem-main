import { useId, useMemo, useRef } from "react";
import { Check, ChevronRight, Search, X } from "lucide-react";
import type { Customer } from "../store";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { cn } from "./ui/utils";
import { matchReason, type MembershipRecommendation } from "./MembershipApplicationDetail";

export function membershipContactDetails(customer: Customer) {
  return [
    customer.phone && `手机 ${customer.phone}`,
    customer.wechat && `微信 ${customer.wechat}`,
    customer.douyin && `抖音 ${customer.douyin}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
function searchValue(value?: string | null) {
  const text = String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
  return /^[+\d() .-]+$/.test(text) ? text.replace(/[() .-]/g, "") : text;
}

export function MembershipCustomerPicker({
  customers,
  selectedId,
  query,
  onQuery,
  onSelect,
  onDetail,
  disabled,
  nickname = "",
  excludedId = "",
  recommendations,
}: {
  customers: Customer[];
  selectedId: string;
  query: string;
  onQuery: (value: string) => void;
  onSelect: (id: string) => void;
  onDetail: (id: string, button: HTMLButtonElement) => void;
  disabled?: boolean;
  nickname?: string;
  excludedId?: string;
  recommendations?: MembershipRecommendation[];
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null),
    first = useRef<HTMLButtonElement>(null);
  const selected = customers.find((customer) => customer.id === selectedId);
  const term = searchValue(query),
    name = searchValue(nickname);
  const recommended = useMemo(() => new Map(recommendations?.map((match, index) =>
    [match.customerId, { ...match, rank: index }] as const)), [recommendations]);
  const showRecommendations = !term && recommended.size > 0;
  const matches = useMemo(
    () =>
      customers
        .flatMap((customer) => {
          if (customer.id === excludedId) return [];
          if (!term) {
            const rank = recommended.get(customer.id)?.rank;
            if (recommended.size) return rank === undefined ? [] : [{ customer, rank }];
            return name && searchValue(customer.name) === name ? [{ customer, rank: 0 }] : [];
          }
          const fields = [
            customer.name,
            customer.phone,
            customer.wechat,
            customer.douyin,
          ].map(searchValue);
          if (fields.includes(term)) return [{ customer, rank: 0 }];
          if (fields.some((field) => field.startsWith(term)))
            return [{ customer, rank: 1 }];
          return fields.some((field) => field.includes(term))
            ? [{ customer, rank: 2 }]
            : [];
        })
        .sort((a, b) => a.rank - b.rank),
    [customers, excludedId, term, name, recommended],
  );
  const selectedMatch = recommended.get(selectedId);
  const firstSelectable = matches.slice(0, 20).findIndex(({ customer }) => !recommended.get(customer.id)?.bound);
  if (selected)
    return (
      <section className="min-w-0 space-y-2" aria-label="已选客户档案">
        <h3 className="text-sm font-medium">已选客户档案</h3>
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-ring/40 bg-accent p-3">
          <div className="min-w-0 flex-1 basis-full sm:basis-20">
            <div className="flex items-center gap-1.5 text-sm font-semibold [overflow-wrap:anywhere]">
              <Check aria-hidden="true" className="size-4 shrink-0 text-ring" />
              {selected.name}
            </div>
            {selectedMatch && <div className="text-xs font-medium text-[var(--fishroom-reef)] dark:text-teal-300">{matchReason(selectedMatch)}</div>}
            <div className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
              {membershipContactDetails(selected) ||
                `档案 ${selected.id.slice(-8)}`}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 shrink-0"
            disabled={disabled}
            onClick={(event) => onDetail(selected.id, event.currentTarget)}
          >
            详情
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 shrink-0 px-2"
            disabled={disabled}
            onClick={() => {
              onSelect("");
              requestAnimationFrame(() => (showRecommendations && first.current ? first.current : input.current)?.focus());
            }}
          >
            更换客户
          </Button>
        </div>
      </section>
    );
  const results = (
    <>
      {showRecommendations && matches.length < recommended.size && (
        <p role="status" className="text-xs text-muted-foreground">部分匹配档案不在当前客户列表中，请刷新核对。</p>
      )}
      {matches.length ? (
        <>
          <p role="status" className="text-xs text-muted-foreground">
            {showRecommendations
              ? <span className="text-sm font-semibold text-[var(--fishroom-reef)] dark:text-teal-300">推荐匹配 · {matches.length} 份档案</span>
              : term ? `找到 ${matches.length} 个档案` : `仅昵称相同的档案有 ${matches.length} 份，请核对联系方式`}
            {matches.length > 20 && "，显示前 20 个"}
          </p>
          <ul
            aria-label="匹配的客户档案"
            className={cn("max-h-[min(15rem,31dvh)] divide-y overflow-y-auto overscroll-contain rounded-md border",
              showRecommendations && "divide-ring/20 border-ring/40 bg-accent")}
          >
            {matches.slice(0, 20).map(({ customer }, index) => {
              const recommendation = recommended.get(customer.id);
              return (
                <li key={customer.id} className="flex items-center">
                  <button
                    ref={index === firstSelectable ? first : undefined}
                    type="button"
                    className="flex min-h-12 min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left hover:bg-primary/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-65"
                    disabled={disabled || recommendation?.bound}
                    onClick={() => onSelect(customer.id)}
                  >
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium [overflow-wrap:anywhere]">
                        {customer.name}
                        {recommendation && <span className="text-xs font-medium text-[var(--fishroom-reef)] dark:text-teal-300">{matchReason(recommendation)}</span>}
                      </span>
                      <span className="block text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
                        {membershipContactDetails(customer) ||
                          `档案 ${customer.id.slice(-8)}`}
                      </span>
                    </span>
                    {recommendation?.bound ? <span className="shrink-0 text-xs">已关联</span> : recommendation ? (
                      <span className="inline-flex min-h-10 shrink-0 items-center rounded-md bg-[var(--fishroom-reef)] px-3 text-sm font-medium text-white">选择</span>
                    ) : <ChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />}
                  </button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mr-2 min-h-11 shrink-0"
                    aria-label={`档案 ${customer.id.slice(-8)} 详情`}
                    disabled={disabled}
                    onClick={(event) =>
                      onDetail(customer.id, event.currentTarget)
                    }
                  >
                    详情
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        term && (
          <p
            role="status"
            className="rounded-md border bg-muted/40 px-3 py-3 text-sm text-muted-foreground"
          >
            没有找到匹配的档案，试试手机号或微信号。
          </p>
        )
      )}
    </>
  );
  return (
    <section className="min-w-0 space-y-2" aria-label="查找客户档案">
      {showRecommendations && results}
      <label htmlFor={id} className="block text-sm font-medium">
        {recommended.size ? "手动查找其他档案" : "查找客户档案"}
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={id}
          ref={input}
          className="min-h-11 pl-9 pr-11"
          value={query}
          disabled={disabled}
          placeholder="姓名、手机号、微信号或抖音号"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "ArrowDown" &&
              !event.nativeEvent.isComposing &&
              first.current
            ) {
              event.preventDefault();
              first.current.focus();
            }
          }}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="清空客户搜索"
            className="absolute inset-y-0 right-0 h-full w-11"
            disabled={disabled}
            onClick={() => {
              onQuery("");
              input.current?.focus();
            }}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        )}
      </div>
      {!showRecommendations && results}
    </section>
  );
}
