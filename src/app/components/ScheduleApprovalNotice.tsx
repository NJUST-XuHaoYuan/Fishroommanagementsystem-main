import { Check, Loader2, RefreshCw, X } from "lucide-react";
import { displayDay, monday, scheduleRequestId, siteNames, type RestApplication } from "../utils/staffSchedule";
import { InboxChangeImpact } from "./ScheduleChangeImpact";
import { confirmWrite } from "../utils/writeConfirm";
import { useApprovalNotice, type ApprovalDialogProps, type Notice } from "./useApprovalNotice";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

type ScheduleDetail = Omit<RestApplication, "personId"> & { reviewedAt?: string };
export const REST_NOTICE = "schedule_rest_approval";

function validDate(day: string) {
  return /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day;
}

export function scheduleReviewTarget(selected: Notice, fresh: Notice & { scheduleApproval?: ScheduleDetail },
  user?: { username: string; role: string } | null) {
  const item = fresh?.scheduleApproval;
  if (!user || !item || selected.type !== REST_NOTICE || fresh.type !== selected.type ||
      fresh.id !== selected.id || selected.recipientUsername !== user.username || fresh.recipientUsername !== user.username ||
      !item.id || item.id !== selected.approvalRequestId || item.id !== fresh.approvalRequestId ||
      !["pending", "approved", "rejected"].includes(item.status) || fresh.status !== (item.status === "pending" ? "pending" : "completed") ||
      (fresh.notificationRole === "approver" ? user.role !== "admin" : fresh.notificationRole !== "requester" || fresh.status !== "completed") ||
      !item.name || !["nanjing", "jiangyin"].includes(item.siteId) || !validDate(item.week) ||
      !Array.isArray(item.addDates) || !Array.isArray(item.removeDates)) return null;
  const dates = [...item.addDates, ...item.removeDates];
  if (!dates.length || dates.length !== new Set(dates).size || !dates.every(day => validDate(day) && monday(day) === item.week)) return null;
  return { item, canReview: fresh.status === "pending" && selected.status === "pending" && fresh.canApprove === true &&
    selected.notificationRole === "approver" && fresh.notificationRole === "approver" };
}

function days(values: string[]) {
  return values.map(day => day.slice(0, 4) + " 年 " + displayDay(day)).join("、");
}

export function ScheduleApprovalNotice(props: ApprovalDialogProps) {
  const { detail, error, busy, submit, refresh, close } = useApprovalNotice(props, scheduleReviewTarget);
  const item = detail?.item;
  const changes = item ? [
    { label: "改为休息", dates: item.addDates },
    { label: "改为上班", dates: item.removeDates },
  ].filter(row => row.dates.length) : [];

  async function review(approve: boolean) {
    if (!item || !detail?.canReview || busy) return;
    const summary = [item.name + " · " + siteNames[item.siteId], ...changes.map(row => row.label + "  " + days(row.dates))];
    if (!confirmWrite(approve ? "确认通过并更新排班？" : "确认驳回并保留原排班？", summary.join("\n"))) return;
    await submit("/api/schedule", {
      action: "reviewRest", requestId: scheduleRequestId(), applicationId: item.id, week: item.week, approve,
    }, approve ? "已通过申请并更新排班" : "已驳回申请，原排班不变", result => typeof result.replayed === "boolean");
  }

  return <Dialog open onOpenChange={close}>
    <DialogContent onCloseAutoFocus={props.onCloseAutoFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>休息日调整审批</DialogTitle>
        <DialogDescription>{item ? item.name + " · " + siteNames[item.siteId] : "核对休息日变更与申请原因"}</DialogDescription>
      </DialogHeader>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {!item ? error
        ? <Button type="button" variant="outline" onClick={refresh}><RefreshCw />刷新明细</Button>
        : <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" />读取申请中</p>
        : <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
          <dl className="space-y-3 rounded-lg bg-muted/60 p-3">
            {changes.map(row => <div key={row.label} className="grid grid-cols-[5rem_1fr] gap-2">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="space-y-1 font-semibold tabular-nums">
                {row.dates.map(day => <p key={day}>{days([day])}</p>)}
              </dd>
            </div>)}
          </dl>
          {detail?.canReview && <InboxChangeImpact key={item.id} id={item.id} week={item.week} />}
          <div><h3 className="mb-1 text-xs text-muted-foreground">申请原因</h3>
            <p className="whitespace-pre-wrap">{item.reason || "未填写"}</p></div>
          {detail?.canReview ? <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void review(false)}><X />驳回申请</Button>
            <Button type="button" disabled={busy} onClick={() => void review(true)}><Check />{busy ? "处理中…" : "通过并更新排班"}</Button>
          </div> : <p className="border-t pt-3 font-medium">
            {item.status === "approved" ? "已通过并更新排班" : item.status === "rejected" ? "已驳回，原排班不变" : "等待管理员审批"}
          </p>}
        </div>}
    </DialogContent>
  </Dialog>;
}
