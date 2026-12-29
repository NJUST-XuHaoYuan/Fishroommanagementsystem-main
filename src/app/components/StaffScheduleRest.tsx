import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  canChooseNext, displayDay, firstEditable, signedDays, pendingRest, siteNames, weekRange,
  type RestApplication, type RestBalance,
} from "../utils/staffSchedule";
import { ChangeImpact } from "./ScheduleChangeImpact";
import { Actions, Save, type EditorProps } from "./StaffScheduleForm";
import { Button } from "./ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

function Balances({ ctx }: { ctx: EditorProps }) {
  const { board, edit } = ctx;
  const defaultMonth = firstEditable(board).slice(0,7);
  const [month, setMonth] = useState(defaultMonth);
  const months = [...new Set(board.balances.map(item=>item.month))]
    .filter(key=>key===defaultMonth || (board.plannedThrough && key<=board.plannedThrough)).sort();
  const projected = month > board.today.slice(0,7);
  const [search, setSearch] = useState("");
  const names = new Map(board.profiles?.map(person => [person.id, person.name]));
  const rows = board.balances.filter(item => item.month === month &&
    (names.get(item.personId) ?? "").toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <DialogHeader><DialogTitle>{board.admin ? "假期管理" : "我的假期"} · {month}</DialogTitle>
      <DialogDescription>每月 1 日加 6 天，自动排休 6 天。多休记负数，少休记正数，余额结转下月。
        {projected ? "当前为排班预览，发放后可增减天数。" : "已休统计到昨天，今天的休息计入已排未休。"}</DialogDescription>
    </DialogHeader>
    {months.length>1 && <div className="rs-tabs" role="group" aria-label="假期月份">
      {months.map(value=><button key={value} type="button" aria-pressed={value===month}
        onClick={()=>setMonth(value)}>{value}{value>board.today.slice(0,7)?" 预览":""}</button>)}
    </div>}
    {board.admin && <div className="rs-default-header">
      <input type="search" aria-label="搜索姓名" placeholder="搜索姓名" value={search} onChange={e => setSearch(e.target.value)} />
      <span>{rows.length} 人 · 单位为天</span>
    </div>}
    <div className="rs-form-scroll">
      <table className="rs-balances">
        <thead><tr>{board.admin && <th>姓名</th>}<th>上月结转</th><th>{projected?"预计发放":"本月发放"}</th>
          <th>调整</th><th>已休</th><th>{projected?"月初":"当前"}余额</th><th>已排未休</th><th>排后余额</th>{board.admin && !projected && <th>操作</th>}</tr></thead>
        <tbody>{rows.map(item => {
          const name = names.get(item.personId) ?? "—";
          return <tr key={item.personId} data-mine={item.personId === board.me}>
            {board.admin && <th scope="row">{name}</th>}
            <td data-debt={item.carry<0}>{signedDays(item.carry)}</td><td>{item.base+item.holidays}</td>
            <td>{item.adjustment > 0 && "+"}{item.adjustment}</td><td>{item.taken}</td>
            <td><b>{item.unspent}</b></td><td>{item.booked}</td>
            <td><b data-debt={item.remaining<0}>{signedDays(item.remaining)}</b></td>
            {board.admin && !projected && <td><button aria-label={"调整" + name + "的休息额度"}
              onClick={() => edit({type:"adjust", personId:item.personId})}>增减天数</button></td>}
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <p className="rs-empty">{search ? "未找到匹配的员工" : "暂无本月额度记录"}</p>}
    </div>
  </>;
}

function Adjust({ ctx, balance }: { ctx: EditorProps; balance: RestBalance }) {
  const { board, saving, edit, submit } = ctx;
  const [sign, setSign] = useState(1);
  const [days, setDays] = useState("1");
  const [reason, setReason] = useState("");
  const name = board.profiles?.find(person => person.id === balance.personId)?.name;
  const delta = sign * Number(days);
  const valid = Number.isSafeInteger(delta) && delta !== 0 && Math.abs(delta) <= 10000;
  const after = balance.remaining + delta;
  return <>
    <DialogHeader>
      <DialogTitle>调整休息额度 · {name}</DialogTitle>
      <DialogDescription>{balance.month} 当前余额 {balance.unspent} 天，排后余额 {signedDays(balance.remaining)} 天。增减额度不会自动修改已安排的班次。</DialogDescription>
    </DialogHeader>
    <div className="rs-form-scroll rs-fields">
      <button className="rs-back" disabled={saving} onClick={() => edit({type:"balances"})}><ArrowLeft />返回员工列表</button>
      <div className="rs-matching">
        <fieldset><legend>调整方式</legend>
          <div className="rs-tabs">{[1,-1].map(value => <button key={value}
            onClick={() => setSign(value)} aria-pressed={sign === value}>{value > 0 ? "增加" : "减少"}</button>)}</div>
        </fieldset>
        <label>天数<input type="text" inputMode="numeric" placeholder="填写正整数" value={days}
          onChange={e => { if (/^\d*$/.test(e.target.value)) setDays(e.target.value); }} /></label>
      </div>
      <label>调整原因（必填）<textarea rows={3} maxLength={300} value={reason}
        onChange={e => setReason(e.target.value)} placeholder="填写本次调整的原因" /></label>
      <div className="rs-preview" role="status"><span data-low={!valid || after < 0}>
        {!valid ? "请输入 1 到 10000 之间的整数" : <>调整后，排后余额为 <b>{signedDays(after)} 天</b>{after<0?"，负数结转下月":""}</>}
      </span></div>
    </div>
    <Actions ctx={ctx}><Save busy={saving} disabled={!valid || !reason.trim()}
      onClick={() => submit({action:"adjustRest", week:board.currentWeek, month:balance.month,
        personId:balance.personId, delta, reason:reason.trim(), expected:balance.version}, "休息额度已调整")}>
      {sign > 0 ? "确认增加" : "确认减少"}
    </Save></Actions>
  </>;
}

const statusLabel = { pending:"待审批", approved:"已通过", rejected:"已驳回" };
function Summary({ item }: { item: RestApplication }) {
  return <div className="rs-request">
    <div><strong>{item.name} · {siteNames[item.siteId]}</strong><span data-status={item.status}>{statusLabel[item.status]}</span></div>
    <small>{weekRange(item.week)}</small>
    {item.addDates.length > 0 && <p><b>改为休息</b>{item.addDates.map(displayDay).join("、")}</p>}
    {item.removeDates.length > 0 && <p><b>改为上班</b>{item.removeDates.map(displayDay).join("、")}</p>}
    {item.reason && <p><b>申请说明</b>{item.reason}</p>}
  </div>;
}

function Applications({ ctx }: { ctx: EditorProps }) {
  const { board, edit } = ctx;
  const next = (board.nextRows ?? board.rows).find(member => member.id === board.me);
  const current = board.currentRows.find(member => member.id === board.me);
  const applications = [...board.applications].sort((a,b) => Number(b.status === "pending") - Number(a.status === "pending"));
  const pending = applications.filter(row => row.status === "pending").length;
  return <>
    <DialogHeader><DialogTitle>{board.admin ? "休息日审批" : "我的休息申请"}{pending ? " · " + pending + " 条待审批" : ""}</DialogTitle>
      <DialogDescription>审批通过后更新排班和休息额度，待审批时不占名额。</DialogDescription>
    </DialogHeader>
    {!board.admin && <div className="rs-request-new">
      {current?.siteId && <Button variant="outline" disabled={!!pendingRest(board, board.currentWeek)}
        onClick={() => edit({type:"request", week:board.currentWeek})}>申请调整本周</Button>}
      {next && (canChooseNext(board, next)
        ? <Button variant="outline" onClick={() => edit({type:"choose"})}>自选下周排班</Button>
        : next.siteId && <Button variant="outline" disabled={!!pendingRest(board, board.nextWeek)}
          onClick={() => edit({type:"request", week:board.nextWeek})}>申请调整下周</Button>)}
      {!current?.siteId && <span>本周未分配场地，请联系管理员排班。</span>}
    </div>}
    <div className="rs-form-scroll">
      {applications.map(item => <div className="rs-request-line" key={item.id}>
        <Summary item={item} />
        {item.status === "pending" && board.admin && <div>
          <Button variant="outline" onClick={() => edit({type:"review", application:item, approve:false})}>驳回</Button>
          <Button onClick={() => edit({type:"review", application:item, approve:true})}>通过</Button>
        </div>}
      </div>)}
      {!applications.length && <p className="rs-empty">暂无休息日申请</p>}
    </div>
  </>;
}

export function RestManagement({ctx}: {ctx: EditorProps}) {
  const { panel, board, edit, saving, submit } = ctx;
  if (panel.type === "balances") return <Balances ctx={ctx} />;
  if (panel.type === "applications") return <Applications ctx={ctx} />;
  if (panel.type === "adjust" && board.admin) {
    const balance = board.balances.find(item => item.personId === panel.personId && item.month === board.today.slice(0, 7));
    if (balance) return <Adjust ctx={ctx} balance={balance} />;
  }
  if (panel.type === "review" && board.admin) {
    const { application, approve } = panel;
    return <>
      <DialogHeader><DialogTitle>{approve ? "通过休息日申请" : "驳回休息日申请"}</DialogTitle>
        <DialogDescription>{approve ? "确认后立即调整排班及休息额度，并通知申请人。" : "驳回后保留原排班和额度，并通知申请人。"}</DialogDescription>
      </DialogHeader>
      <div className="rs-form-scroll rs-fields">
        <button className="rs-back" disabled={saving} onClick={() => edit({type:"applications"})}><ArrowLeft />返回申请列表</button>
        <Summary item={application} />
        <ChangeImpact board={board} item={application} />
      </div>
      <Actions ctx={ctx}><Save busy={saving} onClick={() => submit({
        action:"reviewRest", week:application.week, applicationId:application.id, approve,
      }, approve ? "休息日申请已通过" : "休息日申请已驳回")}>{approve ? "确认通过" : "确认驳回"}</Save></Actions>
    </>;
  }
  return null;
}
