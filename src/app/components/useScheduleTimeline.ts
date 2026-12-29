import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  firstVisibleDate, timelineBefore, monday, offsetDate, scheduleBoards, staffColumns, timelineStart, timelineWeeks, visibleWeek,
  type Schedule, type SchedulePage, type SiteId, type TimelineTarget,
} from "../utils/staffSchedule";
import { authJsonHeaders } from "../utils/authSession";

type Position = { date: string; offset: number };
type Request = { start?: string; target?: string; align?: TimelineTarget; background?: boolean; extend?: number; previousToday?: string };

// The column headings stick over the rows. Measure the first date from the
// bottom of those headings, including when a staff name wraps onto two lines.
const viewportTop = (node: HTMLElement) => node.getBoundingClientRect().top + node.clientTop
  + (node.querySelector("thead")?.getBoundingClientRect().height ?? 0);

function scrollPosition(node: HTMLElement): Position | undefined {
  const rows = node.querySelectorAll<HTMLTableRowElement>("tr[data-date]");
  const top = viewportTop(node);
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top + 1) return { date: row.dataset.date!, offset: box.top - top };
  }
}

function restorePosition(node: HTMLElement, position: Position) {
  const row = node.querySelector<HTMLTableRowElement>('tr[data-date="' + position.date + '"]');
  if (row) node.scrollTop += row.getBoundingClientRect().top - viewportTop(node) - position.offset;
}

