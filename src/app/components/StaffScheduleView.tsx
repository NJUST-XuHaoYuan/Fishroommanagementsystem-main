import { useState } from "react";
import {
  AlertCircle, CalendarDays, CalendarPlus, ChevronDown, ChevronLeft, ChevronRight,
  Loader2, Plus, RefreshCw, UsersRound,
} from "lucide-react";
import { useStore } from "../store";
import {
  canChooseNext, firstEditable, firstScheduleMonday, pendingRest, restDays, lastScheduleMonday, offsetDate, shiftNames,
  shortDate, siteNames, weekRange, type Member, type Schedule,
} from "../utils/staffSchedule";
import { blockReason } from "../utils/rosterCoordination";
import { useStaffSchedule } from "./useStaffSchedule";
import { ScheduleEditor } from "./StaffScheduleEditor";
import { CoordinationCallout, MyLeave, TrialBar } from "./StaffScheduleCoordination";
import { ScheduleTable } from "./StaffScheduleTable";
import { Button } from "./ui/button";
import "./staffSchedule.css";
import "./staffScheduleCoordination.css";

export function StaffScheduleView() {
  const { activeSiteId }=useStore();
  const { board,weeks,columns,grid,site,changeSite,panel,edit,saving,submit,active,start,
    failure,conflict,loading,problem,jump,reload,retryLoad }=useStaffSchedule(activeSiteId);
  const panelDate=panel && "date" in panel?panel.date:undefined;
  const editorWeek=panel?.type==="assign" && panel.week===board.nextWeek
    ? {...board, week:board.nextWeek, rows:board.nextRows??board.rows,capacity:board.nextCapacity}
    : panelDate?weeks.find(week=>week.dates.includes(panelDate))??board:board;
  const [pendingOpen,setPendingOpen]=useState(false);
  const next=board && (board.nextRows??board.rows).find(member=>member.id===board.me);
  const me=board?.rows.find(row=>row.id===board.me);
  const pending=board?.rows.filter(row=>!row.siteId)??[];
  const canSelect=next && canChooseNext(board,next);
  const nextDates=next?restDays(next):[];
  const myBalance=board?.balances.find(item=>item.personId===board.me && item.month===firstEditable(board).slice(0,7));
  const waiting=board?.applications.filter(item=>item.status==="pending").length??0;
  const nextWeek=!!board && board.week===board.nextWeek;
  const thisWeek=!!board && board.week===board.currentWeek;
  const inTeam=me && me.siteId===site && (thisWeek||nextWeek);
  const canTrial=inTeam && !pendingRest(board,board.week);
  const openChoice=nextWeek && canSelect;
  const jumpWeek=(week:string)=>jump(week,"week");
  const pick=(slice:Schedule,row:Member,date:string)=>{
    const self=row.id===slice.me;
    const open=slice.week===slice.nextWeek && canChooseNext(slice,row);
    if (!self || (slice.admin && !open)) return edit({type:"assign",personId:row.id,date});
    if (open) return start(slice,"choose",date);
    start(slice,blockReason(slice,row,date)?"signal":"request",date);
  };
  const adjustNext=()=>{
    if (!next || pendingRest(board,board.nextWeek)) return edit({type:"applications"});
    if (canSelect) return edit({type:"choose"});
    if (board.admin) return edit({type:"assign",personId:board.me,week:board.nextWeek});
    edit({type:"request",week:board.nextWeek});
  };
  return <section className="rs" aria-label="排班与计划" aria-busy={loading}>
    <div className="rs-head">
      <h1 className="fishroom-page-title">排班与计划</h1>
      <div className="rs-tabs" role="group" aria-label="切换排班场地">
        {(["nanjing","jiangyin"] as const).map(id=>
          <button key={id} disabled={!!active} type="button" aria-pressed={site===id}
            onClick={()=>changeSite(id)}>{siteNames[id]}</button>)}
      </div>
      {board && <div className="rs-actions">
        {(next || board.admin) && <Button disabled={!!active} variant="outline" onClick={()=>edit({type:"applications"})}>
          {board.admin?"调休审批":"休息申请"}{waiting>0 && <span className="rs-count" aria-hidden="true">{waiting}</span>}
        </Button>}
        {board.admin && <>
          <Button disabled={!!active} variant="outline" onClick={()=>edit({type:"balances"})}>假期管理</Button>
          <Button disabled={!!active} variant="outline" onClick={()=>edit({type:"defaults"})}><UsersRound />默认排班</Button>
          <Button disabled={!!active} variant="outline" onClick={()=>edit({type:"needs"})}>常规人手</Button>
          <Button disabled={!!active} onClick={()=>edit({type:"plan",date:board.week>firstEditable(board)?board.week:firstEditable(board)})}>
            <CalendarPlus/>添加计划
          </Button>
        </>}
      </div>}
    </div>
    {problem && <div role="alert" className="rs-error"><AlertCircle />{problem}<Button variant="outline" onClick={retryLoad}>重试</Button></div>}
    {!board && loading && <div className="rs-loading"><Loader2 className="animate-spin" />加载排班中</div>}
    {board && <>
      {myBalance && !active && <div className="rs-personal">
        <MyLeave balance={myBalance} open={()=>edit({type:"balances"})}/>
        {next && <div className="rs-my-next">
          <span>下周 {next.siteId?siteNames[next.siteId]+" · "+shiftNames[next.shift]:"待分配"}
            {!!nextDates.length && <b>　休 {nextDates.map(shortDate).join("、")}</b>}
          </span>
          {(next.siteId||canSelect||board.admin) && <button type="button" className="rs-link" onClick={adjustNext}>
            {pendingRest(board,board.nextWeek)?"查看申请":canSelect?next.siteId?"调整下周":"选场地和班次":board.admin?"调整下周":"申请调整"}
            <ChevronRight /></button>}
        </div>}
      </div>}
      {!active && <div className="rs-toolbar">
        <div className="rs-tabs" role="group" aria-label="排班周">
          <button disabled={loading} aria-pressed={thisWeek} onClick={()=>jumpWeek(board.currentWeek)}>本周执行</button>
          <button disabled={loading} aria-pressed={nextWeek} onClick={()=>jumpWeek(board.nextWeek)}>{board.nextClosed?"下周排班":"商量下周"}</button>
        </div>
        <div className="rs-week">
          <button aria-label="上一周" disabled={loading||board.week<=firstScheduleMonday} onClick={()=>jumpWeek(offsetDate(board.week,-7))}><ChevronLeft /></button>
          <label title="跳至指定日期">
            <CalendarDays />{weekRange(board.week)}
            <input type="date" aria-label="跳至日期" value={board.week} min={firstScheduleMonday} max="2099-12-31" onClick={event=>{try{event.currentTarget.showPicker?.();}catch{ /* Keyboard entry remains available. */ }}}
              onChange={event=>{if(event.target.value && event.target.validity.valid) jump(event.target.value);}}/>
          </label>
          <button aria-label="下一周" disabled={loading||board.week>=lastScheduleMonday} onClick={()=>jumpWeek(offsetDate(board.week,7))}><ChevronRight /></button>
        </div>
        <div className="rs-jumps">
          <button className="rs-today" onClick={()=>jump(board.today)}>回到今天</button>
          <button disabled={loading} aria-label="刷新排班与发货统计" onClick={reload}><RefreshCw className={loading?"animate-spin":""}/></button>
        </div>
        {pending.length>0 && <button className="rs-pending" aria-expanded={pendingOpen} onClick={()=>setPendingOpen(!pendingOpen)}>
          待分配 {pending.length} 人<ChevronDown className={pendingOpen?"rotate-180":""}/></button>}
      </div>}
      {!active && pendingOpen && pending.length>0 && <div className="rs-pending-names">
        {pending.map(person=>board.admin && board.week>=board.currentWeek
          ? <button key={person.id} onClick={()=>edit({type:"assign",personId:person.id})}>{person.name}<Plus /></button>
          : <span key={person.id}>{person.name}</span>)}
      </div>}
      {active?<TrialBar active={active} submit={submit} saving={saving} failure={failure} conflict={conflict} reload={reload}/>:
        <CoordinationCallout key={board.week+site} board={board} site={site} edit={edit}
          start={date=>start(board,openChoice?"choose":"request",date)}/>}
      <ScheduleTable weeks={weeks} columns={columns} grid={grid} board={board} site={site} edit={edit} pick={pick} active={active} saving={saving}/>
      {!active && <div className="rs-lower">
        <span>{!next?board.admin?"点班次调整排班，点日期查看当天分工。":"点日期查看当天分工。":nextWeek?board.nextClosed?"已截止，调休需管理员审批。":canSelect?"周六 12:00 前可改下周排班，之后调休需申请。":"管理员已排定，调休需申请。":
          thisWeek?"点日期看分工，点自己的班次调整。想休、可调整均保留原班。":"预期发货只计本场地未发走的鱼，不含自提。"}</span>
        {canTrial?<div className="rs-trial-launch">
          <button className="rs-link" onClick={()=>start(board,"signal")}>标记想休 / 可调整</button>
          <Button size="sm" onClick={()=>start(board,openChoice?"choose":"request")}>{openChoice?"选下周休息日":"试调休息日"}</Button>
        </div>:inTeam?<button className="rs-link" onClick={()=>edit({type:"applications"})}>调休待审批 · 查看申请</button>:
          nextWeek && canSelect?<button className="rs-link" onClick={adjustNext}>选择我的下周安排</button>:null}
      </div>}
      {panel && <ScheduleEditor board={editorWeek} panel={panel} site={site} edit={edit} saving={saving} submit={submit}
        failure={failure} conflict={conflict} reload={reload} />}
    </>}
  </section>;
}
