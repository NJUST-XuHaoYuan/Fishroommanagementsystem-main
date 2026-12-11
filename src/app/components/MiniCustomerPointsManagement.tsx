import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, Gift, Search, X } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";

type PointsMember = { id: string; name: string; customerName: string; points: number };
type MemberIdentity = Pick<PointsMember, "id" | "name" | "customerName">;
type GiftEntry = { id: string; points: number; reason: string; createdAt: string; grantedBy: string };
type PointsDetail = { member: PointsMember; giftEntries: GiftEntry[] };
type GiftTicket = {
  customerId: string;
  name: string;
  customerName: string;
  mutationId: string;
  points: number;
  reason: string;
};

const pointsPath = "/api/customers/mini-points";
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

async function pointsResponse(response: Response, fallback: string) {
  const body = await response.json().catch(() => null);
  if (response.status === 401) throw new PointsRequestError("登录已过期，请重新登录。", response.status);
  if (!response.ok || body?.ok !== true) {
    throw new PointsRequestError(typeof body?.error === "string" ? body.error : fallback, response.status);
  }
  return body;
}

function parseDetail(body: { member?: PointsMember; giftEntries?: unknown }, customerId: string): PointsDetail {
  if (!isPointsMember(body.member ?? null) || body.member?.id !== customerId ||
    !Array.isArray(body.giftEntries) || !body.giftEntries.every(isGiftEntry)) {
    throw new Error("会员积分资料与当前档案不一致，请刷新重试。");
  }
  return { member: body.member, giftEntries: body.giftEntries };
}

export function MiniCustomerPointsManagement({ customers }: { customers: Customer[] }) {
  const { state } = useStore();
  const user = state.user;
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
    setChosen(result.member);
    setDetail(result);
    setPendingTicket(null);
    setPointsDraft("");
    setReasonDraft("");
    setSaveError("");
    toast.success(`已赠送 ${pointNumber.format(attempt.points)} 积分`);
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
    if (!open || user?.role !== "admin" || writeController.current) return;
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
          if (attempt?.customerId === memberId && result.giftEntries.some((entry) =>
            entry.id === attempt.mutationId && entry.points === attempt.points && entry.reason === attempt.reason)) {
            finishGift(result, attempt);
          } else {
            setDetail(result);
          }
        } else {
          if (!Array.isArray(body.members) || !body.members.every(isPointsMember)) throw new Error("会员列表格式有误，请刷新重试。");
          setMembers(body.members);
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setLoadError(cause instanceof TypeError ? "网络连接失败，请检查网络后重试。" :
            cause instanceof Error ? cause.message : "积分资料加载失败，请重试。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    const timer = window.setTimeout(() => void load(), !memberId && query.trim() ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [open, user, memberId, query, loadAttempt, finishGift]);

  const changeOpen = (nextOpen: boolean) => {
    if (writeController.current) return;
    if (nextOpen) {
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
    if (writeController.current || user?.role !== "admin") return;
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
      const body = await pointsResponse(response, "暂时无法确认赠送积分结果。");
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
          setSaveError("未收到赠送结果。请重试确认，系统会使用原来的赠送编号。");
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
    const identity = contactDetails(customersById.get(id)) || `档案 ${id.slice(-8)}`;
    if (!confirmWrite("确认赠送积分？", `会员：${recipientName({ name, customerName })}\n${identity}\n积分：${pointNumber.format(points)}\n原因：${reason}`)) return;
    let mutationId: string;
    try {
      mutationId = createOrderFollowupMutationId();
    } catch {
      setSaveError("当前浏览器无法生成赠送编号，请更换浏览器后重试。");
      return;
    }
    void sendGift({ customerId: id, name, customerName, mutationId, points, reason });
  };

  if (user?.role !== "admin") return null;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0">
          <Gift className="size-3.5" aria-hidden="true" /> 积分管理
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>积分管理</DialogTitle>
          <DialogDescription>查看会员积分余额和赠送记录。</DialogDescription>
        </DialogHeader>

        {!memberId ? (
          <section className="space-y-3" aria-label="查找会员">
            <div className="grid gap-1.5">
              <label htmlFor={searchId} className="text-sm font-medium">搜索会员</label>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id={searchId} ref={search} className="min-h-11 pl-9 pr-11" value={query} placeholder="昵称、客户名、申请编号或联系方式"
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
                <h3 className="font-medium">{saving ? "正在赠送积分…" : "待确认的赠送"}</h3>
                <p className="text-sm"><strong>+{pointNumber.format(ticket.points)} 积分</strong> · {ticket.reason}</p>
                {!saving && <Button type="button" className="min-h-11" onClick={() => void sendGift(ticket)}>重试确认</Button>}
              </div>
            ) : detail && !loadError && (
              <form className="space-y-3 border-t pt-4" onSubmit={submit}>
                <h3 className="font-medium">赠送积分</h3>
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
                <Button type="submit" className="min-h-11" disabled={loading || saving || !pointsAreValid || !reason}>赠送积分</Button>
              </form>
            )}

            {detail && <section className="space-y-2 border-t pt-4" aria-label="赠送记录">
              <h3 className="font-medium">赠送记录</h3>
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
