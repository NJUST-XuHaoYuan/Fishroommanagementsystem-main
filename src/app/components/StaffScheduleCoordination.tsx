import { useState } from "react";
import { ArrowRight, ChevronRight, CircleAlert } from "lucide-react";
import { displayDay, firstEditable, signedDays, restDays, shiftNames, shiftOn, shortDate, siteNames, type Member, type Panel, type RestBalance, type Schedule, type SiteId, type SubmitSchedule } from "../utils/staffSchedule";
import { blockReason, clickDate, coordinationDays, dayStaffing, trialResult, workOf, type Trial } from "../utils/rosterCoordination";
import { Actions, Save, type EditorProps } from "./StaffScheduleForm";
import { Button } from "./ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

export function MyLeave({balance,open}:{balance:RestBalance;open:()=>void}) {
  const adjustment=balance.adjustment;
  return <button className="rs-wallet" onClick={open} type="button" aria-label="查看假期明细">
    <span className="rs-wallet-main"><strong>{Number(balance.month.slice(5))} 月假期{balance.projected?"预览":""}</strong>
      <span>{balance.projected?"月初":"当前"}余额 <b>{balance.unspent}</b> 天</span>
      <span>排后余额 <strong data-debt={balance.remaining<0}>{signedDays(balance.remaining)}</strong> 天</span></span>
    <span className="rs-wallet-calc">
      <span>上月结转 <b>{signedDays(balance.carry)}</b></span>
      <span>{balance.projected?"预计发放":"本月发放"} <b>{balance.base+balance.holidays}</b></span>
      {adjustment!==0 && <span>调整 <b>{adjustment>0?"+":""}{adjustment}</b></span>}
      <span>已休 <b>{balance.taken}</b></span>
      <span>已排未休 <b>{balance.booked}</b></span>
      <ChevronRight />
    </span>
  </button>;
}

export function NeedEditor({ctx,date}:{ctx:EditorProps;date?:string}) {
  const {board,site,saving,submit}=ctx;
  const standard=board.standards[site];
  const need=date?workOf(board,board.week).needs.find(n=>n.date===date&&n.siteId===site):undefined;
  const [custom,setCustom]=useState(true);
  const [early,setEarly]=useState(String((need??standard).early??""));
  const [late,setLate]=useState(String((need??standard).late??""));
  const amount=(text:string)=>text===""?null:Number(text);
  const changed=custom ? amount(early)!==(need??standard).early || amount(late)!==(need??standard).late || (!!date&&!need?.custom) : !!need?.custom;
  const on= date?dayStaffing(board.rows,workOf(board,board.week),site,date):null;
  const store=()=>{
    const numbers={siteId:site,early:custom?amount(early):null,late:custom?amount(late):null};
    if (date) submit({action:"needs",week:board.week,date,custom,...numbers,expected:need?.version??""},
      custom?"已更新当天人手需求":"已恢复常规人手");
    else submit({action:"standards",week:board.currentWeek,...numbers,expected:standard.version},"已更新"+siteNames[site]+"常规人手");
  };
  return <>
    <DialogHeader><DialogTitle>{siteNames[site]} · {date?displayDay(date)+" 人手需求":"常规人手"}</DialogTitle>
      <DialogDescription>{date?"仅调整当天需要的总人数，不改变任何人的班次。":"从"+(firstEditable(board)>board.today?firstEditable(board):"今天")+"起用于本场地。单独设置过的日期保留原设置。"}
        {board.rotaStart?"早晚班各至少 1 人，留空按 1 人计算。":"留空表示未设置，填 0 表示无需排人。"}</DialogDescription></DialogHeader>
    <div className="rs-form-scroll rs-fields">
      {date && <div className="rs-tabs"><button aria-pressed={custom} onClick={()=>setCustom(true)}>单独设置</button>
        <button aria-pressed={!custom} onClick={()=>setCustom(false)}>跟随常规</button></div>}
      <div className="rs-matching">{(["early","late"] as const).map(shift=>{
        const raw=shift==="early"?early:late;
        const required=custom?amount(raw):standard[shift];
        return <label key={shift}>{shiftNames[shift]}至少需要（人）
          <input inputMode="numeric" type="text" placeholder={board.rotaStart?"至少 1 人":"未设置"} value={custom?raw:String(required??"")} disabled={!custom}
            onChange={e=>{ if (/^\d{0,3}$/.test(e.target.value)) (shift==="early"?setEarly:setLate)(e.target.value); }} />
          {on && <small className={on[shift].length<(required??0)?"rs-short":"rs-explainer"}>
            在岗 {on[shift].length} 人{required!==null && on[shift].length<required?" · 缺 "+(required-on[shift].length)+" 人":""}</small>}
        </label>;
      })}</div>
      <p className="rs-explainer">按同时需要的人数填写。比如早班要 2 人接鱼，另有 2 人同时打包，早班至少填 4 人。系统会提示缺口，自动轮排会避开缺人的班次。</p>
    </div>
    <Actions ctx={ctx}><Save busy={saving} disabled={!changed || (!!board.rotaStart && custom && [early,late].some(raw=>amount(raw)===0))} onClick={store}>{custom?"保存人手需求":"恢复常规"}</Save></Actions>
  </>;
}

