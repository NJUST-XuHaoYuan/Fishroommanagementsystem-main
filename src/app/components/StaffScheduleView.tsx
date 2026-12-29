import { useEffect, useRef, useState, type RefObject } from "react";
import {
  AlertCircle, CalendarDays, CalendarPlus, ChevronDown, ChevronLeft, ChevronRight,
  ClipboardList, Loader2, Plus, RefreshCw, Truck, UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { useStore } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import {
  canChooseNext, displayDay, firstScheduleMonday, pendingRest, restDays, lastScheduleMonday, offsetDate, planNames, scheduleRequestId, shiftNames, shiftOn, shortDate,
  siteMembers, siteNames, weekdays, weekRange, type Command, type Member, type Panel,
  type Schedule, type SiteId,
} from "../utils/staffSchedule";
import { useScheduleTimeline } from "./useScheduleTimeline";
import { ScheduleEditor } from "./StaffScheduleEditor";
import { Button } from "./ui/button";
import "./staffSchedule.css";

function useSchedule(initialSite: string) {
  const [panel, open] = useState<Panel | null>(null);
  const timeline = useScheduleTimeline(initialSite, !!panel);
  const { board, loading, changeSite, stopRead, afterSave, refresh } = timeline;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [conflict, setConflict] = useState(false);
  const live = useRef(true);
  const writing = useRef(false);
  const attempt = useRef({ key: "", id: "" });

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const edit = (next: Panel | null) => {
    if (writing.current || (next && loading)) return;
    stopRead();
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
      if (command.action === "requestRest" || command.action === "reviewRest") {
        window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
      }
      open(null);
      if (target) changeSite(target);
      toast.success(message);
      // A quick shift edit or note must not scroll away from the edited row.
      const planDay = typeof command.date === "string" ? command.date : "";
      const selectedRest = Array.isArray(command.restDates) ? command.restDates[0] : undefined;
      const jumpTo = command.action === "choose"
        ? selectedRest ?? offsetDate(board.nextWeek, 5)
        : panel?.type === "plan" && planDay !== panel.date ? planDay : undefined;
      afterSave(jumpTo);
    } catch {
      if (live.current) setFailure("网络中断，尚未确认保存结果。可用原内容重试，系统会防止重复登记。");
    } finally {
      writing.current = false;
      if (live.current) setSaving(false);
    }
  };
  return { ...timeline, panel, edit, saving, submit, failure, conflict,
    reload: () => { edit(null); refresh(); } };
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
  const self = mine && date >= board.today && (board.week === board.currentWeek || board.week === board.nextWeek);
  const admin = board.admin && date >= board.today;
  const choose = board.week === board.nextWeek && canChooseNext(board, row);
  const editShift = () => {
    if (admin) return edit({ type:"assign", personId:row.id, date });
    if (pendingRest(board, board.week)) return edit({ type:"applications" });
    if (choose) return edit({ type:"choose" });
    edit({ type:"request", week:board.week, date });
  };
  const shift = shiftOn(row, date);
  const label = row.name + " " + displayDay(date) + " " + shiftNames[shift];
  const pill = <span className="rs-shift" data-shift={shift}>{shiftNames[shift]}</span>;
  return <td data-mine={mine}>
    {admin || self ? <button type="button" aria-label={"调整 " + label} className="rs-cell"
      onClick={editShift}>
      {pill}
    </button> : <span className="rs-cell" title={label}>{pill}</span>}
  </td>;
}

