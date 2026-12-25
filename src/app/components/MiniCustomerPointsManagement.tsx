import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, ChevronRight, Gift, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { MemberNumber, isMemberNumber } from "./MemberNumber";
import { usePermission } from "../utils/permissions";

type PointsMember = { id: string; memberNo?: string; name: string; customerName: string; points: number };
type MemberIdentity = Pick<PointsMember, "id" | "name" | "customerName">;
type GiftEntry = { id: string; points: number; reason: string; createdAt: string; grantedBy: string };
type PointRequest = {
  id: string; customerId: string; customerName: string; memberName: string; points: number; reason: string;
  status: "pending" | "approved" | "rejected"; requestedBy: string; requestedAt: string;
  reviewedBy: string | null; reviewedAt: string | null; reviewNote: string;
};
type PointsDetail = { member: PointsMember; giftEntries: GiftEntry[]; requests: PointRequest[] };
type GiftTicket = {
  customerId: string;
  name: string;
  customerName: string;
  mutationId: string;
  points: number;
  reason: string;
};

const pointsPath = "/api/customers/mini-points";
const requestsPath = "/api/customers/mini-point-requests";
const requestStatus = { pending: "待审核", approved: "已通过", rejected: "已驳回" };
const maxGiftPoints = 1_000_000;
const maxGiftReasonLength = 100;
const writeTimeout = 15_000;
const inMemoryTickets = new Map<string, GiftTicket>();
const pointNumber = new Intl.NumberFormat("zh-CN");
const giftDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai",
});

class PointsRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function ticketKey(username: string) {
  return "fishroom-mini-point-gift-pending:" + username;
}

function validGiftPoints(points: number) {
  return Number.isSafeInteger(points) && points > 0 && points <= maxGiftPoints;
}

function readGiftTicket(key: string): GiftTicket | null {
  const inMemory = inMemoryTickets.get(key);
  if (inMemory) return inMemory;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    if (value && typeof value.customerId === "string" && value.customerId &&
      typeof value.name === "string" && typeof value.customerName === "string" &&
      typeof value.mutationId === "string" && value.mutationId &&
      validGiftPoints(value.points) && typeof value.reason === "string" &&
      value.reason.trim() && value.reason.length <= maxGiftReasonLength) return value;
  } catch {
    // A browser can disable session storage.
  }
  return null;
}

function rememberGiftTicket(key: string, ticket: GiftTicket | null) {
  if (ticket) inMemoryTickets.set(key, ticket);
  else inMemoryTickets.delete(key);
  try {
    if (ticket) window.sessionStorage.setItem(key, JSON.stringify(ticket));
    else window.sessionStorage.removeItem(key);
  } catch {
    // The current app instance still retains the ticket in memory.
  }
}

function recipientName(member: Pick<MemberIdentity, "name" | "customerName">) {
  return member.customerName && member.customerName !== member.name
    ? `${member.customerName}（会员昵称：${member.name}）` : member.name || member.customerName;
}

function contactDetails(customer?: Customer) {
  if (!customer) return "";
  return [
    customer.phone && `手机 ${customer.phone}`,
    customer.wechat && `微信 ${customer.wechat}`,
    customer.douyin && `抖音 ${customer.douyin}`,
  ].filter(Boolean).join(" · ");
}

function isPointsMember(value: Partial<PointsMember> | null): value is PointsMember {
  return Boolean(value && typeof value.id === "string" && value.id &&
    typeof value.name === "string" && typeof value.customerName === "string" &&
    typeof value.points === "number" && Number.isSafeInteger(value.points) && value.points >= 0);
}

function isGiftEntry(value: Partial<GiftEntry> | null): value is GiftEntry {
  return Boolean(value && typeof value.id === "string" && value.id &&
    typeof value.points === "number" && validGiftPoints(value.points) &&
    typeof value.reason === "string" && typeof value.createdAt === "string" && typeof value.grantedBy === "string");
}

