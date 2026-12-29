import { useEffect, useState } from "react";
import { authJsonHeaders } from "../utils/authSession";
import { displayDay, restDays, restPreview, shiftNames, type RestApplication, type Schedule } from "../utils/staffSchedule";
import { dayStaffing, workOf, worseDays } from "../utils/rosterCoordination";

// This is advisory. Approval always rechecks the latest assignment, headcount
// and balance under the same lock as the actual change.
export function ChangeImpact({board,item}:{board:Schedule;item:RestApplication}) {
  const {week,siteId,personId,addDates,removeDates}=item;
  const rows=week===board.currentWeek?board.currentRows:week===board.nextWeek?board.nextRows??board.rows:[];
  const member=rows.find(row=>row.id===personId);
  const dates=[...addDates,...removeDates].sort();
  if (!member || member.siteId!==siteId || dates.some(d=>d<board.today ||
    restDays(member).includes(d)!==removeDates.includes(d))) {
    return <p role="status" className="text-sm text-destructive">日期或排班已有变化，请核对原申请。</p>;
  }
  const next=[...restDays(member).filter(d=>!removeDates.includes(d)),...addDates].sort();
  const work=workOf(board,week);
  const after=rows.map(row=>row===member?{...row,restDates:next}:row);
  const problems=worseDays(rows,after,work,dates);
  const cap=(week===board.currentWeek?board.currentCapacity:board.nextCapacity)[siteId].limit;
  const balance=restPreview(board.balances,member,week,next);
  return <div className="grid gap-2 rounded-lg bg-muted/60 p-3 text-sm tabular-nums">
    <strong>若通过，人手变化如下</strong>
    {dates.map(date=>{
      const before=dayStaffing(rows,work,siteId,date);
      const result=dayStaffing(after,work,siteId,date);
      const shift=member.days[date]||member.shift;
      const issue=problems.find(p=>p.date===date);
      const over=result.rest>cap && result.rest>before.rest;
      return <div key={date}>
        {displayDay(date)}　{shiftNames[shift]} {before[shift].length} → {result[shift].length} 人
        {result.need?.[shift]!=null?"（需 "+result.need[shift]+" 人）":"（需求未设）"}
        <span className="text-muted-foreground">　休 {result.rest}/{cap}</span>
        {(issue||over) && <p className="text-destructive">{over?"休息名额已满":issue?.message}，请先协调。</p>}
      </div>;
    })}
    {balance.map(b=><p key={b.month} className={b.bookableAfter<0?"text-destructive":"text-muted-foreground"}>
      {b.month} {b.projected?"预计":""}排后余额 {b.remaining} → {b.bookableAfter} 天{b.bookableAfter<0?"，负数结转下月":""}
    </p>)}
  </div>;
}

export function InboxChangeImpact({id,week}:{id:string;week:string}) {
  const [data,setData]=useState<Schedule|null>();
  useEffect(()=>{
    const controller=new AbortController();
    setData(undefined);
    void (async()=>{
      try {
        const response=await fetch("/api/schedule?week="+week,{headers:authJsonHeaders(),cache:"no-store",signal:controller.signal});
        const board=await response.json();
        if (!response.ok || !board.ok || !board.admin || board.week!==week || !Array.isArray(board.applications)) throw Error();
        if (!controller.signal.aborted) setData(board);
      } catch {
        if (!controller.signal.aborted) setData(null);
      }
    })();
    return ()=>controller.abort();
  },[id,week]);
  const item=data?.applications.find(a=>a.id===id && a.week===week && a.status==="pending");
  if (item && data) return <ChangeImpact board={data} item={item} />;
  return <p className="text-sm text-muted-foreground">{data===undefined?"正在核对人手与假期…":
    data?"申请状态已变化，请刷新站内信。":"人手预览暂时不可用，审批时将重新核对。"}</p>;
}