function ScheduleTable(props: BoardProps & {
  weeks: Schedule[]; columns: Member[]; grid: RefObject<HTMLDivElement>;
}) {
  const { board, site, edit, weeks, columns, grid:ref } = props;
  const people = siteMembers(board.rows, site, board.me);
  const capacity = board.capacity[site].limit;
  const pending = people.filter(row => !restDays(row).length && !row.restChosen);
  const overbooked = board.dates.filter(date => people.filter(row => restDays(row).includes(date)).length > capacity);
  const canAssign = board.admin && board.week >= board.currentWeek;
  const [scroll, setScroll] = useState({ left:false, right:false });
  const overflow = scroll.left || scroll.right;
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
  }, [columns.length, ref]);
  const moveColumns = (sign: number) => {
    const node = ref.current;
    if (!node) return;
    const page = Math.max(1, Math.floor((node.clientWidth - 365) / 76) - 1);
    node.scrollBy({ left: sign * page * 76, behavior: "instant" });
  };
  return <div className="rs-sheet">
    <div className="rs-meta">
      <span><strong>{siteNames[site]} · {people.length} 人</strong>
        {!people.length && (canAssign
          ? <button className="rs-set-place" onClick={() => edit({ type:"defaults" })}>设置默认场地</button>
          : <span>该周暂无排班记录</span>)}
        {capacity > 0 && <span>每天最多 {capacity} 人休息</span>}
        {pending.length > 0 && board.week >= board.currentWeek && <span>{pending.length} 人未排休</span>}</span>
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
    <div className="rs-scroll" ref={ref} tabIndex={0} role="region" aria-label={siteNames[site] + "连续排班"}>
      <table className="rs-grid" style={{ minWidth: 365 + columns.length * 76 }}>
        <caption className="sr-only">{siteNames[site]} {weekRange(board.week)} 排班与计划</caption>
        <colgroup>
          <col style={{ width:109 }} />
          <col style={columns.length ? { width:256 } : undefined} />
          {columns.map(row => <col key={row.id} />)}
        </colgroup>
        <thead><tr>
          <th scope="col" className="rs-date">日期</th>
          <th scope="col" className="rs-plan-head">当日计划</th>
          {columns.map(row => <th key={row.id} scope="col" data-mine={row.id === board.me}>
            <span>{row.name}{row.id === board.me && <small>我</small>}</span>
          </th>)}
        </tr></thead>
        {weeks.map(week => {
          const members = new Map(siteMembers(week.rows, site, week.me).map(row => [row.id, row]));
          const limit = week.capacity[site].limit;
          const missing = week.week < week.currentWeek ? "无排班记录" : "待分配";
          return <tbody key={week.week} data-week={week.week}>
            {week.dates.map((date, i) => {
              const restCount = week.rows.filter(row => row.siteId === site && restDays(row).includes(date)).length;
              const today = date === week.today;
              return <tr key={date} data-date={date} data-today={today} aria-current={today ? "date" : undefined}>
                <th scope="row" className="rs-date">
                  <button onClick={() => edit({ type:"day", date })} aria-label={displayDay(date) + " 查看安排"}>
                    <b>{today ? "今天" : weekdays[i]} <span>{shortDate(date)}</span></b>
                    {limit > 0 ? <small data-full={restCount >= limit}>
                      {restCount} 人休息{restCount > limit ? " · 超额" : restCount === limit && " · 满"}
                    </small> : <small>{missing}</small>}
                  </button>
                </th>
                <td className="rs-plan"><PlanLine board={week} site={site} edit={edit} date={date} /></td>
                {columns.map(person => {
                  const row = members.get(person.id);
                  return row ? <ShiftCell key={row.id} row={row} date={date} board={week} edit={edit} />
                    : <td key={person.id} className="rs-absent" title="该周在此场地没有排班">—</td>;
                })}
              </tr>;
            })}
          </tbody>;
        })}
      </table>
    </div>
  </div>;
}

