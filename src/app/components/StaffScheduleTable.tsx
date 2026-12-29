import { useEffect,useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Plus, Truck } from "lucide-react";
import { dayRoster, displayDay, firstEditable, planNames, restDays, shiftNames, shiftOn, shortDate, siteMembers, siteNames,
  weekdays, weekRange, type Member,type Panel,type Schedule,type SiteId } from "../utils/staffSchedule";
import { dayStaffing, unstaffedWork, workOf, type DayStaffing } from "../utils/rosterCoordination";
import { TrialCell, type TrialEdit } from "./StaffScheduleCoordination";

type BoardProps = { board:Schedule;site:SiteId;edit:(next:Panel)=>void;active?:TrialEdit;saving:boolean;
  pick:(week:Schedule,row:Member,date:string)=>void };

function PlanLine({day,board,site,edit,date,active}:BoardProps & {day:DayStaffing;date:string}) {
  const estimate=board.forecast.find(f=>f.siteId===site && f.date===date);
  const notes=day.plans;
  const unmanned=date>=firstEditable(board) && unstaffedWork(day,!!estimate);
  const editable=board.admin && date>=firstEditable(board);
  return <button type="button" className="rs-plan-line" onClick={()=>edit({type:"day",date})}
    disabled={!!active} aria-label={displayDay(date)+" 计划详情"+(editable?"与新增计划":"")}>
    <span className="rs-shipping">
      <Truck aria-hidden="true" />
      {estimate ? <b>预期发货 {estimate.orders} 单 · {estimate.fish} 条</b> : <span>暂无待发货</span>}
      {editable ? <Plus className="rs-plan-affordance" /> : <ChevronRight className="rs-plan-affordance" />}
    </span>
    {notes.slice(0,2).map(plan=>{
      const task=(plan.shift?shiftNames[plan.shift]+" ":"")+
        (plan.assignees?.length?plan.assignees.map(p=>p.name).join("、")+" · ":"")+plan.note;
      return <span key={plan.id} className="rs-note">
        <span data-kind={plan.kind}>{planNames[plan.kind]}</span>
        <span title={task}>{task}</span>
      </span>;
    })}
    {notes.length>2 && <span className="rs-more">另有 {notes.length-2} 项计划</span>}
    {unmanned && <span className="rs-short">{unmanned}</span>}
    {day.missing.length>0 && <span className="rs-short">{[...new Set(day.missing.map(p=>p.name))].join("、")} 需交接</span>}
  </button>;
}

function ShiftCell({row,board,pick,date,active,saving,edit}:BoardProps & {row:Member;date:string}) {
  const mine=row.id===board.me;
  const self=mine && date>=firstEditable(board) && [board.currentWeek,board.nextWeek].includes(board.week);
  const admin=board.admin && date>=firstEditable(board);
  if (active && active.board.week===board.week && self) return <TrialCell active={active} date={date} busy={saving} />;
  const shift=shiftOn(row,date);
  const signal=date<firstEditable(board)?"":row.wishDates?.includes(date)?"想休":row.flexDates?.includes(date)?"可调整":"";
  // The request itself is only returned to the applicant and administrators.
  const request=board.applications.find(r=>r.status==="pending" && r.week===board.week && r.personId===row.id);
  const pending=request?.addDates.includes(date)?"拟休 · 待审":request?.removeDates.includes(date)?"拟上班 · 待审":"";
  const label=row.name+" "+displayDay(date)+" "+shiftNames[shift]+" "+(pending||signal);
  const pill=<><span className="rs-shift" data-shift={shift}>{shiftNames[shift]}</span>
    {(pending||signal) && <small className="rs-intent" data-wish={!!pending||signal==="想休"}>{pending||signal}</small>}</>;
  return <td data-mine={mine}>
    {!active && (admin||self)?<button type="button" aria-label={"调整 "+label} className="rs-cell" onClick={()=>pending?edit({type:"applications"}):pick(board,row,date)}>
      {pill}</button>:<span className="rs-cell" title={label}>{pill}</span>}
  </td>;
}