function isPointRequest(value: Partial<PointRequest> | null): value is PointRequest {
  return Boolean(value && typeof value.id === "string" && value.id && typeof value.customerId === "string" && value.customerId &&
    typeof value.customerName === "string" && typeof value.memberName === "string" && validGiftPoints(Number(value.points)) && typeof value.points === "number" &&
    typeof value.reason === "string" && ["pending", "approved", "rejected"].includes(String(value.status)) &&
    typeof value.requestedBy === "string" && typeof value.requestedAt === "string" &&
    (value.reviewedBy === null || typeof value.reviewedBy === "string") && (value.reviewedAt === null || typeof value.reviewedAt === "string") && typeof value.reviewNote === "string");
}

function requestDate(value: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? giftDate.format(new Date(value)) : "时间未记录";
}

function ticketOutcome(result: PointsDetail, attempt: GiftTicket) {
  const request = result.requests.find(item => item.id === attempt.mutationId && item.customerId === attempt.customerId && item.points === attempt.points && item.reason === attempt.reason);
  if (request) return request.status;
  return result.giftEntries.some(item => item.id === attempt.mutationId && item.points === attempt.points && item.reason === attempt.reason) ? "approved" : null;
}

async function pointsResponse(response: Response, fallback: string) {
  const body = await response.json().catch(() => null);
  if (response.status === 401) throw new PointsRequestError("登录已过期，请重新登录。", response.status);
  if (!response.ok || body?.ok !== true) {
    throw new PointsRequestError(typeof body?.error === "string" ? body.error : fallback, response.status);
  }
  return body;
}

function parseDetail(body: { member?: PointsMember; giftEntries?: unknown; requests?: unknown }, customerId: string): PointsDetail {
  if (!isPointsMember(body.member ?? null) || body.member?.id !== customerId ||
    !Array.isArray(body.giftEntries) || !body.giftEntries.every(isGiftEntry) ||
    !Array.isArray(body.requests) || !body.requests.every(item => isPointRequest(item) && item.customerId === customerId)) {
    throw new Error("会员积分资料与当前档案不一致，请刷新重试。");
  }
  return { member: body.member, giftEntries: body.giftEntries, requests: body.requests as PointRequest[] };
}

export function MiniCustomerPointsManagement({ customers }: { customers: Customer[] }) {
  const { state } = useStore();
  const permission = usePermission("customers");
  if (!permission.canUpdate) return null;
  const sessionKey = JSON.stringify([state.user?.username, state.user?.role, captureNewCustomerSession()?.key]);
  return <PointsManagementSession key={sessionKey} customers={customers} />;
}

