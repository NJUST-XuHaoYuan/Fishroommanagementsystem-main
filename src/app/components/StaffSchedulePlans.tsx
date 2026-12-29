import { useEffect, useState } from "react";
import { PencilLine, Plus, Trash2, Truck } from "lucide-react";
import { authJsonHeaders } from "../utils/authSession";
import { dayRoster, displayDay, firstEditable, monday, planNames, shiftNames, shiftOn, siteNames,
  type Member, type Plan, type PlanKind, type Schedule, type Shift } from "../utils/staffSchedule";
import { availableForPlan, dayStaffing, workOf } from "../utils/rosterCoordination";
import { Button } from "./ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Actions, Save, type EditorProps as Props } from "./StaffScheduleForm";

export function DayDetails({ctx,date}:{ctx:Props;date:string}) {
  const {board,site,edit}=ctx;
  const forecast=board.forecast.find(f=>f.siteId===site&&f.date===date);
  const rows=dayRoster(board,date).rows;
  const day=dayStaffing(rows,workOf(board,board.week),site,date);
  const people=rows.filter(r=>r.siteId===site);
  const rest=people.filter(row=>shiftOn(row,date)==="rest");
  const signals=people.filter(r=>r.wishDates?.includes(date)||r.flexDates?.includes(date));
  const editable=board.admin && date>=firstEditable(board);
  const assign=(member:Member)=>edit({type:"assign",personId:member.id,date});
  return <>
    <DialogHeader><DialogTitle>{siteNames[site]} · {displayDay(date)}</DialogTitle>
      <DialogDescription>当天工作与分工{day.need?.custom?" · 当天单独设置人手":day.need?" · 使用常规人手":" · 未设置常规人手"}</DialogDescription></DialogHeader>
    <div className="rs-form-scroll rs-fields">
      <div>
        <dl className="rs-detail-list">{(["early","late","rest"] as const).map(shift=>{
          const members=shift==="rest"?rest:day[shift];
          const min=shift!=="rest"?day.need?.[shift]:undefined;
          return <div key={shift}><dt>{shiftNames[shift]} · {members.length}{min!=null?" / "+min:""} 人</dt>
            <dd>{members.length?members.map(r=>r.name).join("、"):"—"}
            {shift!=="rest" && day.short[shift]>0 && <b className="rs-short">　缺 {day.short[shift]} 人</b>}</dd>
          </div>;
        })}</dl>
        {editable && <button className="rs-link" onClick={()=>edit({type:"needs",date})}><PencilLine/>设置当天人手</button>}
      </div>
      {signals.length>0 && date>=firstEditable(board) && <div className="rs-signals">
        <strong>协商意愿</strong>
        {signals.map(r=><div key={r.id}><span>{r.name}　{shiftNames[shiftOn(r,date)]}</span>
          <b>{r.wishDates?.includes(date)?"想休":"可调整"}</b>
          {editable && <button className="rs-link" onClick={()=>assign(r)}>调整排班</button>}</div>)}
        <small>意愿不改变班次。请先与本人确认，再调整排班。</small>
      </div>}
      <div className="rs-forecast"><Truck />预期发货 <b>{forecast?.orders??0} 单 · {forecast?.fish??0} 条鱼</b><small>按打包场地统计，不含自提</small></div>
      {day.plans.map(plan=><div className="rs-detail-plan" key={plan.id}>
        <span data-kind={plan.kind}>{planNames[plan.kind]}</span>
        <div>{plan.note}
          {(plan.shift||plan.assignees?.length)?<p>{plan.shift?shiftNames[plan.shift]:"当天"} · {plan.assignees?.map(p=>p.name).join("、")||"未指定人员"}</p>:null}
          {day.missing.filter(p=>p.planId===plan.id).map(p=><p key={p.id} className="rs-short">{p.name} 当前不在该班次，请交接</p>)}
        </div>
        {editable && <button aria-label={"编辑"+planNames[plan.kind]+"计划"} onClick={()=>edit({type:"plan",date,plan})}><PencilLine />编辑</button>}
      </div>)}
      {!day.plans.length && <p className="rs-empty">当天暂无其他计划</p>}
    </div>
    {editable && <Button onClick={()=>edit({type:"plan",date})}><Plus />添加当日计划</Button>}
  </>;
}

// Only fetch a new weekly roster when a date picker leaves the current week.
function usePlanWeek(board:Schedule,date:string) {
  const target=/^20\d\d-\d\d-\d\d$/.test(date) && date>=firstEditable(board) ? monday(date) : "";
  const [remote,setRemote]=useState<Schedule>();
  const [error,setError]=useState("");
  useEffect(()=>{
    setError("");
    if (!target || target===board.week) return;
    const controller=new AbortController();
    const job=window.setTimeout(async()=>{
      try {
        const response=await fetch("/api/schedule?week="+target,{headers:authJsonHeaders(),cache:"no-store",signal:controller.signal});
        const data=await response.json();
        if (!response.ok || !data.ok || !data.admin || data.me!==board.me || data.week!==target) throw Error("schedule");
        if (!controller.signal.aborted) setRemote(data);
      } catch {
        if (!controller.signal.aborted) setError("该周排班未能加载，请重选日期或刷新核对。");
      }
    },200);
    return ()=>{window.clearTimeout(job);controller.abort();};
  },[board.me,board.week,target]);
  return {source:board.week===target?board:remote?.week===target?remote:undefined,error};
}