function Counts({day,before,date,site,edit,active}:{day:DayStaffing;before:DayStaffing;date:string;site:SiteId;edit:BoardProps["edit"];active?:TrialEdit}) {
  return <>{(["early","late"] as const).map(shift=>{
    const after=day[shift].length;
    const needed=day.need?.[shift];
    const old=before[shift].length;
    const delta=after!==old;
    return <td key={shift} className="rs-on-duty" data-shift={shift}>
      <button type="button" onClick={()=>edit({type:"day",date})} disabled={!!active} data-short={!!day.short[shift]}
        title={siteNames[site]+" · "+shiftNames[shift]+" · "+(day[shift].map(p=>p.name).join("、")||"无人排班")}
        aria-label={displayDay(date)+" "+shiftNames[shift]+after+" 人，"+(needed==null?"需求未设":"需要 "+needed+" 人")}>
        <span>{delta && <small>{old} → </small>}<b>{after}</b> / {needed??"—"}</span>
        {day.short[shift]>0?<small>缺 {day.short[shift]} 人</small>:delta?<small>试调后</small>:null}
      </button>
    </td>;
  })}</>;
}

const fixed=109+250+80*2;
const cellWidth=68;

export function ScheduleTable(props:BoardProps & {
  weeks:Schedule[];columns:Member[];grid:RefObject<HTMLDivElement>;
}) {
  const {board,site,edit,weeks,columns,grid:ref,active}=props;
  const people=siteMembers(board.rows,site,board.me);
  const capacity=board.capacity[site].limit;
  const pending=board.plannedThrough ? [] : people.filter(row=>!restDays(row).length && !row.restChosen &&
    (board.week!==board.nextWeek || board.nextClosed || !row.wishDates?.length));
  const canAssign=board.admin && board.week>=board.currentWeek;
  const [showPending,togglePending]=useState("");
  const showFor=board.week+site;
  const [scroll,setScroll]=useState({left:false,right:false});
  const overflow=scroll.left||scroll.right;
  useEffect(()=>{
    const node=ref.current;
    if (!node) return;
    const measure=()=>{
      const left=node.scrollLeft>2;
      const right=node.scrollLeft+node.clientWidth+2<node.scrollWidth;
      setScroll(old=>old.left===left && old.right===right?old:{left,right});
    };
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    measure();
    node.addEventListener("scroll",measure,{passive:true});
    return ()=>{ observer.disconnect(); node.removeEventListener("scroll",measure); };
  },[columns.length,ref]);
  const moveColumns=(sign:number)=>{
    const node=ref.current;
    if (!node) return;
    const page=Math.max(1,Math.floor((node.clientWidth-fixed)/cellWidth)-1);
    node.scrollBy({left:sign*page*cellWidth,behavior:"instant"});
  };
  const openWeek=board.week===board.nextWeek && !board.nextClosed;
  return <div className="rs-sheet" data-trial={!!active}>
    <div className="rs-meta"><span>
      <strong>{siteNames[site]} · {people.length} 人</strong>
      {!people.length && (canAssign?<button className="rs-set-place" onClick={()=>edit({type:"defaults"})}>设置默认场地</button>:
        <span>{board.week<board.currentWeek?"该周暂无排班记录":"本周尚未分配人员"}</span>)}
      {active && <span>{weekRange(board.week)}</span>}
      {capacity>0 && <span>每天最多 {capacity} 人休息</span>}
      {!active && pending.length>0 && board.week>=board.currentWeek &&
        <button className="rs-set-place" aria-expanded={showPending===showFor} onClick={()=>togglePending(showPending===showFor?"":showFor)}>
          {pending.length} 人{openWeek?"未选休":"未排休"} · {showPending===showFor?"收起":"查看"}
        </button>}
      {board.rotaStart && !active && <span>{board.today<board.rotaStart ? board.rotaStart+" 起 · " : ""}每月排休 6 天 · 已排至 {board.plannedThrough}</span>}
      {board.week>=board.currentWeek && <span>早晚班显示在岗 / 需要</span>}
    </span>
    {overflow && <span className="rs-columns">
      <button type="button" aria-label="向左查看更多员工" disabled={!scroll.left} onClick={()=>moveColumns(-1)}><ChevronLeft /></button>
      <button type="button" aria-label="向右查看更多员工" disabled={!scroll.right} onClick={()=>moveColumns(1)}><ChevronRight /></button>
    </span>}
    </div>
    {!active && showPending===showFor && pending.length>0 && <div className="rs-pending-names rs-unselected">
      {pending.map(row=>canAssign?<button key={row.id} onClick={()=>edit({type:"assign",personId:row.id})}>{row.name}<Plus /></button>:
        <span key={row.id}>{row.name}</span>)}
      {openWeek?"周六 12:00 后按额度和人手轮排":"请与本人确认是否需要安排休息"}
    </div>}
    <div className="rs-scroll" ref={ref} tabIndex={0} role="region" aria-label={siteNames[site]+"连续排班"}>
      <table className="rs-grid" style={{minWidth:fixed+columns.length*cellWidth}}>
        <caption className="sr-only">{siteNames[site]} {weekRange(board.week)} 排班与计划</caption>
        <colgroup>
          <col style={{width:109}} /><col style={columns.length?{width:250}:undefined} />
          <col style={{width:80}} /><col style={{width:80}} />
          {columns.map(row=><col key={row.id}/>)}
        </colgroup>
        <thead><tr>
          <th scope="col" className="rs-date">日期</th>
          <th scope="col" className="rs-plan-head">当天工作与分工</th>
          <th scope="col" className="rs-on-duty" data-shift="early">早班</th><th scope="col" className="rs-on-duty" data-shift="late">晚班</th>
          {columns.map(row=><th key={row.id} scope="col" data-mine={row.id===board.me}>
            <span>{row.name}{row.id===board.me && <small>我</small>}</span>
            {row.restWeekday && <span className="rs-anchor" title={"每周默认休息日为"+weekdays[row.restWeekday-1]}>
              {weekdays[row.restWeekday-1]}休</span>}
          </th>)}
        </tr></thead>
        {(active?[active.board]:weeks).map(week=>{
          const members=new Map(siteMembers(week.rows,site,week.me).map(row=>[row.id,row]));
          const missing=week.week<week.currentWeek?"无排班记录":"待分配";
          const work=workOf(week,week.week);
          const testing=active?.board.week===week.week;
          return <tbody key={week.week} data-week={week.week}>
            {week.dates.map((date,i)=>{
              const today=date===week.today;
              const schedule=dayRoster(week,date);
              const archive=schedule!==week;
              const upcoming=week.plannedThrough && date.slice(0,7)>week.plannedThrough;
              const limit=schedule.capacity[site].limit;
              const before=dayStaffing(schedule.rows,work,site,date);
              const day=testing && schedule===week?dayStaffing(active.result.rows,work,site,date):before;
              const gap=!!(day.short.early||day.short.late||day.missing.length||day.rest>limit);
              return <tr key={date} data-date={date} data-today={today} aria-current={today?"date":undefined}
                data-gap={date>=week.today&&gap} data-preview={before.rest!==day.rest}>
                <th scope="row" className="rs-date"><button disabled={!!active}
                  onClick={()=>edit({type:"day",date})} aria-label={displayDay(date)+" 查看安排"}>
                  <b>{today?"今天":weekdays[i]} <span>{shortDate(date)}</span></b>
                  {archive?<small>试排存档</small>:upcoming?<small>待自动排休</small>:limit>0?<small data-full={day.rest>=limit}>
                    {before.rest!==day.rest?<>休 {before.rest} → {day.rest} 人</>:<>{day.rest} 人休息{day.rest>limit?" · 超额":day.rest===limit?" · 满":""}</>}
                  </small>:<small>{missing}</small>}
                </button></th>
                <td className="rs-plan"><PlanLine {...props} board={week} day={day} date={date}/></td>
                {archive ? <td className="rs-archive" colSpan={columns.length+2}>
                  <button disabled={!!active} onClick={()=>edit({type:"day",date})}>
                    查看当天试排<ChevronRight/> <span>试排记录不计入新排班和假期余额</span>
                  </button>
                </td> : <>
                <Counts day={day} before={before} site={site} date={date} edit={edit} active={active}/>
                {columns.map(person=>{
                  const row=members.get(person.id);
                  return row?<ShiftCell {...props} key={row.id} row={row} date={date} board={week}/>:
                    <td key={person.id} className="rs-absent" title="当天在此场地没有排班">—</td>;
                })}
                </>}
              </tr>;
            })}
          </tbody>;
        })}
      </table>
    </div>
  </div>;
}