export function StaffScheduleView() {
  const { activeSiteId } = useStore();
  const { board, weeks, columns, grid, site, changeSite, panel, edit, saving, submit,
    failure, conflict, loading, problem, jump, reload, retryLoad } = useSchedule(activeSiteId);
  const panelDate = panel && "date" in panel ? panel.date : undefined;
  const editorWeek = panel?.type === "assign" && panel.week === board.nextWeek
    ? { ...board, week:board.nextWeek, rows:board.nextRows ?? board.rows, capacity:board.nextCapacity }
    : panelDate ? weeks.find(week => week.dates.includes(panelDate)) ?? board : board;
  const [pendingOpen, setPendingOpen] = useState(false);
  const next = board && (board.nextRows ?? board.rows).find(member => member.id === board.me);
  const pending = board?.rows.filter(row => !row.siteId) ?? [];
  const canSelect = next && canChooseNext(board, next);
  const nextDates = next ? restDays(next) : [];
  const myBalance = board?.balances.find(item => item.personId === board.me && item.month === board.today.slice(0, 7));
  const nextPending = board && pendingRest(board, board.nextWeek);
  const waiting = board?.applications.filter(item => item.status === "pending").length ?? 0;
  const adjustNext = () => {
    if (!next || nextPending) return edit({ type:"applications" });
    if (canSelect) return edit({ type:"choose" });
    if (board.admin) return edit({ type:"assign", personId:board.me, week:board.nextWeek });
    edit({ type:"request", week:board.nextWeek });
  };
  // jump() puts the following day at the bottom. A week jump ends on Sunday.
  const jumpWeek = (week: string) => jump(offsetDate(week, 5));
  return <section className="rs" aria-label="排班与计划" aria-busy={loading}>
    <div className="rs-head">
      <h1 className="fishroom-page-title">排班与计划</h1>
      <div className="rs-tabs" role="group" aria-label="切换排班场地">
        {(["nanjing", "jiangyin"] as const).map(id =>
          <button key={id} type="button" aria-pressed={site === id} onClick={() => changeSite(id)}>{siteNames[id]}</button>)}
      </div>
      {board && <div className="rs-actions">
        <Button variant="outline" onClick={() => edit({ type:"balances" })}>{board.admin ? "休息额度" : "我的额度"}</Button>
        <Button variant="outline" onClick={() => edit({ type:"applications" })}>
          {board.admin ? "休息日审批" : "休息申请"}{waiting > 0 && <span className="rs-count" aria-hidden="true">{waiting}</span>}
        </Button>
        {board.admin && <>
          <Button variant="outline" onClick={() => edit({ type: "defaults" })}><UsersRound />默认排班</Button>
          <Button onClick={() => edit({ type: "plan", date: board.week > board.today ? board.week : board.today })}>
            <CalendarPlus />添加计划
          </Button>
        </>}
      </div>}
    </div>
    {problem && <div role="alert" className="rs-error"><AlertCircle />{problem}<Button variant="outline" onClick={retryLoad}>重试</Button></div>}
    {!board && loading && <div className="rs-loading"><Loader2 className="animate-spin" />加载排班中</div>}
    {board && <>
      {next && <div className="rs-mine">
        <div>
          <strong>我的下周</strong>
          <span>{next.siteId ? siteNames[next.siteId] + " · " + shiftNames[next.shift] : "待选场地"}</span>
          <span>{nextDates.length ? nextDates.map(shortDate).join("、") + " 休息" : next.restChosen || board.nextClosed ? "未排休" : "未选休息日"}</span>
          <small>{nextPending ? "调整申请待审批" : canSelect ? nextDates.length || next.restChosen ? "周六 12:00 前可调整" : "周六 12:00 截止，未选自动排休" :
            !next.siteId ? "请联系管理员安排场地" : board.nextClosed ? "选休已截止" : "管理员已排定"}</small>
        </div>
        <div className="rs-mine-actions">
          {myBalance && <span>本月剩余 <strong>{myBalance.remaining} 天</strong></span>}
          {(next.siteId || canSelect || board.admin) && <Button variant="outline" onClick={adjustNext}>
            <CalendarDays />{nextPending ? "查看申请" : canSelect ? nextDates.length ? "调整下周" : "选下周休息日"
              : board.admin ? "调整下周" : "申请调整下周"}
          </Button>}
        </div>
      </div>}
      <div className="rs-toolbar">
        <div className="rs-week">
          <button aria-label="上一周" disabled={loading || board.week <= firstScheduleMonday} onClick={() => jumpWeek(offsetDate(board.week, -7))}><ChevronLeft /></button>
          <label title="跳至指定日期">
            <CalendarDays />{weekRange(board.week)}
            <input type="date" aria-label="跳至日期" value={board.week} min={firstScheduleMonday} max="2099-12-31" onClick={event => { try { event.currentTarget.showPicker?.(); } catch { /* Native date controls remain available. */ } }}
              onChange={event => { if (event.target.value && event.target.validity.valid) jump(event.target.value); }} />
          </label>
          <button aria-label="下一周" disabled={loading || board.week >= lastScheduleMonday} onClick={() => jumpWeek(offsetDate(board.week, 7))}><ChevronRight /></button>
        </div>
        <div className="rs-jumps">
          <button className="rs-today" onClick={() => jump(board.today)}>回到今天</button>
          <button aria-pressed={board.week === board.nextWeek} onClick={() => jumpWeek(board.nextWeek)}>下周</button>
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
      <ScheduleTable weeks={weeks} columns={columns} grid={grid} board={board} site={site} edit={edit} />
      <p className="rs-foot"><ClipboardList />预期发货按打包场地统计，只计未发走的鱼。分批发货只算剩余部分，自提单不计入。</p>
      {panel && <ScheduleEditor board={editorWeek} panel={panel} site={site} edit={edit} saving={saving} submit={submit}
        failure={failure} conflict={conflict} reload={reload} />}
    </>}
  </section>;
}