export type TrialEdit = {
  trial:Trial; member:Member; board:Schedule; update:(t:Trial|null)=>void;
  result:ReturnType<typeof trialResult>;
};

export function TrialBar({active,submit,saving,failure,reload,conflict}:{
  active:TrialEdit;submit:SubmitSchedule;saving:boolean;failure:string;conflict:boolean;reload:()=>void;
}) {
  const {trial,board,member,update,result}=active;
  const {changes,changed,overdrawn,preview,affected}=result;
  const {mode,week,dates,flex,wishes,site}=trial;
  const signal=mode==="signal",request=mode==="request";
  const direct=request && board.admin;
  const returns=changes.removeDates.length;
  const added=changes.addDates.length;
  const risk=!signal && returns>added && wishes.length>0;
  const list=(days:string[])=>days.map(shortDate).join("、");
  const commit=()=>{
    const base={week,expected:member.version};
    if(signal || (!request && affected.length===0)) return submit({...base,action:"signal",wishDates:wishes,flexDates:flex},"协商意愿已更新，排班未变");
    if(direct) return submit({...base,action:"assign",personId:member.id,shift:member.shift,siteId:site,
      restDates:dates,days:member.days,allowChanges:member.source==="open"},"已保存我的排班");
    if(request) return submit({...base,action:"requestRest",restDates:dates,reason:trial.reason.trim()},"已发送站内信，等待管理员确认");
    submit({...base,action:"choose",shift:member.shift,siteId:site,restDates:dates,wishDates:wishes,flexDates:flex},
      wishes.length?"已保存，想休日期仍按原班次上班":"已保存下周安排");
  };
  const suggestions=request && changes.removeDates.length===1 && !changes.addDates.length ?
    board.dates.filter(date=>date>=firstEditable(board) && !restDays(member).includes(date) && !blockReason(board,member,date)):null;
  const summary=signal? [
    wishes.length && "想休 "+list(wishes),flex.length && "可以调整 "+list(flex),
  ]: [
    changes.removeDates.length && "改上班 "+list(changes.removeDates),
    changes.addDates.length && "改休息 "+list(changes.addDates),
    !request && wishes.length && "想休 "+list(wishes),
  ];
  return <div className="rs-trial" role="region" aria-label="试排预览">
    <div className="rs-trial-top">
      <div aria-live="polite"><strong>{signal?"标记意愿":request?"试调休息日":"选下周休息日"}</strong>
        <span>{summary.filter(Boolean).join(" · ") || (signal?"点休息日标记可调，点上班日标记想休":"点自己列中的日期，可多选")}</span>
      </div>
      <div className="rs-trial-actions">
        {!signal && preview.map(p=><span key={p.month} className={p.bookableAfter<0?"rs-short":""}>
          {Number(p.month.slice(5))}月{p.projected?"预计":""}排后余额 <b>{signedDays(p.bookableAfter)} 天</b></span>)}
        <Button variant="outline" disabled={saving} onClick={()=>update(null)}>取消</Button>
        <Save busy={saving} disabled={!changed || (!!conflict)}
          onClick={commit}>{signal?"保存意愿":direct?"保存调整":request?"提交调休申请":"保存下周选择"}</Save>
      </div>
    </div>
    {failure ? <div className="rs-error" role="alert">{failure}
      {conflict && <button className="rs-link" onClick={reload}>刷新核对</button>}</div> :
      <div className="rs-trial-help">
        <span>{overdrawn?"多休的天数将结转为负数，下月仍自动排 6 天。":signal?"同事能看到你的意愿。原排班和余额保持不变。":
          risk?"想休尚未落实，继续将减少 "+(returns-added)+" 天已排休息。":
          direct?"管理员保存后立即生效。可同时点其他日期换休。":
          request?"可一次申请多天，审批通过后才改班。":
          wishes.length?"想休仍需上班，不扣假。名额空出后可再点该日落实。":
          "虚线为试排。休满或缺人时先记想休，不扣假。"}</span>
        {request && !direct && <input disabled={saving} aria-label="调休说明" maxLength={300} placeholder="给管理员的说明（选填）" value={trial.reason}
          onChange={e=>update({...trial,reason:e.target.value})} />}
        {suggestions && <span className="rs-suggest">
            {!suggestions.length && "本周暂无其他可换日期，单独取消休息会退回 1 天。"}
            {suggestions.map(date=>
            <button key={date} disabled={saving} onClick={()=>update(clickDate(board,member,trial,date))}>改到 {displayDay(date)} 休</button>)}</span>}
        {!signal && !!affected.length && <span className="sr-only">{affected.map(displayDay).join("、")} 已标记试调</span>}
      </div>}
  </div>;
}

