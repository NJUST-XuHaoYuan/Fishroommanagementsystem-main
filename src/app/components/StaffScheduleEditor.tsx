import { useState } from "react";
import { Check, ChevronRight, PencilLine, Plus, Trash2, Truck } from "lucide-react";
import {
  displayDay, monday, offsetDate, planNames, restChanges, restDays, restPreview, restSlots, toggleRest, shiftNames, shiftOn, shortDate,
  siteNames, weekdays, weekRange, type Member, type Plan, type PlanKind, type Profile,
  type Shift,
} from "../utils/staffSchedule";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Actions, Save, type EditorProps as Props } from "./StaffScheduleForm";
import { RestManagement } from "./StaffScheduleRest";

function Prefs({ ctx }: { ctx: Props }) {
  const original = ctx.board.profiles ?? [];
  const [people, setPeople] = useState(original);
  const [filter, setFilter] = useState("");
  const changes = people.flatMap(({ id, shift, siteId }, index) =>
    shift === original[index].shift && siteId === original[index].siteId ? [] : [{ id, siteId, shift }]);
  const update = (id: string, patch: Partial<Profile>) => setPeople(current =>
    current.map(row => row.id === id ? { ...row, ...patch } : row));
  return <>
    <DialogHeader><DialogTitle>默认排班</DialogTitle>
      <DialogDescription>用于本周和以后尚未指定的排班。员工已选和管理员单独排定的周次会保留。</DialogDescription>
    </DialogHeader>
    <div className="rs-default-header">
      <input type="search" value={filter} placeholder="搜索姓名" aria-label="搜索姓名" onChange={e => setFilter(e.target.value)} />
      <span>待分配 {people.filter(person => !person.siteId).length} 人</span>
    </div>
    <div className="rs-form-scroll">
      <div className="rs-pref-line rs-pref-label"><span>姓名</span><span>默认场地</span><span>默认班次</span></div>
      {people.filter(row => row.name.toLowerCase().includes(filter.trim().toLowerCase())).map(row =>
        <div className="rs-pref-line" key={row.id} data-modified={changes.some(change => change.id === row.id)}>
          <b>{row.name}</b>
          <select aria-label={row.name + " 默认场地"} value={row.siteId} onChange={e => update(row.id, { siteId: e.target.value as Profile["siteId"] })}>
            <option value="">待分配</option><option value="nanjing">南京</option><option value="jiangyin">江阴</option>
          </select>
          <select aria-label={row.name + " 默认班次"} value={row.shift} onChange={e => update(row.id, { shift: e.target.value as Shift })}>
            <option value="early">早班</option><option value="late">晚班</option>
          </select>
        </div>)}
      {!people.some(row => row.name.toLowerCase().includes(filter.trim().toLowerCase())) && <p className="rs-empty">没有匹配的员工</p>}
    </div>
    <Actions ctx={ctx}><Save busy={ctx.saving} disabled={!changes.length} onClick={() => ctx.submit({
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
  const changes = restChanges(original, rest);
  const changed = !!(changes.addDates.length || changes.removeDates.length);
  const preview = restPreview(board.balances, member, week, rest);
  const overdrawn = preview.some(entry => entry.after < 0 && entry.after < entry.remaining);
  const [days, setDays] = useState(member.days);
  const [allowChanges, setAllowChanges] = useState(member.source === "open" || (!original.length && member.source !== "admin"));
  const [showWeek, setShowWeek] = useState(self || !focusDate);
  const [expanded, expand] = useState(Object.keys(member.days).length > 0);
  const pickDay = (date: string) => {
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
  const ready = siteId && !leaving && !overdrawn && (!requesting || changed) && !fullSelection;
  const save = () => {
    if (!siteId || !ready) return;
    if (requesting) {
      submit({ action:"requestRest", week, expected:member.version, restDates:rest, reason:reason.trim() },
        "已提交休息日申请，待管理员审批");
      return;
    }
    const common = { week, siteId, shift, restDates:rest, expected:member.version };
    submit(self ? { ...common, action:"choose" } :
      { ...common, action:"assign", personId:member.id, days, allowChanges },
      self ? "下周班次与休息日已保存" : "已调整" + member.name + "的排班", siteId);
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
              const past = date < board.today;
              const changeLabel = changes.addDates.includes(date) ? "改为休息" : changes.removeDates.includes(date) ? "改为上班" : "";
              return <button key={date} className="rs-option" data-focused={focusDate === date} disabled={past || (full && !selected)} aria-pressed={selected} onClick={() => pickDay(date)}>
                <b>{weekday} <span>{shortDate(date)}</span></b>
                <span>{others.length ? others.map(person => person.name).join("、") + "已选" : "暂无其他人选休"}</span>
                <span>{past ? (selected ? "已休" : "已过") : full ? "已满" : requesting && changeLabel ? changeLabel : selected ? <>已选<Check /></> : "余 " + (limit - others.length) + " 人"}</span>
              </button>;
            })}
          </div>
        </div>
        {requesting ? <label>申请说明（选填）
          <textarea rows={2} maxLength={300} placeholder="说明为什么要调整休息日" value={reason} onChange={e=>setReason(e.target.value)} />
        </label> : self ? <p className="rs-explainer">本周六 12:00 前可多次调整。未选休时，系统按本月剩余额度和剩余周数平均排休。</p>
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
                  <select aria-label={displayDay(date) + " 班次"} disabled={date < board.today} value={days[date] ?? ""} onChange={e => {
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
    {siteId && preview.length > 0 && <div className="rs-preview" role="status">
      {preview.map(month => <span key={month.month} data-low={month.after < 0}>
        {Number(month.month.slice(5))} 月{month.projected ? "预计" : ""}剩余 <b>{month.after} 天</b>
      </span>)}
      {overdrawn && <strong>休息额度不足</strong>}
    </div>}
    <Actions ctx={ctx}><Save busy={saving} disabled={!ready} onClick={save}>{requesting ? "提交申请" : self ? "确认下周排班" : "保存排班"}</Save></Actions>
  </>;
}

function DayDetails({ ctx, date }: { ctx: Props; date: string }) {
  const { board, site, edit } = ctx;
  const forecast = board.forecast.find(f => f.siteId === site && f.date === date);
  const plans = board.plans.filter(plan => plan.siteId === site && plan.date === date);
  const shifts = (["early","late","rest"] as const).map(value => ({
    label: shiftNames[value],
    names: board.rows.filter(person => person.siteId === site && shiftOn(person,date) === value).map(row => row.name),
  }));
  const editable = board.admin && date >= board.today;
  return <>
    <DialogHeader><DialogTitle>{siteNames[site]} · {displayDay(date)}</DialogTitle>
      <DialogDescription>当日排班与计划</DialogDescription></DialogHeader>
    <div className="rs-form-scroll rs-fields">
      <dl className="rs-detail-list">{shifts.map(item =>
        <div key={item.label}><dt>{item.label} · {item.names.length} 人</dt>
          <dd>{item.names.join("、") || "—"}</dd></div>)}</dl>
      <div className="rs-forecast"><Truck />预期发货 <b>{forecast?.fish ?? 0} 条鱼 · {forecast?.orders ?? 0} 单</b><small>系统统计</small></div>
      {plans.map(plan => <div className="rs-detail-plan" key={plan.id}>
        <span data-kind={plan.kind}>{planNames[plan.kind]}</span>
        <div>{plan.note}</div>
        {editable && <button aria-label={"编辑" + planNames[plan.kind] + "计划"} onClick={() => edit({ type:"plan", date, plan })}><PencilLine />编辑</button>}
      </div>)}
      {!plans.length && <p className="rs-empty">当天暂无其他计划</p>}
    </div>
    {editable && <Button onClick={() => edit({ type:"plan", date })}><Plus />添加当日计划</Button>}
  </>;
}

function PlanEditor({ ctx, date: initial, plan }: { ctx:Props; date:string; plan?:Plan }) {
  const { board, site, saving, submit } = ctx;
  const [date, setDate] = useState(initial);
  const [kind, setKind] = useState<PlanKind>(plan?.kind ?? "arrival");
  const [note, setNote] = useState(plan?.note ?? "");
  const [removing, setRemoving] = useState(false);
  const forecast = board.forecast.find(row => row.siteId === site && row.date === date);
  const submitPlan = (remove: boolean) => {
    const base = { siteId:site, date, week:monday(date), planId:plan?.id ?? "", expected:plan?.version ?? "" };
    submit(remove ? { ...base, action:"removePlan" } : { ...base, action:"savePlan", kind, note: note.trim() },
      remove ? "已删除计划" : "计划已保存", site);
  };
  return <>
    <DialogHeader><DialogTitle>{siteNames[site]} · {plan ? "修改计划" : "添加计划"}</DialogTitle>
      <DialogDescription>保存后，所有员工都能在该场地的看板上查看。</DialogDescription></DialogHeader>
    <div className="rs-form-scroll rs-fields">
      <label>计划日期<input type="date" aria-label="计划日期" disabled={!!plan} value={date}
        min={board.today} max="2099-12-31" onChange={e => setDate(e.target.value)} /></label>
      <fieldset><legend>计划类型</legend>
        <div className="rs-tabs">{(Object.keys(planNames) as PlanKind[]).map(k =>
          <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{planNames[k]}</button>)}</div>
      </fieldset>
      {kind === "shipping" && <div className="rs-forecast"><Truck />
        {board.dates.includes(date) && <b>{forecast?.fish ?? 0} 条鱼 · {forecast?.orders ?? 0} 单</b>}
        <span>数量随订单自动更新，只需填写发货安排。</span></div>}
      <label>计划内容<textarea aria-label="计划内容" rows={4} value={note} maxLength={300}
        placeholder={kind === "arrival" ? "填写到货时间、批次和接货安排" : kind === "shipping" ? "填写打包时间、物流或人员安排" : "填写维护区域、事项和分工"}
        onChange={e => setNote(e.target.value)} /></label>
      {plan && (removing ? <div className="rs-error">确认删除这条计划？
        <Button variant="outline" onClick={() => setRemoving(false)}>保留</Button>
        <Button variant="destructive" disabled={saving} onClick={() => submitPlan(true)}>确认删除</Button></div> :
        <button className="rs-delete" onClick={() => setRemoving(true)}><Trash2 />删除计划</button>)}
    </div>
    <Actions ctx={ctx}><Save busy={saving}
      disabled={!note.trim() || !date || date < board.today || date > "2099-12-31" || removing}
      onClick={() => submitPlan(false)}>保存计划</Save></Actions>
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
      {panel.type === "defaults" && <Prefs ctx={ctx} />}
      {person && <RosterEditor ctx={ctx} member={person} key={panel.type} self={panel.type !== "assign"} focusDate={"date" in panel ? panel.date : undefined} />}
      {panel.type === "day" && <DayDetails ctx={ctx} date={panel.date} />}
      {panel.type === "plan" && <PlanEditor ctx={ctx} date={panel.date} plan={panel.plan} />}
    </DialogContent>
  </Dialog>;
}
