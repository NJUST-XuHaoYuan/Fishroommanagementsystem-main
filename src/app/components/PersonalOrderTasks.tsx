import { useEffect, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, CircleDollarSign, ListChecks, RefreshCw, Truck } from "lucide-react";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { siteName } from "../utils/sites";
import {
  orderTaskDetail, orderTaskGroups, orderTaskPage, parsePersonalOrderTasks,
  type OpenTaskOrder, type OrderTaskFilter, type OrderTaskReadingState, type PersonalOrderSnapshot,
} from "../utils/personalOrderTasks";
import "./PersonalOrderTasks.css";

const icons = { cash: CircleDollarSign, ship: Truck, complete: ListChecks };
const summaries = {
  cash: "仅列出超过 2 天未登记或缺凭证的款项。已提交待核验的款项不催办。",
  ship: "建单满 7 天仍有原单商品未发出，含已出库待发货和待自提。",
  complete: "原单发齐满 5 天仍未手动完成。报损退款计入，报损补发除外。",
  all: "包括未到提醒时间的订单。订单需要手动完成。",
};

export type PersonalOrderProps = {
  onOpenOrder: OpenTaskOrder;
  taskReading: OrderTaskReadingState;
};

export function PersonalOrderTasks({ onOpenOrder, taskReading }: PersonalOrderProps) {
  const { state } = useStore();
  const [data, setData] = useState<PersonalOrderSnapshot | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(() => ({ ...taskReading }));

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    const load = async () => {
      try {
        const response = await fetch("/api/orders/my-tasks", {
          headers: authJsonHeaders(), signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const current = parsePersonalOrderTasks(await response.json());
        if (!controller.signal.aborted) setData(current);
      } catch {
        if (!controller.signal.aborted) { setData(null); setError(true); }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (loading) return;
    const checked = Date.now();
    const refreshVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - checked >= 60_000) setAttempt(n => n + 1);
    };
    const timer = window.setInterval(refreshVisible, 5 * 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("focus", refreshVisible);
    };
  }, [loading]);

  const { filter, attention, counts, page, pages, visible } = orderTaskPage(data?.rows ?? [], reading);
  const choose = (next: OrderTaskFilter, nextPage = 1) => {
    taskReading.filter = next;
    taskReading.page = nextPage;
    setReading({ ...taskReading });
  };
  return (
    <section className="my-orders" aria-label="我的未完成订单" aria-busy={loading}>
      <header className="my-orders-heading">
        <div>
          <h2>我的未完成订单</h2>
          {data && counts.all > 0 && <p><span>全部可见场地 · </span><strong>{attention} 单</strong>需跟进</p>}
        </div>
        <div className="my-orders-tools">
          {data && counts.all > 0 && <button type="button" aria-pressed={filter === "all"} onClick={() => choose("all")}>
            全部 {counts.all} 单
          </button>}
          <button type="button" disabled={loading} aria-label="刷新我的订单" title="刷新我的订单" onClick={() => setAttempt(n => n + 1)}>
            <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} aria-hidden="true" size={16} />
          </button>
        </div>
      </header>
      {error ? <div className="my-orders-notice" role="alert">
        订单待办加载失败<button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button>
      </div> : !data ? <p className="my-orders-notice" role="status">正在核对我的订单…</p>
        : !counts.all ? <p className="my-orders-notice" role="status"><CheckCircle2 size={17} aria-hidden="true" />目前没有未完成订单</p>
        : <>
          <div className="my-orders-filters" role="group" aria-label="按待办类型筛选">
            {orderTaskGroups.map(({ key, label, rule }) => {
              const Icon = icons[key];
              return <button key={key} type="button" aria-pressed={filter === key} onClick={() => choose(key)}>
                <span className="my-orders-label"><Icon size={17} aria-hidden="true" />{label}</span>
                <strong>{counts[key]}</strong>
                <span className="my-orders-rule">{rule}</span>
              </button>;
            })}
          </div>
          <p className="my-orders-description">{summaries[filter]}</p>
          <div aria-live="polite">
            {visible.length === 0 ? <p className="my-orders-notice">
              <CheckCircle2 size={17} aria-hidden="true" />暂无此类待办
            </p> : <ul className="my-orders-list">
              {visible.map(row => {
                const { detail, age, target, action } = orderTaskDetail(row, filter, data.asOf);
                return <li key={row.orderId}>
                  <button type="button" onClick={() => {
                    taskReading.filter = filter;
                    taskReading.page = page;
                    onOpenOrder(row.orderId, row.siteId, target);
                  }}>
                    <span className="my-orders-identity">
                      <strong>{row.orderNo}</strong>
                      <span>{siteName(state, row.siteId)} · {row.customer}</span>
                    </span>
                    <span className="my-orders-reason">
                      <strong>{detail}</strong>
                      <span className={filter === "all" ? "" : "is-due"}>{age}</span>
                    </span>
                    <span className="my-orders-link"><span>{action}</span><ChevronRight size={16} aria-hidden="true" /></span>
                  </button>
                </li>;
              })}
            </ul>}
          </div>
          {pages > 1 && <footer className="my-orders-paging">
            <button type="button" aria-label="上一页订单" disabled={page <= 1} onClick={() => choose(filter, page - 1)}><ChevronLeft size={17} /></button>
            <span>第 {page} / {pages} 页</span>
            <button type="button" aria-label="下一页订单" disabled={page >= pages} onClick={() => choose(filter, page + 1)}><ChevronRight size={17} /></button>
          </footer>}
        </>}
    </section>
  );
}
