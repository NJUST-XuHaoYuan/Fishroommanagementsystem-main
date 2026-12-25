import { useEffect, useRef, useState } from "react";
import { Check, Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "../store";
import { authJsonHeaders, getAuthSessionExpiresAt } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

type Notice = {
  id: string;
  type: string;
  recipientUsername: string;
  notificationRole?: string;
  status: "pending" | "completed";
  approvalRequestId?: string;
  canApprove?: boolean;
};
type Detail = {
  customerId: string;
  customerName: string;
  applicantName: string;
  reason: string;
  requestedAt: string;
  status: "pending" | "approved" | "rejected";
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string;
} & ({ kind: "points"; memberName?: string; points: number } | {
  kind: "transfer" | "takeover"; fromName?: string; toName: string;
});

const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });
function when(value?: string | null) {
  const date = Date.parse(value || "");
  return Number.isFinite(date) ? dateTime.format(date) : "";
}

export function customerApprovalLabel(type: string) {
  if (type === "mini_point_approval") return "积分调整审批";
  if (type === "customer_service_approval") return "客服转移审批";
  return "";
}

// A cached list entry alone must never authorize a decision. Re-check the
// recipient, type and exact application against the private detail response.
export function customerReviewTarget(selected: Notice, fresh: Notice & { customerApproval?: Detail }, user?: { username: string; role: string } | null) {
  const item = fresh?.customerApproval;
  // The applicant may also be an administrator. Their pending task becomes
  // a read-only result when someone processes it elsewhere.
  const nowResult = selected.notificationRole === "approver" && selected.status === "pending"
    && fresh?.notificationRole === "requester" && fresh.status === "completed";
  if (!user || !item || !customerApprovalLabel(selected.type) || !selected.approvalRequestId ||
      fresh.id !== selected.id || fresh.type !== selected.type || fresh.approvalRequestId !== selected.approvalRequestId ||
      selected.recipientUsername !== user.username || fresh.recipientUsername !== user.username ||
      (!nowResult && fresh.notificationRole !== selected.notificationRole) ||
      (fresh.notificationRole !== "approver" && !(fresh.notificationRole === "requester" && fresh.status === "completed")) ||
      !item.customerId || !item.reason || !item.applicantName || !["pending", "approved", "rejected"].includes(item.status) ||
      fresh.status !== (item.status === "pending" ? "pending" : "completed")) return null;
  const points = fresh.type === "mini_point_approval";
  if (item.kind === "points") {
    if (!points || !Number.isSafeInteger(item.points) || item.points <= 0) return null;
  } else if (points || !["transfer", "takeover"].includes(item.kind) || !item.toName) return null;
  const path = points ? "mini-point-requests" : "service-owners/requests";
  const allowed = user.role === "admin" && fresh.canApprove === true && fresh.notificationRole === "approver"
    && fresh.status === "pending" && selected.status === "pending";
  return { item, reviewUrl: allowed ? `/api/customers/${path}/${encodeURIComponent(selected.approvalRequestId)}/review` : null };
}

