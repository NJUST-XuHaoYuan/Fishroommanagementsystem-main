import { useEffect, useMemo, useRef, useState, ReactNode } from "react";
import { Input } from "../../app/components/ui/input";
import { Button } from "../../app/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationEllipsis,
} from "../../app/components/ui/pagination";
import { ChevronLeft, ChevronRight, Search, Plus } from "lucide-react";

type Column<T> = {
  key: string;
  title: ReactNode | ((visibleRows: T[]) => ReactNode);
  render?: (row: T) => ReactNode;
  width?: string;
  align?: "left" | "right";
};

type Props<T> = {
  data: T[];
  columns: Column<T>[];
  searchKeys: (keyof T)[];
  pageSize?: number;
  onAdd?: () => void;
  addLabel?: string;
  actions?: (row: T) => ReactNode;
  actionWidth?: string;
  searchPlaceholder?: string;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchRank?: (row: T, query: string) => number;
  onRowDoubleClick?: (row: T) => void;
  mobileRender?: (row: T) => ReactNode;
  tableMinWidth?: string;
  hideToolbar?: boolean;
  emptyMessage?: string;
};

export function DataTable<T extends { id: string }>({
  data,
  columns,
  searchKeys,
  pageSize = 8,
  onAdd,
  addLabel = "新增",
  actions,
  actionWidth,
  searchPlaceholder = "搜索记录",
  searchValue,
  onSearchChange,
  searchRank,
  onRowDoubleClick,
  mobileRender,
  tableMinWidth,
  hideToolbar = false,
  emptyMessage,
}: Props<T>) {
  const [internalSearch, setInternalSearch] = useState("");
  const q = searchValue ?? internalSearch;
  const [page, setPage] = useState(1);
  const tableRootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPage(1);
  }, [q]);

  const filtered = useMemo(() => {
    if (!q.trim()) return data;
    if (searchRank) {
      return data
        .map((row, index) => ({ row, index, rank: searchRank(row, q) }))
        .filter(({ rank }) => Number.isFinite(rank))
        .sort((left, right) => left.rank - right.rank || left.index - right.index)
        .map(({ row }) => row);
    }
    const term = q.toLowerCase();
    return data.filter((row) =>
      searchKeys.some((k) => String(row[k] ?? "").toLowerCase().includes(term))
    );
  }, [data, q, searchKeys, searchRank]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages);
  const slice = filtered.slice((current - 1) * pageSize, current * pageSize);
  const visiblePageTokens = useMemo<(number | "start-ellipsis" | "end-ellipsis")[]>(() => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);

    let start = Math.max(2, current - 2);
    let end = Math.min(totalPages - 1, current + 2);

    if (current <= 4) {
      start = 2;
      end = 5;
    } else if (current >= totalPages - 3) {
      start = totalPages - 4;
      end = totalPages - 1;
    }

    const tokens: (number | "start-ellipsis" | "end-ellipsis")[] = [1];
    if (start > 2) tokens.push("start-ellipsis");
    for (let pageNumber = start; pageNumber <= end; pageNumber += 1) {
      tokens.push(pageNumber);
    }
    if (end < totalPages - 1) tokens.push("end-ellipsis");
    tokens.push(totalPages);
    return tokens;
  }, [current, totalPages]);

  const emptyText = emptyMessage ?? (q.trim()
    ? "没有匹配的记录，请尝试其他关键词"
    : !hideToolbar && onAdd ? `暂无记录，点击“${addLabel}”添加` : "暂无记录");

  const scrollTableToTop = () => {
    window.requestAnimationFrame(() => {
      const root = tableRootRef.current;
      if (!root) return;
      const scrollContainer = root.closest(".fishroom-content") as HTMLElement | null;
      if (scrollContainer) {
        const rootRect = root.getBoundingClientRect();
        const containerRect = scrollContainer.getBoundingClientRect();
        const rootTop = scrollContainer.scrollTop + rootRect.top - containerRect.top - 16;
        scrollContainer.scrollTo({ top: Math.max(0, rootTop), left: 0, behavior: "auto" });
        return;
      }
      root.scrollIntoView({ block: "start", behavior: "auto" });
    });
  };

  const changePage = (nextPage: number) => {
    const normalized = Math.max(1, Math.min(totalPages, nextPage));
    setPage(normalized);
    scrollTableToTop();
  };

  return (
    <div ref={tableRootRef} className="fr-data-table fr-stack">
      {!hideToolbar && <div className="fr-table-tools fr-grid">
        <div className="relative min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => {
              if (searchValue === undefined) setInternalSearch(e.target.value);
              onSearchChange?.(e.target.value);
              changePage(1);
            }}
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            className="fishroom-control pl-9"
          />
        </div>
        {onAdd && (
          <Button onClick={onAdd} className="w-full sm:w-auto">
            <Plus className="size-4" /> {addLabel}
          </Button>
        )}
      </div>}
      <div className="fishroom-table-shell hidden overflow-x-auto rounded-xl md:block">
        <table className="w-full" style={tableMinWidth ? { minWidth: tableMinWidth } : undefined}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={`px-3 py-3 text-xs font-semibold whitespace-nowrap first:pl-4 ${c.align === "right" ? "text-right" : "text-left"}`}
                  style={c.width ? { width: c.width } : undefined}
                >
                  {typeof c.title === "function" ? c.title(slice) : c.title}
                </th>
              ))}
              {actions && <th scope="col" style={{ width: actionWidth }} className="fr-actions-cell w-40 px-4 py-3 text-right text-xs font-semibold">操作</th>}
            </tr>
          </thead>
          <tbody>
            {slice.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (actions ? 1 : 0)}
                  className="px-4 py-14 text-center text-sm text-muted-foreground"
                >
                  {emptyText}
                </td>
              </tr>
            ) : (
              slice.map((row) => (
                <tr
                  key={row.id}
                  className={`border-t transition-colors ${onRowDoubleClick ? "cursor-pointer" : ""}`}
                  onDoubleClick={() => onRowDoubleClick?.(row)}
                >
                  {columns.map((c, index) => (
                    <td key={c.key} className={`px-3 py-2.5 text-sm first:pl-4 ${c.align === "right" ? "text-right tabular-nums" : ""} ${index === 0 ? "font-medium text-foreground" : ""}`}>
                      {c.render ? c.render(row) : String((row as any)[c.key] ?? "")}
                    </td>
                  ))}
                  {actions && <td className="fr-actions-cell px-4 py-2.5 text-right">{actions(row)}</td>}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-3 md:hidden">
        {slice.length === 0 ? (
          <div className="fishroom-card rounded-xl px-4 py-10 text-center text-sm text-muted-foreground">
            {emptyText}
          </div>
        ) : (
          slice.map((row) => (
            <div
              key={row.id}
              className={`fishroom-card rounded-xl p-4 ${onRowDoubleClick ? "cursor-pointer" : ""}`}
              onDoubleClick={() => onRowDoubleClick?.(row)}
            >
              <div className="flex flex-col gap-3">
                {mobileRender ? mobileRender(row) : columns.map((c, index) => (
                    <div
                      key={c.key}
                      className={
                        index === 0
                          ? "break-words text-base font-semibold text-foreground"
                          : "grid grid-cols-[6.25rem_minmax(0,1fr)] gap-2 text-sm"
                      }
                    >
                      {index === 0 ? (
                        c.render ? c.render(row) : String((row as any)[c.key] ?? "")
                      ) : (
                        <>
                          <span className="text-muted-foreground">{typeof c.title === "function" ? c.title(slice) : c.title}</span>
                          <div className="min-w-0 break-words text-foreground">
                            {c.render ? c.render(row) : String((row as any)[c.key] ?? "")}
                          </div>
                        </>
                      )}
                    </div>
                ))}
                {actions && (
                  <div className="border-t pt-3">
                    <div className="flex flex-wrap justify-end gap-2">{actions(row)}</div>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col gap-3 text-sm text-muted-foreground md:flex-row md:items-center md:justify-between">
        <span className="shrink-0 text-xs" aria-live="polite">
          共 {filtered.length} 条 · 第 {current}/{totalPages} 页
        </span>
        {totalPages > 1 && (
          <div className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 md:hidden">
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={current <= 1}
              onClick={() => changePage(current - 1)}
              aria-label="上一页"
              title="上一页"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <label className="fishroom-control flex h-10 min-w-0 items-center rounded-md border px-3">
              <span className="sr-only">选择页码</span>
              <select
                value={current}
                onChange={(event) => changePage(Number(event.target.value))}
                className="size-full min-w-0 bg-transparent text-center text-sm font-medium text-foreground outline-none"
                aria-label="选择页码"
              >
                {Array.from({ length: totalPages }, (_, index) => index + 1).map((pageNumber) => (
                  <option key={pageNumber} value={pageNumber}>
                    第 {pageNumber} / {totalPages} 页
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={current >= totalPages}
              onClick={() => changePage(current + 1)}
              aria-label="下一页"
              title="下一页"
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
        <div className="hidden md:block">
          <Pagination className="mx-0 w-auto">
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious
                  aria-disabled={current <= 1}
                  tabIndex={current <= 1 ? -1 : undefined}
                  className="aria-disabled:cursor-default aria-disabled:opacity-50"
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    if (current > 1) changePage(current - 1);
                  }}
                />
              </PaginationItem>
              {visiblePageTokens.map((token) => (
                token === "start-ellipsis" || token === "end-ellipsis" ? (
                  <PaginationItem key={token}>
                    <PaginationEllipsis />
                  </PaginationItem>
                ) : (
                  <PaginationItem key={token}>
                    <PaginationLink
                      href="#"
                      isActive={current === token}
                      aria-label={`第 ${token} 页`}
                      onClick={(e) => {
                        e.preventDefault();
                        changePage(token);
                      }}
                    >
                      {token}
                    </PaginationLink>
                  </PaginationItem>
                )
              ))}
              <PaginationItem>
                <PaginationNext
                  aria-disabled={current >= totalPages}
                  tabIndex={current >= totalPages ? -1 : undefined}
                  className="aria-disabled:cursor-default aria-disabled:opacity-50"
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    if (current < totalPages) changePage(current + 1);
                  }}
                />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      </div>
    </div>
  );
}