function PointsManagementSession({ customers }: { customers: Customer[] }) {
  const { state } = useStore();
  const user = state.user;
  const permission = usePermission("customers");
  const [tab, setTab] = useState<"members" | "review">("members");
  const [reviewBusy, setReviewBusy] = useState(false);
  const storageKey = ticketKey(user?.username ?? "");
  const [ticket, setTicket] = useState(() => readGiftTicket(storageKey));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [members, setMembers] = useState<PointsMember[]>([]);
  const [chosen, setChosen] = useState<MemberIdentity | null>(null);
  const [detail, setDetail] = useState<PointsDetail | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [pointsDraft, setPointsDraft] = useState("");
  const [reasonDraft, setReasonDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const firstResult = useRef<HTMLButtonElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const readController = useRef<AbortController | null>(null);
  const writeController = useRef<AbortController | null>(null);
  const pendingTicket = useRef(ticket);
  const searchId = useId();
  const pointsHint = useId();
  const customersById = useMemo(() => new Map(customers.map((customer) => [customer.id, customer])), [customers]);
  const memberId = ticket?.customerId ?? chosen?.id;
  const member = detail?.member ?? chosen ?? ticket;

  const setPendingTicket = useCallback((next: GiftTicket | null) => {
    pendingTicket.current = next;
    rememberGiftTicket(storageKey, next);
    setTicket(next);
  }, [storageKey]);

  const finishGift = useCallback((result: PointsDetail, attempt: GiftTicket) => {
    const outcome = ticketOutcome(result, attempt);
    if (!outcome) throw new Error("暂时无法确认申请状态，请重试确认。");
    setChosen(result.member);
    setDetail(result);
    setPendingTicket(null);
    setPointsDraft("");
    setReasonDraft("");
    setSaveError("");
    window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
    if (outcome === "pending") toast.success("申请已提交，管理员可在站内信审批，通过后积分入账");
    else if (outcome === "approved") toast.success(`申请已通过，${pointNumber.format(attempt.points)} 积分已入账`);
    else toast.info("申请已被驳回，积分未入账");
  }, [setPendingTicket]);

  useEffect(() => () => {
    writeController.current?.abort();
    writeController.current = null;
  }, []);

  useEffect(() => {
    if (!open || !memberId) return;
    detailHeading.current?.focus();
  }, [open, memberId]);

  useEffect(() => {
    if (!open || !permission.canUpdate || tab !== "members" || writeController.current) return;
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    readController.current = controller;
    setLoading(true);
    setLoadError("");

    const load = async () => {
      try {
        if (!isNewCustomerSessionCurrent(session, user)) throw new Error("登录状态已变化，请重新登录。");
        const url = memberId
          ? `${pointsPath}/${encodeURIComponent(memberId)}`
          : `${pointsPath}?${new URLSearchParams({ query: query.trim() })}`;
        const response = await fetch(url, { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal });
        const body = await pointsResponse(response, "积分资料加载失败，请重试。");
        if (controller.signal.aborted || !isNewCustomerSessionCurrent(session, user)) return;
        if (memberId) {
          const result = parseDetail(body, memberId);
          const attempt = pendingTicket.current;
          // A previous write may have committed even though its response was lost.
          if (attempt?.customerId === memberId && ticketOutcome(result, attempt)) {
            finishGift(result, attempt);
          } else {
            setDetail(result);
          }
        } else {
          if (!Array.isArray(body.members) || !body.members.every(isPointsMember)) throw new Error("会员列表格式有误，请刷新重试。");
          setMembers(body.members);
        }
      } catch (cause) {
        if (!controller.signal.aborted && isNewCustomerSessionCurrent(session, user)) {
          setLoadError(cause instanceof TypeError ? "网络连接失败，请检查网络后重试。" :
            cause instanceof Error ? cause.message : "积分资料加载失败，请重试。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    const timer = window.setTimeout(() => void load(), !memberId && query.trim() ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [open, user, memberId, query, loadAttempt, finishGift, permission.canUpdate, tab]);

  const changeOpen = (nextOpen: boolean) => {
    if (writeController.current || reviewBusy) return;
    if (nextOpen) {
      setTab("members");
      setQuery("");
      setMembers([]);
      setChosen(null);
      setDetail(null);
      setLoading(true);
      setLoadError("");
      setPointsDraft("");
      setReasonDraft("");
      setSaveError("");
    }
    setOpen(nextOpen);
  };

  const choose = (nextMember: PointsMember) => {
    setChosen(nextMember);
    setDetail(null);
    setLoading(true);
    setSaveError("");
  };

  const back = () => {
    setChosen(null);
    setDetail(null);
    setLoading(true);
    setPointsDraft("");
    setReasonDraft("");
    setSaveError("");
    requestAnimationFrame(() => search.current?.focus());
  };

  const sendGift = async (attempt: GiftTicket) => {
    if (writeController.current || !permission.canUpdate) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, user)) {
      setSaveError("登录状态已变化，请重新登录。");
      return;
    }
    const controller = new AbortController();
    writeController.current = controller;
    readController.current?.abort();
    setLoading(false);
    setLoadError("");
    setSaving(true);
    setSaveError("");
    setPendingTicket(attempt);
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, writeTimeout);

    try {
      const response = await fetch(`${pointsPath}/${encodeURIComponent(attempt.customerId)}`, {
        method: "POST", headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ points: attempt.points, reason: attempt.reason, mutationId: attempt.mutationId }),
      });
      const body = await pointsResponse(response, "暂时无法确认申请提交结果。");
      const result = parseDetail(body, attempt.customerId);
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session, user)) return;
      finishGift(result, attempt);
    } catch (cause) {
      if ((!controller.signal.aborted || timedOut) && isNewCustomerSessionCurrent(session, user)) {
        if (cause instanceof PointsRequestError && [400, 403, 404, 409].includes(cause.status)) {
          setPendingTicket(null);
          setSaveError(cause.message);
          if (!chosen) {
            setChosen({ id: attempt.customerId, name: attempt.name, customerName: attempt.customerName });
            setLoadAttempt((count) => count + 1);
          }
        } else {
          setSaveError("未收到申请结果。请重试确认，系统会使用原申请编号，不会重复申请。");
        }
      }
    } finally {
      window.clearTimeout(timeout);
      if (writeController.current === controller) {
        writeController.current = null;
        setSaving(false);
      }
    }
  };

  const points = Number(pointsDraft.trim());
  const pointsAreValid = /^\d+$/.test(pointsDraft.trim()) && validGiftPoints(points);
  const reason = reasonDraft.trim();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || ticket || saving || !pointsAreValid || !reason || reason.length > maxGiftReasonLength) return;
    const { id, name, customerName } = detail.member;
    const identity = [
      isMemberNumber(detail.member.memberNo) && `会员编号 ${detail.member.memberNo}`,
      contactDetails(customersById.get(id)) || `档案 ${id.slice(-8)}`,
    ].filter(Boolean).join("\n");
    if (!confirmWrite("提交积分赠送申请？", `会员：${recipientName({ name, customerName })}\n${identity}\n积分：${pointNumber.format(points)}\n原因：${reason}\n管理员审核通过后才会增加积分。`)) return;
    let mutationId: string;
    try {
      mutationId = createOrderFollowupMutationId();
    } catch {
      setSaveError("当前浏览器无法生成申请编号，请更换浏览器后重试。");
      return;
    }
    void sendGift({ customerId: id, name, customerName, mutationId, points, reason });
  };

  if (!permission.canUpdate) return null;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0">
          <Gift className="size-3.5" aria-hidden="true" /> 积分管理
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>积分管理</DialogTitle>
          <DialogDescription>额外赠送须经管理员审核通过后生效，订单自动积分不受影响。</DialogDescription>
        </DialogHeader>

        {permission.isAdmin && <div className="flex gap-1 rounded-md bg-muted p-1" role="tablist" aria-label="积分管理分类">
          {([["members", "会员积分"], ["review", "待审核"]] as const).map(([value, label]) => <Button key={value} type="button" role="tab" aria-selected={tab === value} variant="ghost" className={`min-h-11 flex-1 ${tab === value ? "bg-background font-semibold shadow-sm hover:bg-background" : "text-muted-foreground"}`} disabled={saving || reviewBusy || Boolean(ticket)} onClick={() => setTab(value)}>{label}</Button>)}
        </div>}
        {tab === "review" && permission.isAdmin ? <PointRequestReview customersById={customersById} onBusyChange={setReviewBusy} onDetail={result => {
          if (result.member.id === memberId) setDetail(result);
          setMembers(current => current.map(item => item.id === result.member.id ? result.member : item));
        }} /> : !memberId ? (
          <section className="space-y-3" aria-label="查找会员">
            <div className="grid gap-1.5">
              <label htmlFor={searchId} className="text-sm font-medium">搜索会员</label>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id={searchId} ref={search} className="min-h-11 pl-9 pr-11" value={query} placeholder="会员编号、昵称、客户名、申请编号或联系方式"
                  autoComplete="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || !firstResult.current || !["ArrowDown", "Enter"].includes(event.key)) return;
                    event.preventDefault();
                    firstResult.current.focus();
                  }} />
                {query && <Button type="button" variant="ghost" size="icon" aria-label="清除会员搜索"
                  className="absolute inset-y-0 right-0 h-full w-11" onClick={() => { setQuery(""); search.current?.focus(); }}>
                  <X className="size-4" aria-hidden="true" />
                </Button>}
              </div>
            </div>
            {loading && <p role="status" className="text-sm text-muted-foreground">正在查找会员…</p>}
            {loadError && <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">{loadError}</p>
              <Button type="button" variant="outline" onClick={() => setLoadAttempt((count) => count + 1)}>重试</Button>
            </div>}
            {!loading && !loadError && (members.length ? (
              <ul aria-label="匹配的会员" className="max-h-[min(20rem,50dvh)] divide-y overflow-y-auto overscroll-contain rounded-md border">
                {members.map((item, index) => (
                  <li key={item.id}>
                    <button ref={index === 0 ? firstResult : undefined} type="button"
                      className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      onClick={() => choose(item)}>
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-medium">{recipientName(item)}</span>
                        <MemberNumber value={item.memberNo} />
                        <span className="block break-words text-xs text-muted-foreground">{contactDetails(customersById.get(item.id)) || `档案 ${item.id.slice(-8)}`}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums">
                        {pointNumber.format(item.points)} 积分 <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p role="status" className="text-sm text-muted-foreground">{query.trim() ? "没有找到匹配的会员。" : "暂无已开通的会员。"}</p>)}
          </section>
        ) : (
          <section className="space-y-4" aria-label="会员积分详情" aria-busy={loading || saving}>
            {!ticket && <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={back}>
              <ArrowLeft className="size-4" aria-hidden="true" /> 返回会员列表
            </Button>}
            {member && <div className="flex items-start justify-between gap-3 rounded-md border bg-muted/40 p-3">
              <div className="min-w-0">
                <h3 ref={detailHeading} tabIndex={-1} className="break-words font-semibold">{recipientName(member)}</h3>
                <MemberNumber value={detail?.member.memberNo} />
                <p className="mt-1 break-words text-xs text-muted-foreground">{contactDetails(customersById.get(memberId)) || `档案 ${memberId.slice(-8)}`}</p>
              </div>
              {detail && <div className="shrink-0 text-right">
                <p className="text-xs text-muted-foreground">积分余额</p>
                <p className="text-xl font-semibold tabular-nums">{pointNumber.format(detail.member.points)}</p>
              </div>}
            </div>}

            {loading && <p role="status" className="text-sm text-muted-foreground">正在读取会员积分…</p>}
            {loadError && !ticket && <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">{loadError}</p>
              <Button type="button" variant="outline" onClick={() => setLoadAttempt((count) => count + 1)}>重新读取</Button>
            </div>}
            {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}

            {ticket ? (
              <div className="space-y-2 rounded-md border p-3">
                <h3 className="font-medium">{saving ? "正在提交申请…" : "待确认的申请"}</h3>
                <p className="text-sm"><strong>+{pointNumber.format(ticket.points)} 积分</strong> · {ticket.reason}</p>
                {!saving && <Button type="button" className="min-h-11" onClick={() => void sendGift(ticket)}>重试确认</Button>}
              </div>
            ) : detail && !loadError && (
              <form className="space-y-3 border-t pt-4" onSubmit={submit}>
                <h3 className="font-medium">申请赠送积分</h3>
                <p className="text-sm text-muted-foreground">提交后等待管理员审核，待审核和已驳回的申请不计入余额。</p>
                <label className="grid gap-1.5 text-sm font-medium">
                  赠送积分数
                  <Input className="min-h-11 sm:w-44" inputMode="numeric" autoComplete="off" value={pointsDraft}
                    aria-invalid={Boolean(pointsDraft) && !pointsAreValid} aria-describedby={pointsHint}
                    onChange={(event) => setPointsDraft(event.target.value)} />
                </label>
                <p id={pointsHint} className="text-xs text-muted-foreground">填写 1–{pointNumber.format(maxGiftPoints)} 的整数。</p>
                <label className="grid gap-1.5 text-sm font-medium">
                  赠送原因
                  <Input className="min-h-11" value={reasonDraft} maxLength={maxGiftReasonLength} placeholder="例如活动奖励，会员可见"
                    onChange={(event) => setReasonDraft(event.target.value)} />
                </label>
                <Button type="submit" className="min-h-11" disabled={loading || saving || !pointsAreValid || !reason}>提交申请</Button>
              </form>
            )}

            {detail && <section className="space-y-2 border-t pt-4" aria-label="积分申请历史">
              <h3 className="font-medium">申请历史</h3>
              {detail.requests.length ? <ul className="divide-y">{detail.requests.map(request => <li key={request.id} className="space-y-1.5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2"><strong className="tabular-nums">+{pointNumber.format(request.points)} 积分</strong><span className="rounded border px-2 py-0.5 text-xs">{requestStatus[request.status]}</span></div>
                <p className="break-words">{request.reason}</p><p className="text-xs text-muted-foreground">{request.requestedBy} · {requestDate(request.requestedAt)}</p>
                {request.status !== "pending" && <p className="text-xs text-muted-foreground">{request.reviewedBy || "管理员"} · {requestDate(request.reviewedAt)}{request.status === "rejected" ? " · 未入账" : " · 已入账"}</p>}
                {request.reviewNote && <p className="break-words text-sm">审核说明：{request.reviewNote}</p>}
              </li>)}</ul> : <p className="text-sm text-muted-foreground">暂无积分申请。</p>}
            </section>}
            {detail && <section className="space-y-2 border-t pt-4" aria-label="赠送记录">
              <h3 className="font-medium">已入账赠送记录</h3>
              {detail.giftEntries.length ? (
                <ul className="divide-y">
                  {detail.giftEntries.map((entry) => (
                    <li key={entry.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                      <div className="min-w-0">
                        <p className="break-words">{entry.reason}</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          <time dateTime={entry.createdAt}>{Number.isFinite(Date.parse(entry.createdAt)) ? giftDate.format(new Date(entry.createdAt)) : ""}</time>
                          {entry.grantedBy && ` · ${entry.grantedBy}`}
                        </p>
                      </div>
                      <span className="shrink-0 font-medium tabular-nums">+{pointNumber.format(entry.points)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">暂无赠送记录。</p>}
            </section>}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PointRequestReview({ customersById, onBusyChange, onDetail }: {
  customersById: Map<string, Customer>; onBusyChange: (busy: boolean) => void; onDetail: (detail: PointsDetail) => void;
}) {
  const { state } = useStore();
  const user = state.user;
  const [requests, setRequests] = useState<PointRequest[]>([]);
  const [selected, setSelected] = useState<PointRequest | null>(null);
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [balance, setBalance] = useState<number | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [uncertainAction, setUncertainAction] = useState<"approve" | "reject" | null>(null);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const noteId = useId();
  const pending = requests.filter(item => item.status === "pending");
  const visible = pending.filter(item => [item.customerName, item.memberName, item.requestedBy, item.reason, contactDetails(customersById.get(item.customerId))].join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useEffect(() => { alive.current = true; return () => { alive.current = false; read.current?.abort(); write.current?.abort(); }; }, []);
  useEffect(() => {
    if (user?.role !== "admin") return;
    const session = captureNewCustomerSession(), controller = new AbortController();
    read.current = controller;
    const current = () => alive.current && !controller.signal.aborted && isNewCustomerSessionCurrent(session, user);
    setLoading(true); setError("");
    void (async () => {
      try {
        if (!current()) throw new Error("登录状态已变化，请重新登录。");
        const response = await fetch(requestsPath, { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal });
        const body = await pointsResponse(response, "积分申请读取失败，请重试。");
        if (!Array.isArray(body.requests) || !body.requests.every(isPointRequest)) throw new Error("积分申请格式有误，请刷新重试。");
        if (current()) { setRequests(body.requests); setSelected(previous => previous ? body.requests.find((item: PointRequest) => item.id === previous.id) || previous : null); }
      } catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : "读取失败，请重试。"); }
      finally { if (current()) setLoading(false); }
    })();
    return () => controller.abort();
  }, [refresh, user]);

  const completeReview = async (request: PointRequest, controller: AbortController, current: () => boolean) => {
    setSelected(request); setUncertain(false); setUncertainAction(null); setError("");
    setRequests(items => items.map(item => item.id === request.id ? request : item));
    window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
    toast.success(request.status === "approved" ? "审核通过，积分已入账" : "已驳回，积分未入账");
    try {
      const response = await fetch(`${pointsPath}/${encodeURIComponent(request.customerId)}`, { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal });
      const result = parseDetail(await pointsResponse(response, "积分余额读取失败。"), request.customerId);
      if (current()) { setBalance(result.member.points); onDetail(result); }
    } catch { if (current()) setError("审核结果已保存，积分余额暂未读取到；可返回会员积分刷新查看。"); }
  };

  const review = async (action: "approve" | "reject") => {
    if (!selected || selected.status !== "pending" || write.current || user?.role !== "admin" || (uncertainAction && uncertainAction !== action)) return;
    if (action === "reject" && !note.trim()) { setError("请填写驳回说明。"); document.getElementById(noteId)?.focus(); return; }
    if (note.trim().length > 500) { setError("审核说明最多 500 字。"); return; }
    if (!confirmWrite(action === "approve" ? "通过积分赠送申请？" : "驳回积分赠送申请？", `${selected.customerName || selected.memberName}\n${pointNumber.format(selected.points)} 积分 · ${selected.reason}\n${action === "approve" ? "通过后积分立即入账。" : "驳回后不增加积分。"}`)) return;
    const request = selected, session = captureNewCustomerSession(), controller = new AbortController();
    const current = () => alive.current && !controller.signal.aborted && isNewCustomerSessionCurrent(session, user);
    if (!current()) { setError("登录状态已变化，请重新登录。"); return; }
    write.current = controller; read.current?.abort(); setLoading(false); setBusy(true); onBusyChange(true); setError("");
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, writeTimeout);
    try {
      // Reconcile an unknown previous result before permitting another decision.
      if (uncertain) {
        const response = await fetch(`${pointsPath}/${encodeURIComponent(request.customerId)}`, { headers: authJsonHeaders(), cache: "no-store", signal: controller.signal });
        const detail = parseDetail(await pointsResponse(response, "暂时无法确认上次审核结果。"), request.customerId);
        const existing = detail.requests.find(item => item.id === request.id);
        if (!existing) throw new Error("暂时无法确认上次审核结果，请刷新申请列表。");
        if (!current()) return;
        if (existing.status !== "pending") { setBalance(detail.member.points); onDetail(detail); await completeReview(existing, controller, current); return; }
      }
      const response = await fetch(`${requestsPath}/${encodeURIComponent(request.id)}/review`, {
        method: "POST", headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ action, note: note.trim() }),
      });
      const body = await pointsResponse(response, "暂时无法确认审核结果。");
      if (!isPointRequest(body.request) || body.request.id !== request.id || body.request.customerId !== request.customerId || body.request.status === "pending") throw new Error("审核结果不完整，请刷新后确认。");
      if (current()) await completeReview(body.request, controller, current);
    } catch (cause) {
      if (alive.current && (!controller.signal.aborted || timedOut) && isNewCustomerSessionCurrent(session, user)) {
        const known = cause instanceof PointsRequestError && [400, 401, 403, 404, 409].includes(cause.status);
        setUncertain(!known); setUncertainAction(known ? null : action);
        setError(known ? cause.message : "未收到审核结果。再次操作会先核对上次结果，避免重复入账。");
      }
    } finally {
      window.clearTimeout(timer);
      if (write.current === controller) { write.current = null; if (alive.current) { setBusy(false); onBusyChange(false); } }
    }
  };
  if (user?.role !== "admin") return null;
  return <section className="space-y-4" aria-label="积分待审核" aria-busy={busy || loading}>
    {selected ? <>
      <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => { setSelected(null); setNote(""); setBalance(null); setUncertain(false); setUncertainAction(null); setRefresh(value => value + 1); }}><ArrowLeft className="size-4" />返回待审核列表</Button>
      <div className="space-y-2 border-b pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="min-w-0 break-words font-semibold">{recipientName({ name: selected.memberName, customerName: selected.customerName })}</h3><span className="rounded border px-2 py-1 text-xs">{requestStatus[selected.status]}</span></div>
        <p className="break-words text-xs text-muted-foreground">{contactDetails(customersById.get(selected.customerId)) || `档案 ${selected.customerId.slice(-8)}`}</p>
        <p className="text-lg font-semibold tabular-nums">申请赠送 {pointNumber.format(selected.points)} 积分</p>
        <p className="whitespace-pre-wrap break-words text-sm">{selected.reason}</p>
        <p className="text-xs text-muted-foreground">申请人：{selected.requestedBy} · {requestDate(selected.requestedAt)}</p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {selected.status === "pending" ? <>
        <label htmlFor={noteId} className="grid gap-1.5 text-sm font-medium">审核说明 <span className="font-normal text-muted-foreground">驳回时必填，通过时选填</span><Textarea id={noteId} disabled={busy || uncertain} maxLength={500} value={note} onChange={event => setNote(event.target.value)} placeholder="填写审核说明" /></label>
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" className="min-h-11" disabled={busy || !note.trim() || uncertainAction === "approve"} onClick={() => void review("reject")}><X className="size-4" />{uncertainAction === "reject" ? "重试确认驳回" : "驳回申请"}</Button><Button type="button" className="min-h-11" disabled={busy || uncertainAction === "reject"} onClick={() => void review("approve")}><Check className="size-4" />{busy ? "正在核对…" : uncertain ? "重试确认通过" : "通过并入账"}</Button></div>
      </> : <div className="space-y-2 text-sm"><p>{selected.status === "approved" ? "积分已入账。" : "申请已驳回，积分未入账。"}</p><p className="text-muted-foreground">{selected.reviewedBy || "管理员"} · {requestDate(selected.reviewedAt)}</p>{selected.reviewNote && <p className="break-words">审核说明：{selected.reviewNote}</p>}{balance !== null && <p>当前积分余额：<strong className="tabular-nums">{pointNumber.format(balance)}</strong></p>}</div>}
    </> : <>
      <div className="flex items-center justify-between gap-2"><h3 className="font-medium">待审核申请{!loading && ` ${pending.length} 笔`}</h3><Button type="button" variant="ghost" aria-label="刷新积分申请" disabled={loading || busy} onClick={() => setRefresh(value => value + 1)}><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /></Button></div>
      <Input aria-label="搜索积分申请" className="min-h-11" value={query} onChange={event => setQuery(event.target.value)} placeholder="客户、会员昵称、申请人或原因" />
      {loading && <p role="status" className="text-sm text-muted-foreground">正在读取申请…</p>}
      {error && <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{error}</p><Button type="button" variant="outline" onClick={() => setRefresh(value => value + 1)}>重试</Button></div>}
      {!loading && !error && (visible.length ? <ul className="divide-y border-y">{visible.map(request => <li key={request.id}><button type="button" className="flex min-h-20 w-full items-center gap-3 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring" onClick={() => { setSelected(request); setNote(""); setError(""); setBalance(null); setUncertain(false); setUncertainAction(null); }}>
        <span className="min-w-0 flex-1 space-y-1"><strong className="block break-words text-sm">{recipientName({ name: request.memberName, customerName: request.customerName })}</strong><span className="block break-words text-sm">{request.reason}</span><span className="block text-xs text-muted-foreground">{request.requestedBy} · {requestDate(request.requestedAt)}</span></span><span className="shrink-0 text-sm font-medium tabular-nums">+{pointNumber.format(request.points)}</span><ChevronRight className="size-4 shrink-0" /></button></li>)}</ul> : <p role="status" className="py-5 text-sm text-muted-foreground">{query.trim() ? "没有匹配的待审核申请。" : "暂无待审核申请。通过或驳回后的结果可在会员申请历史查看。"}</p>)}
    </>}
  </section>;
}