export function CustomerApprovalNotice({ notice, onClose, onRefresh, onCloseAutoFocus }: {
  notice: Notice; onClose: () => void; onRefresh: () => void; onCloseAutoFocus: (event: Event) => void;
}) {
  const { state: { user } } = useStore();
  const [session] = useState(captureNewCustomerSession);
  const [detail, setDetail] = useState<ReturnType<typeof customerReviewTarget>>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const writer = useRef<AbortController | null>(null);
  const invalidateList = useRef(onRefresh); invalidateList.current = onRefresh;
  const current = () => isNewCustomerSessionCurrent(session, user);
  const item = detail?.item;
  const points = notice.type === "mini_point_approval";
  const name = item?.customerName || (item?.kind === "points" && item.memberName) || "未命名客户";
  const assignment = item && item.kind !== "points" ? (item.fromName || "未分配") + " → " + item.toName : "";
  const quantity = item?.kind === "points" ? item.points.toLocaleString("zh-CN") + " 积分" : "";

  useEffect(() => {
    const controller = new AbortController();
    const checkSession = () => { if (!current()) { controller.abort(); writer.current?.abort(); onClose(); } };
    const expires = getAuthSessionExpiresAt() || Date.now();
    const timeout = window.setTimeout(checkSession, Math.max(1, expires - Date.now() + 10));
    window.addEventListener("storage", checkSession);
    window.addEventListener("focus", checkSession);
    const read = async () => {
      if (!current()) return onClose();
      setError(""); setDetail(null);
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/api/notifications/detail?id=${encodeURIComponent(notice.id)}`, {
          headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        });
        const result = await response.json();
        if (!current() || controller.signal.aborted) return;
        if (!response.ok || !result.ok) throw new Error(result.error || "无法读取申请，请刷新后重试。");
        const target = customerReviewTarget(notice, result.notification, user);
        if (!target) throw new Error("审批明细与所选申请不符，请刷新后核对。");
        setDetail(target);
        if (notice.status === "pending" && target.item.status !== "pending") invalidateList.current();
      } catch (cause) {
        if (active && current()) setError(controller.signal.aborted ? "加载超时，请刷新重试。" :
          cause instanceof Error ? cause.message : "无法读取申请，请刷新后重试。");
      } finally { window.clearTimeout(timer); }
    };
    let active = true;
    void read();
    return () => {
      active = false; controller.abort(); writer.current?.abort();
      window.clearTimeout(timeout);
      window.removeEventListener("storage", checkSession);
      window.removeEventListener("focus", checkSession);
    };
  }, [refresh, notice, session]);

  async function review(action: "approve" | "reject") {
    if (!item || !detail?.reviewUrl || writer.current || !current()) return;
    const approve = action === "approve";
    const reason = note.trim();
    if (!approve && !reason) return;
    const effect = approve
      ? (item.kind === "points" ? "通过后立即增加 " + quantity + "。" : "专属客服将变更为「" + item.toName + "」。")
      : (points ? "不会增加积分。" : "原客服归属不变。");
    if (!confirmWrite(approve ? "确认通过申请？" : "确认驳回申请？", `客户「${name}」\n${effect}`) || !current()) return;
    const controller = new AbortController();
    writer.current = controller;
    setBusy(true); setError("");
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 15000);
    try {
      const response = await fetch(detail.reviewUrl, { method: "POST", headers: authJsonHeaders(), cache: "no-store",
        body: JSON.stringify({ action, note: reason }), signal: controller.signal });
      const result = await response.json().catch(() => null);
      if (!current() || controller.signal.aborted) return;
      if (!response.ok && response.status >= 400 && response.status < 500) {
        if (response.status !== 400) { setDetail(null); invalidateList.current(); }
        setError(result?.error || "审批未完成，请刷新后核对。");
        return;
      }
      const reviewed = result?.request;
      if (!response.ok || !result?.ok || reviewed?.id !== notice.approvalRequestId || reviewed.customerId !== item.customerId ||
          reviewed.status !== (approve ? "approved" : "rejected")) throw new Error();
      toast.success(approve ? (points ? "审核通过，积分已入账" : "审核通过，已转移客服") : "已驳回申请");
      onClose(); invalidateList.current();
    } catch {
      if (current() && (!controller.signal.aborted || timedOut)) {
        setDetail(null); setError("未收到确切的审批结果，请刷新明细核对后再操作。");
        invalidateList.current();
      }
    } finally {
      window.clearTimeout(timer); writer.current = null;
      if (current() && (!controller.signal.aborted || timedOut)) setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !writer.current) onClose(); }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{customerApprovalLabel(notice.type)}</DialogTitle>
        <DialogDescription>{item ? `${item.applicantName} 申请 · ${when(item.requestedAt)}` : "核对申请信息和审批状态"}</DialogDescription>
      </DialogHeader>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {!item ? error
        ? <Button type="button" variant="outline" onClick={() => setRefresh(v => v + 1)}><RefreshCw />刷新明细</Button>
        : <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" />读取申请中</p>
        : <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
          <div className="space-y-1.5 rounded-lg bg-muted/60 p-3">
            <p className="font-semibold">{name}</p>
            <p className="text-xs text-muted-foreground">档案 {item.customerId.slice(-8)}{item.kind === "points" && item.memberName && item.memberName !== name ? " · 会员 " + item.memberName : ""}</p>
            <p className="pt-1 text-base font-semibold text-primary tabular-nums">{points ? "+" + quantity : assignment}</p>
            {!points && <p className="text-xs text-muted-foreground">{item.kind === "takeover" ? "申请接手客户" : "原客服申请转交"}，已有订单保留原负责人。</p>}
          </div>
          <div><h3 className="mb-1 text-xs text-muted-foreground">申请原因</h3>
            <p className="whitespace-pre-wrap">{item.reason}</p></div>
          {detail?.reviewUrl ? <>
            <label className="grid gap-2 font-medium">审批说明（驳回时必填）
              <Textarea disabled={busy} maxLength={500} placeholder="填写驳回原因或审批说明" value={note}
                onChange={event => setNote(points ? event.target.value.replace(/[\r\n]+/g, " ") : event.target.value)} />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled={busy || !note.trim()} onClick={() => void review("reject")}><X />驳回申请</Button>
              <Button type="button" className="min-h-11" disabled={busy} onClick={() => void review("approve")}><Check />{busy ? "处理中…" : points ? "通过并入账" : "通过转移"}</Button>
            </div>
          </> : <div className="space-y-1 border-t pt-3">
            <p className="font-medium">{item.status === "pending" ? "等待管理员审批" : item.status === "approved" ? points ? "已通过，积分已入账" : "已通过，客服已转移" : "申请已驳回"}</p>
            {item.reviewedBy && <p className="text-xs text-muted-foreground">{item.reviewedBy} · {when(item.reviewedAt)}</p>}
            {item.reviewNote && <p className="whitespace-pre-wrap">{item.reviewNote}</p>}
          </div>}
        </div>}
    </DialogContent>
  </Dialog>;
}