export function PlanEditor({ctx,date:initial,plan}:{ctx:Props;date:string;plan?:Plan}) {
  const {board,site,saving,submit}=ctx;
  const [date,setDate]=useState(initial);
  const [kind,setKind]=useState<PlanKind>(plan?.kind??"arrival");
  const [note,setNote]=useState(plan?.note??"");
  const [removing,setRemoving]=useState(false);
  const [shift,setShift]=useState<Shift|"">(plan?.shift??"");
  const [ids,setIds]=useState(plan?.assignees?.map(person=>person.id)??[]);
  const [numbers,setNumbers]=useState<{early:string;late:string}|null>(null);
  const {source,error}=usePlanWeek(board,date);
  const forecast=source?.forecast.find(row=>row.siteId===site&&row.date===date);
  const need=source && workOf(source,source.week).needs.find(n=>n.siteId===site&&n.date===date);
  const on=source?.rows.filter(p=>availableForPlan(p,site,date,shift))??[];
  const missing=ids.filter(id=>!on.some(p=>p.id===id));
  const toggle=(id:string)=>setIds(values=>values.includes(id)?values.filter(x=>x!==id):[...values,id]);
  const submitPlan=(remove:boolean)=>{
    if (!source) return;
    const base={siteId:site,date,week:monday(date),planId:plan?.id??"",expected:plan?.version??""};
    const demand=numbers?{expected:need?.version??"",early:numbers.early===""?null:Number(numbers.early),late:numbers.late===""?null:Number(numbers.late)}:undefined;
    submit(remove?{...base,action:"removePlan"}:{...base,action:"savePlan",kind,note:note.trim(),assigneeIds:ids,shift,demand},
      remove?"已删除计划":demand?"计划与当日人手已保存":"计划已保存",site);
  };
  return <>
    <DialogHeader><DialogTitle>{siteNames[site]} · {plan?"修改计划":"添加计划"}</DialogTitle>
      <DialogDescription>可指定当班员工负责，也可只写工作安排。</DialogDescription></DialogHeader>
    <div className="rs-form-scroll rs-fields">
      <div className="rs-matching">
        <label>计划日期<input type="date" aria-label="计划日期" disabled={!!plan} value={date}
          min={firstEditable(board)} max="2099-12-31" onChange={e=>{setDate(e.target.value);setIds([]);setNumbers(null);}}/></label>
        <label>班次<select aria-label="计划班次" value={shift} onChange={e=>setShift(e.target.value as Shift|"")}>
          <option value="">不限班次</option><option value="early">早班</option><option value="late">晚班</option>
        </select></label>
      </div>
      <fieldset><legend>计划类型</legend>
        <div className="rs-tabs">{(Object.keys(planNames) as PlanKind[]).map(k=>
          <button key={k} aria-pressed={kind===k} onClick={()=>setKind(k)}>{planNames[k]}</button>)}</div>
      </fieldset>
      {kind==="shipping" && <div className="rs-forecast"><Truck />
        {source && <b>{forecast?.orders??0} 单 · {forecast?.fish??0} 条鱼</b>}
        <span>数量随订单自动更新，只需填写发货安排。</span></div>}
      <label>计划内容<textarea aria-label="计划内容" rows={3} value={note} maxLength={300}
        placeholder={kind==="arrival"?"填写到货时间、批次和接货安排":kind==="shipping"?"填写打包时间、物流或人员安排":"填写维护区域、事项和分工"}
        onChange={e=>setNote(e.target.value)}/></label>
      {error && <p className="rs-error">{error}</p>}
      <fieldset><legend>负责员工（可多选）</legend>
        <div className="rs-assignees">
          {on.map(p=><button key={p.id} aria-pressed={ids.includes(p.id)} onClick={()=>toggle(p.id)}>
            {p.name} <small>{shiftNames[shiftOn(p,date)]}</small></button>)}
          {source && missing.map(id=><button key={id} className="rs-short" onClick={()=>toggle(id)}>
            {plan?.assignees?.find(p=>p.id===id)?.name??source.rows.find(r=>r.id===id)?.name??"原负责人"} 不在班 · 点击移除</button>)}
          {!on.length && <span className="rs-explainer">{source?"该班次暂无人员":date>=firstEditable(board)?"正在核对班次…":"请选择有效日期"}</span>}
        </div>
      </fieldset>
      {source && <>
        <label className="rs-checkbox"><input type="checkbox" checked={!!numbers}
          onChange={e=>setNumbers(e.target.checked?{early:String(need?.early??""),late:String(need?.late??"")}:null)}/>
          同时设置当天人手　<span className="rs-explainer">早班 {need?.early??"—"} 人 · 晚班 {need?.late??"—"} 人</span>
        </label>
        {numbers && <div className="rs-matching">
          {(["early","late"] as const).map(key=><label key={key}>{shiftNames[key]}需要总人数
            <input type="text" inputMode="numeric" placeholder={board.rotaStart?"至少 1 人":"未设置"} value={numbers[key]} onChange={e=>{
              if (/^\d{0,3}$/.test(e.target.value)) setNumbers({...numbers,[key]:e.target.value});
            }}/></label>)}
        </div>}
      </>}
      {board.rotaStart && numbers && <span className="rs-explainer">早晚班各至少 1 人，留空按 1 人计算。</span>}
      {plan && (removing?<div className="rs-error">删除计划？当天人手设置会保留。
        <Button variant="outline" onClick={()=>setRemoving(false)}>保留</Button>
        <Button variant="destructive" disabled={saving} onClick={()=>submitPlan(true)}>确认删除</Button></div>:
        <button className="rs-delete" onClick={()=>setRemoving(true)}><Trash2 />删除计划</button>)}
    </div>
    <Actions ctx={ctx}><Save busy={saving} disabled={!note.trim()||!source||date<firstEditable(board)||date>"2099-12-31"||removing||missing.length>0||
        (!!board.rotaStart && !!numbers && Object.values(numbers).some(raw=>raw!=="" && Number(raw)===0))}
      onClick={()=>submitPlan(false)}>保存计划</Save></Actions>
  </>;
}
