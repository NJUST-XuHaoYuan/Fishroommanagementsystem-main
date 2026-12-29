import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, CalendarDays, CalendarPlus, ChevronDown, ChevronLeft, ChevronRight,
  ClipboardList, Loader2, Plus, RefreshCw, Truck, UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import {
  displayDay, monday, offsetDate, planNames, scheduleRequestId, shiftNames, shiftOn, shortDate,
  siteMembers, siteNames, weekdays, weekRange, type Command, type Member, type Panel,
  type Schedule, type SiteId,
} from "../utils/staffSchedule";
import { ScheduleEditor } from "./StaffScheduleEditor";
import { Button } from "./ui/button";
import "./staffSchedule.css";

function useSchedule(initialSite: string) {
  const [board, setBoard] = useState<Schedule>();
  const [site, selectSite] = useState<SiteId>(initialSite === "jiangyin" ? "jiangyin" : "nanjing");
  const [panel, open] = useState<Panel | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [failure, setFailure] = useState("");
  const [conflict, setConflict] = useState(false);
  const currentRead = useRef<AbortController | null>(null);
  const initialized = useRef(false);
  const live = useRef(true);
  const requestedWeek = useRef("");
  const writing = useRef(false);
  const attempt = useRef({ key: "", id: "" });

  const load = useCallback(async (week = "", quiet = false) => {
    currentRead.current?.abort();
    const controller = new AbortController();
    currentRead.current = controller;
    requestedWeek.current = week;
    if (!quiet) setLoading(true);
    try {
      const response = await fetch("/api/schedule" + (week ? "?week=" + encodeURIComponent(week) : ""),
        { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) { setBoard(undefined); open(null); }
        }
        throw new Error(data.error || "加载失败");
      }
      if (controller.signal.aborted) return;
      const next = data as Schedule;
      if (!initialized.current) {
        const mine = next.rows.find(row => row.id === next.me);
        if (mine?.siteId) selectSite(mine.siteId);
        initialized.current = true;
      }
      setBoard(next);
      setProblem("");
    } catch {
      if (!controller.signal.aborted) setProblem("排班与计划未能刷新，请检查网络后重试");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void load();
    return () => { live.current = false; currentRead.current?.abort(); };
  }, [load]);

  useEffect(() => {
    if (panel || !board || loading || problem) return;
    const refresh = () => {
      if (!document.hidden && !writing.current) void load(requestedWeek.current, true);
    };
    const timer = window.setInterval(refresh, 90_000);
    // A page left open over the Sunday cutoff must not retain last week's editor.
    const midnight = Date.parse(offsetDate(board.today, 1) + "T00:00:00+08:00");
    const dayTimer = window.setTimeout(refresh, Math.max(10_000, midnight - Date.now() + 1000));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(dayTimer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [board, load, loading, panel, problem]);

  const edit = (next: Panel | null) => {
    if (writing.current || (next && loading)) return;
    currentRead.current?.abort();
    setFailure(""); setConflict(false);
    attempt.current = { key: "", id: "" };
    open(next);
  };

  const submit = async (command: Command, message: string, target?: SiteId) => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setConflict(false);
    setFailure("");
    const key = JSON.stringify(command);
    if (key !== attempt.current.key) attempt.current = { key, id: scheduleRequestId() };
    try {
      const response = await fetch("/api/schedule", {
        method: "POST", headers: authJsonHeaders(),
        body: JSON.stringify({ ...command, requestId: attempt.current.id }),
      });
      const result = await response.json();
      if (!live.current) return;
      if (!response.ok || !result.ok) {
        setFailure(result.error || "保存失败，请稍后重试");
        setConflict([409, 401, 403].includes(response.status));
        return;
      }
      open(null);
      if (target) selectSite(target);
      toast.success(message);
      void load(command.week);
    } catch {
      if (live.current) setFailure("网络中断，尚未确认保存结果。可用原内容重试，系统会防止重复登记。");
    } finally {
      writing.current = false;
      if (live.current) setSaving(false);
    }
  };
  return { board, site, selectSite, panel, edit, saving, submit, failure, conflict, loading, problem, load,
    reload: () => { edit(null); void load(requestedWeek.current); } };
}

type BoardProps = { board: Schedule; site: SiteId; edit: (next: Panel) => void };

function PlanLine({ board, site, edit, date }: BoardProps & { date: string }) {
  const estimate = board.forecast.find(f => f.siteId === site && f.date === date);
  const notes = board.plans.filter(plan => plan.siteId === site && plan.date === date);
  const editable = board.admin && date >= board.today;
  return <button type="button" className="rs-plan-line" onClick={() => edit({ type: "day", date })}
    aria-label={displayDay(date) + " 计划详情" + (editable ? "与新增计划" : "")}>
    <span className="rs-shipping">
      <Truck aria-hidden="true" />
      {estimate ? <b>预期发货 {estimate.fish} 条 · {estimate.orders} 单</b> : <span>暂无待发货</span>}
      {editable ? <Plus className="rs-plan-affordance" /> : <ChevronRight className="rs-plan-affordance" />}
    </span>
    {notes.slice(0, 2).map(plan => <span key={plan.id} className="rs-note">
      <span data-kind={plan.kind}>{planNames[plan.kind]}</span>
      <span>{plan.note}</span>
    </span>)}
    {notes.length > 2 && <span className="rs-more">另有 {notes.length - 2} 项计划</span>}
  </button>;
}

function ShiftCell({ row, board, edit, date }: Pick<BoardProps, "board" | "edit"> & { row: Member; date: string }) {
  const mine = row.id === board.me;
  const self = mine && board.week === board.nextWeek && row.source !== "admin";
  const admin = board.admin && board.week >= board.currentWeek;
  const shift = shiftOn(row, date);
  const label = row.name + " " + displayDay(date) + " " + shiftNames[shift];
  const pill = <span className="rs-shift" data-shift={shift}>{shiftNames[shift]}</span>;
  return <td data-mine={mine}>
    {admin || self ? <button type="button" aria-label={"调整 " + label} className="rs-cell"
      onClick={() => edit(admin ? { type: "assign", personId: row.id, date } : { type: "choose" })}>
      {pill}
    </button> : <span className="rs-cell" title={label}>{pill}</span>}
  </td>;
}

function ScheduleTable(props: BoardProps) {
  const { board, site, edit } = props;
  const people = siteMembers(board.rows, site, board.me);
  const capacity = board.capacity[site].limit;
  const pending = people.filter(row => !row.restDate);
  const overbooked = board.dates.filter(date => people.filter(row => row.restDate === date).length > capacity);
  const canAssign = board.admin && board.week >= board.currentWeek;
  const [scroll, setScroll] = useState({ left:false, right:false });
  const overflow = scroll.left || scroll.right;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const left = node.scrollLeft > 2;
      const right = node.scrollLeft + node.clientWidth + 2 < node.scrollWidth;
      setScroll(old => old.left === left && old.right === right ? old : { left, right });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    node.addEventListener("scroll", measure, { passive:true });
    return () => { observer.disconnect(); node.removeEventListener("scroll", measure); };
  }, [people.length]);
  const moveColumns = (sign: number) => {
    const node = ref.current;
    if (!node) return;
    const page = Math.max(1, Math.floor((node.clientWidth - 365) / 76) - 1);
    node.scrollBy({ left: sign * page * 76, behavior: "instant" });
  };
  return <div className="rs-sheet">
    <div className="rs-meta">
      <span><strong>{siteNames[site]} · {people.length} 人</strong>
        {capacity > 0 && <span>每天最多 {capacity} 人休息</span>}
        {pending.length > 0 && <span>{pending.length} 人待排休</span>}</span>
      {overflow && <span className="rs-columns">
        {canAssign && <span>点击班次可调整</span>}
        <button type="button" aria-label="向左查看更多员工" disabled={!scroll.left} onClick={() => moveColumns(-1)}><ChevronLeft /></button>
        <button type="button" aria-label="向右查看更多员工" disabled={!scroll.right} onClick={() => moveColumns(1)}><ChevronRight /></button>
      </span>}
      {!overflow && canAssign && people.length > 0 && <span>点击班次可调整</span>}
    </div>
    {overbooked.length > 0 && <div className="rs-error" role="status">
      {overbooked.map(displayDay).join("、")} 的休息人数超过当前名额，请管理员协调调整。
    </div>}
    {pending.length > 0 && board.week === board.currentWeek &&
      <div className="rs-error" role="status">本周剩余休息名额不足，请管理员协调{pending.map(person => person.name).join("、")}的休息日。</div>}
    {!people.length && <div className="rs-unassigned">
      <span>{board.week < board.currentWeek ? "该周暂无排班记录" : "该场地还没有排班人员"}</span>
      {canAssign && <button onClick={() => edit({ type:"defaults" })}>设置默认场地</button>}
    </div>}
    <div className="rs-scroll" ref={ref} tabIndex={0} role="region" aria-label={siteNames[site] + "一周排班"}>
      <table className="rs-grid" style={{ minWidth: 365 + people.length * 76 }}>
        <caption className="sr-only">{siteNames[site]} {weekRange(board.week)} 排班与计划</caption>
        <colgroup>
          <col style={{ width:109 }} />
          <col style={people.length ? { width:256 } : undefined} />
          {people.map(row => <col key={row.id} />)}
        </colgroup>
        <thead><tr>
          <th scope="col" className="rs-date">日期</th>
          <th scope="col" className="rs-plan-head">当日计划</th>
          {people.map(row => <th key={row.id} scope="col" data-mine={row.id === board.me}>
            <span>{row.name}{row.id === board.me && <small>我</small>}</span>
          </th>)}
        </tr></thead>
        <tbody>{board.dates.map((date, i) => {
          const restCount = people.filter(row => row.restDate === date).length;
          const today = date === board.today;
          return <tr key={date} data-today={today}>
              <th scope="row" className="rs-date">
                <button onClick={() => edit({ type:"day", date })} aria-label={displayDay(date) + " 查看安排"}>
                  <b>{today ? "今天" : weekdays[i]} <span>{shortDate(date)}</span></b>
                  {capacity > 0 && <small data-full={restCount >= capacity}>{restCount} 人休息{restCount > capacity ? " · 超额" : restCount === capacity && " · 满"}</small>}
                </button>
              </th>
              <td className="rs-plan"><PlanLine {...props} date={date} /></td>
              {people.map(row => <ShiftCell key={row.id} row={row} date={date} board={board} edit={edit} />)}
            </tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}

export function StaffScheduleView() {
  const { activeSiteId } = useStore();
  const { board, site, selectSite, panel, edit, saving, submit, failure, conflict, loading, problem, load, reload } = useSchedule(activeSiteId);
  const [pendingOpen, setPendingOpen] = useState(false);
  const next = board && (board.nextRows ?? board.rows).find(member => member.id === board.me);
  const pending = board?.rows.filter(row => !row.siteId) ?? [];
  const canSelect = next && next.source !== "admin";
  return <section className="rs" aria-label="排班与计划" aria-busy={loading}>
    <div className="rs-head">
      <h1 className="fishroom-page-title">排班与计划</h1>
      <div className="rs-tabs" role="group" aria-label="切换排班场地">
        {(["nanjing", "jiangyin"] as const).map(id =>
          <button key={id} type="button" aria-pressed={site === id} onClick={() => selectSite(id)}>{siteNames[id]}</button>)}
      </div>
      {board?.admin && <div className="rs-actions">
        <Button variant="outline" onClick={() => edit({ type: "defaults" })}><UsersRound />默认排班</Button>
        <Button onClick={() => edit({ type: "plan", date: board.week > board.today ? board.week : board.today })}>
          <CalendarPlus />添加计划
        </Button>
      </div>}
    </div>
    {problem && <div role="alert" className="rs-error"><AlertCircle />{problem}<Button variant="outline" onClick={reload}>重试</Button></div>}
    {!board && loading && <div className="rs-loading"><Loader2 className="animate-spin" />加载排班中</div>}
    {board && <>
      {next && <div className="rs-mine">
        <div>
          <strong>我的下周</strong>
          <span>{next.siteId ? siteNames[next.siteId] + " · " + shiftNames[next.shift] : "待选场地"}</span>
          <span>{next.restDate ? displayDay(next.restDate) + "休息" : "未选休息日"}</span>
          <small>{canSelect ? next.siteId ? "本周日结束前可调整，未选休则下周一自动安排" : "选定场地后可选休息日，未选休则下周一自动安排" : "管理员已排定，如需调整请联系管理员"}</small>
        </div>
        <Button variant="outline" onClick={() => canSelect ? edit({ type: "choose" }) :
          (next.siteId && selectSite(next.siteId), void load(board.nextWeek))}>
          <CalendarDays />{canSelect ? next.restDate ? "调整下周" : "选下周休息日" : "查看下周"}
        </Button>
      </div>}
      <div className="rs-toolbar">
        <div className="rs-week">
          <button aria-label="上一周" disabled={loading} onClick={() => void load(offsetDate(board.week, -7))}><ChevronLeft /></button>
          <label title="跳至指定日期所在周">
            <CalendarDays />{weekRange(board.week)}
            <input type="date" aria-label="跳至日期" value={board.week} min="2000-01-03" max="2099-12-27" onClick={event => { try { event.currentTarget.showPicker?.(); } catch { /* Native date controls remain available. */ } }}
              onChange={event => { if (event.target.value && event.target.validity.valid) void load(monday(event.target.value)); }} />
          </label>
          <button aria-label="下一周" disabled={loading} onClick={() => void load(offsetDate(board.week, 7))}><ChevronRight /></button>
        </div>
        <div className="rs-jumps">
          <button aria-pressed={board.week === board.currentWeek} onClick={() => void load()}>本周</button>
          <button aria-pressed={board.week === board.nextWeek} onClick={() => void load(board.nextWeek)}>下周</button>
          <button disabled={loading} aria-label="刷新排班与发货统计" onClick={reload}><RefreshCw className={loading ? "animate-spin" : ""} /></button>
        </div>
        {pending.length > 0 && <button className="rs-pending" aria-expanded={pendingOpen} onClick={() => setPendingOpen(!pendingOpen)}>
          待分配 {pending.length} 人<ChevronDown className={pendingOpen ? "rotate-180" : ""} />
        </button>}
      </div>
      {pendingOpen && pending.length > 0 && <div className="rs-pending-names">
        {pending.map(person => board.admin && board.week >= board.currentWeek
          ? <button key={person.id} onClick={() => edit({ type:"assign", personId:person.id })}>{person.name}<Plus /></button>
          : <span key={person.id}>{person.name}</span>)}
      </div>}
      <ScheduleTable key={site + board.week} board={board} site={site} edit={edit} />
      <p className="rs-foot"><ClipboardList />预期发货按打包场地统计，只计未发走的鱼。分批发货只算剩余部分，自提单不计入。</p>
      {panel && <ScheduleEditor board={board} panel={panel} site={site} edit={edit} saving={saving} submit={submit}
        failure={failure} conflict={conflict} reload={reload} />}
    </>}
  </section>;
}