export function CoordinationCallout({board,site,edit,start}:{board:Schedule;site:SiteId;edit:(next:Panel)=>void;start:(date:string)=>void}) {
  const [index,setIndex]=useState(0);
  const days=coordinationDays(board,site);
  if (!days.length) {
    if (board.week!==board.currentWeek && board.week!==board.nextWeek) return null;
    const unassigned=board.profiles?.filter(p=>!p.siteId).length??0;
    const mine=board.rows.find(p=>p.id===board.me);
    if (board.admin && unassigned>0 && unassigned>=board.rows.length/2) {
      return <div className="rs-callout">
        <button onClick={()=>edit({type:"defaults"})}><CircleAlert/><strong>{unassigned} 人尚无默认场地</strong>
          <span>勾选同一班次的员工，统一设置场地和早晚班。</span></button>
        <div><button onClick={()=>edit({type:"defaults"})}>批量设置默认排班<ArrowRight/></button></div>
      </div>;
    }
    if (mine && !mine.siteId && !board.admin) {
      return <div className="rs-callout"><span>你{board.week===board.currentWeek?"本周":"下周"}尚未分配场地，请联系管理员。
        {!board.nextClosed && !board.nextRows?.find(p=>p.id===board.me)?.siteId && "也可在上方选择下周场地和班次。"}</span></div>;
    }
    return null;
  }
  const item=days[index%days.length];
  const who=item.candidates.map(p=>p.name).join("、");
  const member=board.rows.find(p=>p.id===board.me);
  const details=()=>edit({type:"day",date:item.date});
  return <div className="rs-callout" data-gap={item.gap}>
    <button onClick={details} title="查看当天工作和排班"><CircleAlert />
      <strong>{displayDay(item.date)}　{item.summary}</strong>
      {who && <span>{who} 可调整</span>}
    </button>
    <div>{days.length>1 && <button onClick={()=>setIndex((index+1)%days.length)}>下一项 {index%days.length+1}/{days.length}<ChevronRight /></button>}
      {member && item.canHelp && [board.currentWeek,board.nextWeek].includes(board.week) && <button onClick={()=>start(item.date)}>我来试调</button>}
      <button onClick={details}>查看安排<ArrowRight /></button>
    </div>
  </div>;
}

export function TrialCell({active,date,busy}:{active:TrialEdit;date:string;busy:boolean}) {
  const {board,trial,member,update}=active;
  const rest=restDays(member).includes(date),planned=trial.dates.includes(date);
  const shift=shiftOn(member,date);
  const wished=trial.wishes.includes(date), flexible=trial.flex.includes(date);
  const reason=blockReason(board,member,date);
  const signal=trial.mode==="signal";
  const blocked=!!reason && trial.mode==="request";
  const value=planned?"rest":member.days[date]??member.shift;
  const label=shift===value?shiftNames[value]:shift==="rest"?"休 → "+(value==="early"?"早":"晚"):(shift==="early"?"早":"晚")+" → 休";
  const shortReason=reason.includes("需交接")?"需交接":reason.includes("会缺")?reason.replace("会缺","缺").replace(" 人","人"):reason;
  const detail=signal?(rest?flexible?"可调整":"标可调":wished?"想休":"标想休"):
    wished?reason?"想休 · 待协调":"想休 · 可落实":shortReason||(!planned&&rest?"改上班":flexible?"可调整":"");
  return <td data-mine="true">
    <button type="button" className="rs-cell rs-trial-cell" disabled={busy||blocked}
      title={reason||detail} aria-label={displayDay(date)+" "+label+" "+detail+" "+reason} aria-pressed={signal?flexible||wished:planned||wished}
      onClick={()=>update(clickDate(board,member,trial,date))}>
      <span className="rs-shift" data-shift={value} data-trial={wished||shift!==value||signal&&flexible}>{label}</span>
      {detail && <small data-warn={!!reason}>{detail}</small>}
    </button>
  </td>;
}
