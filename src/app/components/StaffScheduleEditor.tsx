import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import {
  displayDay, firstEditable, signedDays, offsetDate, restChanges, restDays, restPreview, restSlots, toggleRest, shiftNames, shiftOn, shortDate,
  siteNames, weekdays, weekRange, type Member, type Profile,
  type Shift,
} from "../utils/staffSchedule";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Actions, Save, type EditorProps as Props } from "./StaffScheduleForm";
import { NeedEditor } from "./StaffScheduleCoordination";
import { DayDetails, PlanEditor } from "./StaffSchedulePlans";
import { explainIssue, workOf, worseDays } from "../utils/rosterCoordination";
import { RestManagement } from "./StaffScheduleRest";

function Prefs({ ctx }: { ctx: Props }) {
  const original = ctx.board.profiles ?? [];
  const cycle=!!ctx.board.rotaStart;
  const [people, setPeople] = useState(original);
  const [filter, setFilter] = useState("");
  const [selected,setSelected]=useState<string[]>([]);
  const [unassigned,showUnassigned]=useState(false);
  const visible=people.filter(row=>(!unassigned || !row.siteId) && row.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const applyGroup=(siteId:Profile["siteId"],shift:Shift)=>{
    setPeople(before=>before.map(row=>selected.includes(row.id)?{...row,siteId,shift}:row));
    setSelected([]);
    setFilter("");
    showUnassigned(false);
  };
  const changes = people.flatMap(({ id, shift, siteId, restWeekday }, index) =>
    shift === original[index].shift && siteId === original[index].siteId && restWeekday === original[index].restWeekday
      ? [] : [{ id, siteId, shift, restWeekday }]);
  const update = (id: string, patch: Partial<Profile>) => setPeople(current =>
    current.map(row => row.id === id ? { ...row, ...patch } : row));
  return <>
    <DialogHeader><DialogTitle>默认排班</DialogTitle>
      <DialogDescription>勾选员工可批量设置场地和班次，保留已自选或单独安排的周次。
        {cycle && "默认休息日从下一次生成整月排班时生效，已排好的休息日保留。"}</DialogDescription>
    </DialogHeader>
    <div className="rs-default-header">
      <input type="search" value={filter} placeholder="搜索姓名" aria-label="搜索姓名" onChange={e => setFilter(e.target.value)} />
      {cycle ? <span>共 {people.length} 人 · 每人每月排休 6 天</span> : <label className="rs-checkbox"><input type="checkbox" checked={unassigned} onChange={e=>showUnassigned(e.target.checked)}/>
        只看待分配（{people.filter(person => !person.siteId).length} 人）</label>}
    </div>
    {!!selected.length && <div className="rs-bulk">
      <strong>已选 {selected.length} 人</strong>
      {(["nanjing","jiangyin"] as const).flatMap(id=>(["early","late"] as const).map(shift=>
        <button key={id+shift} onClick={()=>applyGroup(id,shift)}>{siteNames[id]}{shiftNames[shift]}</button>))}
      <button onClick={()=>setSelected([])}>清空选择</button>
    </div>}
    <div className="rs-form-scroll">
      <div className="rs-pref-line rs-pref-label" data-cycle={cycle}><span>姓名</span><span>默认场地</span><span>默认班次</span>{cycle && <span>默认休息日</span>}</div>
      {visible.map(row =>
        <div className="rs-pref-line" data-cycle={cycle} key={row.id} data-modified={changes.some(change => change.id === row.id)}>
          <label className="rs-checkbox">
            <input type="checkbox" aria-label={"批量选择"+row.name} checked={selected.includes(row.id)}
              onChange={()=>setSelected(values=>values.includes(row.id)?values.filter(id=>id!==row.id):[...values,row.id])} />
            <b>{row.name}</b>
          </label>
          <select aria-label={row.name + " 默认场地"} value={row.siteId} onChange={e => update(row.id, { siteId: e.target.value as Profile["siteId"] })}>
            {!cycle && <option value="">待分配</option>}<option value="nanjing">南京</option><option value="jiangyin">江阴</option>
          </select>
          <select aria-label={row.name + " 默认班次"} value={row.shift} onChange={e => update(row.id, { shift: e.target.value as Shift })}>
            <option value="early">早班</option><option value="late">晚班</option>
          </select>
          {cycle && <select aria-label={row.name + " 默认休息日"} value={row.restWeekday}
            onChange={e=>update(row.id,{restWeekday:Number(e.target.value)})}>
            {weekdays.map((day,i)=><option key={day} value={i+1}>{day}</option>)}
          </select>}
        </div>)}
      {!visible.length && <p className="rs-empty">没有匹配的员工</p>}
    </div>
    {selected.length>0 && <p className="rs-explainer">请先为勾选的人员统一设置班次，或清空选择后保存。</p>}
    <Actions ctx={ctx}><Save busy={ctx.saving} disabled={!changes.length || selected.length>0} onClick={() => ctx.submit({
      action: "defaults", week: ctx.board.week, changes, expected: ctx.board.defaultsVersion,
    }, "默认排班已保存")}>{changes.length ? "保存 " + changes.length + " 人的设置" : "保存设置"}</Save></Actions>
  </>;
}

function RosterEditor({ ctx, member, self, focusDate }: { ctx: Props; member: Member; self: boolean; focusDate?: string }) {
  const { board, saving, submit } = ctx;
  const requesting = ctx.panel.type === "request";
  const week = ctx.panel.type === "request" ? ctx.panel.week : self ? board.nextWeek : board.week;
  const rows = !self ? board.rows : week === board.currentWeek ? board.currentRows : board.nextRows ?? board.rows;
  const cap = !self ? board.capacity : week === board.currentWeek ? board.currentCapacity : board.nextCapacity;
  const [siteId, setSite] = useState<Profile["siteId"]>(member.siteId);
  const [shift, setShift] = useState(member.shift);
  const original = restDays(member);
  const [rest, setRest] = useState(original);
  const [reason, setReason] = useState("");
  const [wishes, setWishes] = useState(member.wishDates??[]);
  const changes = restChanges(original, rest);
  const changed = !!(changes.addDates.length || changes.removeDates.length);
  const preview = restPreview(board.balances, member, week, rest);
  const overdrawn = preview.some(entry => entry.bookableAfter < 0 && entry.bookableAfter < entry.available);
  const [days, setDays] = useState(member.days);
  const [allowChanges, setAllowChanges] = useState(member.source === "open" || (!original.length && member.source !== "admin"));
  const [showWeek, setShowWeek] = useState(self || !focusDate);
  const [expanded, expand] = useState(Object.keys(member.days).length > 0);
  const work=workOf(board,week);
  const trialRows = (dates:string[])=>rows.map(row=>row.id===member.id?{...row,siteId,shift,restDates:dates,days}:row);
  const issues = siteId?worseDays(rows,trialRows(rest),work,weekdays.map((_,i)=>offsetDate(week,i)).filter(date=>date>=firstEditable(board))):[];
  const choosing=self && !requesting;
  const pickDay = (date: string, blocked=false) => {
    if (choosing && blocked && !rest.includes(date)) {
      setWishes(current=>toggleRest(current,date));
      return;
    }
    setWishes(current=>current.filter(d=>d!==date));
    setRest(current => toggleRest(current, date));
    if (!self) setAllowChanges(false);
  };
  const slots = siteId ? restSlots(rows, member, siteId, cap, week) : [];
  const otherSite = member.siteId;
  const leaving = otherSite && siteId && siteId !== otherSite && cap[otherSite].leavingLimit < cap[otherSite].limit
    ? slots.find(slot => rows.filter(r => r.siteId === otherSite && r.id !== member.id && restDays(r).includes(slot.date)).length > cap[otherSite].leavingLimit)
    : undefined;
  const current = focusDate && (rest.includes(focusDate) ? "rest" : days[focusDate] || shift);
  const quickFull = slots.some(slot => slot.date === focusDate && slot.full);
  const updateDay = (day: string, value: Shift | "rest") => {
    if (value === "rest") { if (!rest.includes(day)) pickDay(day); return; }
    if (rest.includes(day)) pickDay(day);
    setDays({ ...days, [day]:value });
  };
  const fullSelection = slots.find(slot => rest.includes(slot.date) && slot.full);
  const ready = siteId && !leaving && (!requesting || changed) && !fullSelection && ((!self && !board.rotaStart) || !issues.length);
  const save = () => {
    if (!siteId || !ready) return;
    if (requesting) {
      submit({ action:"requestRest", week, expected:member.version, restDates:rest, reason:reason.trim() },
        "已提交休息日申请，待管理员审批");
      return;
    }
    const common = { week, siteId, shift, restDates:rest, expected:member.version };
    submit(self ? { ...common, action:"choose",wishDates:wishes } :
      { ...common, action:"assign", personId:member.id, days, allowChanges },
      self ? wishes.length?"已保存，想休日期仍按原班次上班":"下周班次与休息日已保存" : "已调整" + member.name + "的排班", siteId);
  };
  return <>
    <DialogHeader>
      <DialogTitle>{requesting ? "申请调整休息日" : self ? "我的下周排班" : "调整排班 · " + member.name}</DialogTitle>
      <DialogDescription>{weekRange(week)}{requesting && siteId && " · " + siteNames[siteId] + " · 审批通过后生效"}</DialogDescription>
    </DialogHeader>
    <div className="rs-form-scroll rs-fields">
      {!self && focusDate && siteId && <div className="rs-quick">
        <fieldset>
          <legend>{siteNames[siteId]} · {displayDay(focusDate)}</legend>
          <div className="rs-tabs">
            {(["early", "late", "rest"] as const).map(value =>
              <button key={value} disabled={value === "rest" && quickFull}
                aria-pressed={current === value} onClick={() => updateDay(focusDate, value)}>
                {value === "rest" && quickFull ? "休息已满" : shiftNames[value]}
              </button>)}
          </div>
        </fieldset>
        {changed && <p role="status">调整后该周{rest.length ? "休息 " + rest.map(shortDate).join("、") : "不休息"}</p>}
        <button className="rs-detail-toggle" aria-expanded={showWeek} onClick={() => setShowWeek(!showWeek)}>
          调整整周场地、班次和休息日<ChevronRight className={showWeek ? "rotate-90" : ""} />
        </button>
      </div>}
      {showWeek && <>{!requesting && <div className="rs-matching">
        <fieldset><legend>工作场地</legend>
          <div className="rs-tabs">{(["nanjing", "jiangyin"] as const).map(id =>
            <button key={id} aria-pressed={siteId === id} onClick={() => setSite(id)}>{siteNames[id]}</button>)}</div>
        </fieldset>
        <fieldset><legend>常规班次</legend>
          <div className="rs-tabs">{(["early", "late"] as const).map(value =>
            <button key={value} aria-pressed={shift === value} onClick={() => setShift(value)}>{shiftNames[value]}</button>)}</div>
        </fieldset>
      </div>}
      {!siteId ? <div className="rs-empty">请先选择场地，查看可休日期</div> : <>
        {leaving && <div className="rs-error">调离后原场地 {shortDate(leaving.date)} 的休息人数会超出名额，请先协调排班。</div>}
        {fullSelection && <div className="rs-error">{displayDay(fullSelection.date)} 在该场地已满，请取消选择或更换场地。</div>}
        <div>
          <div className="rs-field-head"><strong>休息日可多选 · 已选 {rest.length} 天</strong>
            <span>{siteNames[siteId]}每天最多 {slots[0].limit} 人休息</span></div>
          <div className="rs-options" role="group" aria-label="休息日">
            {slots.map(({ weekday, date, others, full, limit }) => {
              const selected = rest.includes(date);
              const past = date < firstEditable(board);
              const blockedBy=!past && !selected && (self || !!board.rotaStart) && worseDays(rows,trialRows([...rest,date]),work,[date])
                .find(issue=>issue.siteId===siteId);
              const blocked=full||!!blockedBy;
              const wish=choosing && wishes.includes(date);
              const changeLabel = changes.addDates.includes(date) ? "改为休息" : changes.removeDates.includes(date) ? "改为上班" : "";
              return <button key={date} className="rs-option" data-focused={focusDate === date} disabled={past || (!choosing && blocked && !selected)} data-wish={wish} aria-pressed={selected||wish} onClick={() => pickDay(date,blocked)}>
                <b>{weekday} <span>{shortDate(date)}</span></b>
                <span>{others.length ? others.map(person => person.name).join("、") + "已选" : "暂无其他人选休"}</span>
                <span>{past ? (selected ? "已休" : "已过") : wish ? (blocked?"想休 · 待协调":"可落实 · 点选") : blocked ? ((full?"已满":blockedBy&&blockedBy.message)+(choosing?" · 记想休":"")) : requesting && changeLabel ? changeLabel : selected ? <>已选<Check /></> : "余 " + (limit - others.length) + " 人"}</span>
              </button>;
            })}
          </div>
        </div>
        {requesting ? <label>申请说明（选填）
          <textarea rows={2} maxLength={300} placeholder="说明为什么要调整休息日" value={reason} onChange={e=>setReason(e.target.value)} />
        </label> : self ? <p className="rs-explainer">周六 12:00 前可调整。想休不扣假，等协商后再落实。{board.rotaStart?"手动取消的休息日不会自动补排。":"完全未选将自动排休。"}</p>
          : !rest.length && <p className="rs-explainer">保存后该周不休息，系统不会再补排。</p>}
        {!self && <div>
          <button className="rs-detail-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            逐日调整早晚班<ChevronRight className={expanded ? "rotate-90" : ""} />
          </button>
          {expanded && <div className="rs-exceptions">
            {weekdays.map((day, i) => {
              const date = offsetDate(week, i);
              return <label key={date} data-selected={date === focusDate}>
                <span>{day} {shortDate(date)}</span>
                {rest.includes(date) ? <span className="rs-shift" data-shift="rest">休息</span> :
                  <select aria-label={displayDay(date) + " 班次"} disabled={date < firstEditable(board)} value={days[date] ?? ""} onChange={e => {
                    const changed = { ...days };
                    if (e.target.value) changed[date] = e.target.value as Shift;
                    else delete changed[date];
                    setDays(changed);
                  }}><option value="">随常规 · {shiftNames[shift]}</option>
                    <option value="early">早班</option><option value="late">晚班</option></select>}
              </label>;
            })}
          </div>}
        </div>}
      </>}
      </>}
        {!self && week > board.currentWeek && !(week === board.nextWeek && board.nextClosed) && <label className="rs-checkbox">
          <input type="checkbox" checked={allowChanges} onChange={e => setAllowChanges(e.target.checked)} />
          允许员工在选休截止前自行调整
        </label>}
    </div>
    {choosing && wishes.length>0 && changes.removeDates.length>changes.addDates.length &&
      <div className="rs-preview" role="status">想休仍需上班，保存后已排休息将减少 {changes.removeDates.length-changes.addDates.length} 天。</div>}
    {issues.length>0 && <div role="alert" className="rs-error">{explainIssue(issues[0])}
      {issues.length>1 && "，共 "+issues.length+" 处需协调"}。{self || board.rotaStart?"请换一天或先协调人员。":"保存后看板会提示缺口，请确认已协调。"}</div>}
    {siteId && preview.length > 0 && <div className="rs-preview" role="status">
      {preview.map(month => <span key={month.month} data-low={month.bookableAfter < 0}>
        {Number(month.month.slice(5))} 月{month.projected ? "预计" : ""}排后余额 <b>{signedDays(month.bookableAfter)} 天</b>
      </span>)}
      {overdrawn && <strong>负数结转下月，仍按 6 天排休</strong>}
    </div>}
    <Actions ctx={ctx}><Save busy={saving} disabled={!ready} onClick={save}>{requesting ? "提交申请" : self ? "确认下周排班" : issues.length?"已知缺口，保存排班":"保存排班"}</Save></Actions>
  </>;
}

export function ScheduleEditor(ctx: Props) {
  const { panel, board, saving, edit } = ctx;
  const person = panel.type === "request" && panel.week === board.currentWeek ? board.currentRows.find(row => row.id === board.me)
    : panel.type === "choose" || panel.type === "request" ? (board.nextRows ?? board.rows).find(row => row.id === board.me)
    : panel.type === "assign" ? board.rows.find(row => row.id === panel.personId) : undefined;
  return <Dialog open onOpenChange={value => { if (!value && !saving) edit(null); }}>
    <DialogContent className="rs-editor" data-editor={panel.type} aria-busy={saving} onPointerDownOutside={event => {
      if (panel.type !== "day") event.preventDefault();
    }}>
      <RestManagement ctx={ctx} />
      {panel.type==="needs" && <NeedEditor ctx={ctx} date={panel.date}/>}
      {panel.type === "defaults" && <Prefs ctx={ctx} />}
      {person && <RosterEditor ctx={ctx} member={person} key={panel.type} self={panel.type !== "assign"} focusDate={"date" in panel ? panel.date : undefined} />}
      {panel.type === "day" && <DayDetails ctx={ctx} date={panel.date} />}
      {panel.type === "plan" && <PlanEditor ctx={ctx} date={panel.date} plan={panel.plan} />}
    </DialogContent>
  </Dialog>;
}
