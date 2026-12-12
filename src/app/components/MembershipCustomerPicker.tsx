import { useId, useMemo, useRef } from "react";
import { Check, ChevronRight, Search, X } from "lucide-react";
import type { Customer } from "../store";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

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
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null),
    first = useRef<HTMLButtonElement>(null);
  const selected = customers.find((customer) => customer.id === selectedId);
  const term = searchValue(query),
    name = searchValue(nickname);
  const matches = useMemo(
    () =>
      customers
        .flatMap((customer) => {
          if (customer.id === excludedId) return [];
          const fields = [
              customer.name,
              customer.phone,
              customer.wechat,
              customer.douyin,
            ].map(searchValue),
            value = term || name;
          if (!value) return [];
          if (fields.includes(value)) return [{ customer, rank: 0 }];
          if (term && fields.some((field) => field.startsWith(term)))
            return [{ customer, rank: 1 }];
          return term && fields.some((field) => field.includes(term))
            ? [{ customer, rank: 2 }]
            : [];
        })
        .sort((a, b) => a.rank - b.rank),
    [customers, excludedId, term, name],
  );
  if (selected)
    return (
      <section className="min-w-0 space-y-2" aria-label="已选客户档案">
        <h3 className="text-sm font-medium">已选客户档案</h3>
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary/5 p-3">
          <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1 basis-20">
            <div className="text-sm font-semibold [overflow-wrap:anywhere]">
              {selected.name}
            </div>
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
              requestAnimationFrame(() => input.current?.focus());
            }}
          >
            更换客户
          </Button>
        </div>
      </section>
    );
  return (
    <section className="min-w-0 space-y-2" aria-label="查找客户档案">
      <label htmlFor={id} className="block text-sm font-medium">
        查找客户档案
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
      {matches.length ? (
        <>
          <p role="status" className="text-xs text-muted-foreground">
            {term
              ? `找到 ${matches.length} 个档案`
              : `昵称匹配到 ${matches.length} 个档案`}
            {matches.length > 20 && "，显示前 20 个"}
          </p>
          <ul
            aria-label="匹配的客户档案"
            className="max-h-[min(13rem,27dvh)] divide-y overflow-y-auto overscroll-contain rounded-md border"
          >
            {matches.slice(0, 20).map(({ customer }, index) => (
              <li key={customer.id} className="flex items-center">
                <button
                  ref={index === 0 ? first : undefined}
                  type="button"
                  className="flex min-h-12 min-w-0 flex-1 items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => onSelect(customer.id)}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                      {customer.name}
                    </span>
                    <span className="block text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
                      {membershipContactDetails(customer) ||
                        `档案 ${customer.id.slice(-8)}`}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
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
            ))}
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
    </section>
  );
}