export function useScheduleTimeline(initialSite: string, editing: boolean, trialWeek = "") {
  const [weeks, setWeeks] = useState<Schedule[]>([]);
  const [site, selectSite] = useState<SiteId>(initialSite === "jiangyin" ? "jiangyin" : "nanjing");
  const [focusWeek, setFocusWeek] = useState("");
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const [retry, setRetry] = useState<Request>({});
  const grid = useRef<HTMLDivElement>(null);
  const position = useRef<Position>();
  const lastTop = useRef(0);
  const read = useRef<AbortController | null>(null);
  const checkEdge = useRef<() => void>();
  const first = weeks[0];
  const board = weeks.find(item => item.week === focusWeek) ?? first;
  const columns = useMemo(() => staffColumns(weeks, site), [weeks, site]);

  const stopRead = useCallback(() => {
    read.current?.abort();
    read.current = null;
  }, []);

  const load = useCallback(async (options: Request = {}) => {
    const { start, target, background, extend, previousToday } = options;
    if (background && read.current) return;
    stopRead();
    const controller = new AbortController();
    read.current = controller;
    if (!background) setLoading(true);
    try {
      const params = new URLSearchParams({ weeks: String(timelineWeeks) });
      if (start) params.set("week", start);
      else params.set("before", String(timelineBefore));
      const response = await fetch("/api/schedule?" + params.toString(), {
        headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || !data.ok || data.weeks?.length !== timelineWeeks ||
          !Array.isArray(data.balances) || !Array.isArray(data.applications) || !Array.isArray(data.currentRows) ||
          !data.currentCapacity || typeof data.nextClosed !== "boolean") {
        if (response.status === 401 || response.status === 403) {
          setWeeks([]);
          position.current = undefined;
        }
        throw new Error("schedule");
      }
      const range = scheduleBoards(data as SchedulePage);
      const existing = position.current;
      // Don't replace the visible dates if a fast reverse scroll overtook a prefetch.
      const node = grid.current;
      if (extend && node && (extend > 0 ? node.scrollHeight - node.clientHeight - node.scrollTop : node.scrollTop) > 460) {
        requestAnimationFrame(() => checkEdge.current?.());
        return;
      }
      if (!existing) {
        const mine = range.find(w => w.week === data.currentWeek)?.rows.find(r => r.id === data.me);
        if (mine?.siteId) selectSite(mine.siteId);
      }
      const followToday = previousToday && previousToday !== data.today &&
        existing?.date === firstVisibleDate(previousToday) && Math.abs(existing.offset) <= 1;
      if (target || !existing || followToday) {
        const day = target || data.today;
        position.current = { date: firstVisibleDate(day, options.align), offset: 0 };
        setFocusWeek(monday(day));
      }
      setWeeks(range);
      setProblem("");
    } catch {
      if (!controller.signal.aborted) {
        setRetry(options);
        setProblem("排班与计划未能刷新，请检查网络后重试");
      }
    } finally {
      if (read.current === controller) {
        read.current = null;
        setLoading(false);
      }
    }
  }, [stopRead]);

  useEffect(() => {
    void load();
    return stopRead;
  }, [load, stopRead]);

  const refresh = useCallback(() => {
    void load({ start: first?.week });
  }, [first, load]);

  useEffect(() => {
    if (editing || !first || loading || problem) return;
    const update = () => {
      if (!document.hidden) void load({ start:first.week, background:true, previousToday:first.today });
    };
    const timer = window.setInterval(update, 90_000);
    const midnight = Date.parse(offsetDate(first.today, 1) + "T00:00:00+08:00");
    const cutoff = Date.parse(offsetDate(first.currentWeek, 5) + "T12:00:00+08:00");
    const boundary = first.nextClosed ? midnight : Math.min(midnight, cutoff);
    const dayTimer = window.setTimeout(update, Math.max(10_000, boundary - Date.now() + 1000));
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(dayTimer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [first, load, loading, editing, problem]);

  useLayoutEffect(() => {
    const node = grid.current;
    // Trial mode renders just the week being changed. Keep the continuous
    // board's previous anchor intact, including a partially scrolled date.
    if (!node || !first || trialWeek) return;
    // A horizontal scrollbar and the two table densities change the viewport
    // height. Only a vertical scroll should change the saved date and offset.
    const restore = () => {
      if (position.current) restorePosition(node, position.current);
      lastTop.current = node.scrollTop;
    };
    const extend = () => {
      if (editing || read.current || problem) return;
      const bottom = node.scrollHeight - node.clientHeight - node.scrollTop;
      const stride = node.clientHeight > 850 ? 7 : 14;
      const step = node.scrollTop < 230 ? -stride : bottom < 230 ? stride : 0;
      if (step) {
        const start = timelineStart(offsetDate(first.week, timelineBefore * 7 + step));
        if (start !== first.week) void load({ start, background:true, extend:step });
      }
    };
    const onScroll = () => {
      if (lastTop.current === node.scrollTop) return;
      lastTop.current = node.scrollTop;
      const pos = scrollPosition(node);
      if (!pos) return;
      position.current = pos;
      setFocusWeek(visibleWeek(pos.date));
      extend();
    };
    restore();
    checkEdge.current = extend;
    extend();
    const observer = new ResizeObserver(restore);
    observer.observe(node);
    observer.observe(node.querySelector("table")!);
    node.addEventListener("scroll", onScroll, { passive:true });
    return () => {
      checkEdge.current = undefined;
      observer.disconnect();
      node.removeEventListener("scroll", onScroll);
    };
  }, [first, site, editing, trialWeek, load, problem]);

  const jump = (date: string, align: TimelineTarget = "day") => {
    const node = grid.current;
    const start = timelineStart(date);
    if (node && first?.week === start) {
      stopRead();
      setLoading(false);
      position.current = { date:firstVisibleDate(date, align), offset:0 };
      restorePosition(node, position.current);
      // The scroll event can run after the target week's controls resize.
      // Do not let it replace an explicit jump with an intermediate date.
      lastTop.current = node.scrollTop;
      setFocusWeek(monday(date));
      if (problem) refresh();
    } else {
      void load({ start, target:date, align });
    }
  };
  const afterSave = (date?: string, align: TimelineTarget = "day") => {
    if (date) void load({ start:timelineStart(date), target:date, align });
    else refresh();
  };
  const changeSite = (next:SiteId) => {
    if (grid.current && site !== next) grid.current.scrollLeft = 0;
    selectSite(next);
  };
  return {
    weeks, board, site, columns, grid, loading, problem, jump, stopRead, afterSave, refresh,
    changeSite, retryLoad: () => void load(retry),
  };
}
