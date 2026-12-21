import { useEffect, useRef, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import {
  captureNewCustomerSession,
  isNewCustomerSessionCurrent,
} from "../utils/newCustomerEvidence";
import { createOrderFollowupMutationId } from "../utils/orderFollowups";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import {
  MembershipCustomerPicker,
  membershipContactDetails,
} from "./MembershipCustomerPicker";
import { MemberNumber } from "./MemberNumber";

const path = "/api/customers/mini-memberships";
type Member = {
  id: string;
  memberNo?: string;
  name: string;
  reference: string;
  customerId: string;
  customerName: string;
  linkedAt: string;
  pendingRequestId: string | null;
};
type RelinkRequest = {
  id: string;
  miniCustomerId: string;
  memberName: string;
  reference: string;
  fromCustomerId: string;
  fromCustomerName: string;
  toCustomerId: string;
  toCustomerName: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedBy: string;
  requestedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string;
};
type Ticket = {
  member: Member;
  mutationId: string;
  expectedCustomerId: string;
  targetCustomerId: string;
  reason: string;
};
type Props = {
  customers: Customer[];
  onDetail: (id: string, button: HTMLButtonElement) => void;
  onBusy: (busy: boolean) => void;
};
const statuses = { pending: "待审核", approved: "已通过", rejected: "已驳回" };
function date(value: string | null) {
  const parsed = new Date(value || "");
  return Number.isNaN(parsed.getTime())
    ? ""
    : parsed.toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
}
function message(error: unknown) {
  return error instanceof TypeError
    ? "连接中断，请重试确认结果。"
    : error instanceof Error
      ? error.message
      : "操作失败，请重试。";
}
async function body(response: Response) {
  const value = await response.json().catch(() => ({}));
  if (!response.ok || value.ok !== true)
    throw Object.assign(
      new Error(
        response.status === 401
          ? "登录已过期，请重新登录。"
          : value.error || "请求失败，请重试。",
      ),
      { status: response.status, code: value.code },
    );
  return value;
}
const uncertain = (error: unknown) =>
  !error ||
  typeof error !== "object" ||
  !("status" in error) ||
  Number(error.status) >= 500 ||
  Number(error.status) === 408;
function readTicket(key: string): Ticket | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null");
    return value &&
      typeof value.member?.id === "string" &&
      typeof value.member?.customerId === "string" &&
      typeof value.mutationId === "string" &&
      typeof value.expectedCustomerId === "string" &&
      typeof value.targetCustomerId === "string" &&
      typeof value.reason === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}
function remember(key: string, ticket: Ticket | null) {
  try {
    if (ticket) sessionStorage.setItem(key, JSON.stringify(ticket));
    else sessionStorage.removeItem(key);
  } catch {
    /* The current dialog retains the same mutation for retry. */
  }
}

export function MembershipLinkedAccounts({
  customers,
  onDetail,
  onBusy,
}: Props) {
  const { state, activeSiteId } = useStore();
  const user = state.user;
  const key = `fishroom-membership-relink:${user?.username}:${activeSiteId}`;
  const [ticket, setTicket] = useState<Ticket | null>(() => readTicket(key));
  const [members, setMembers] = useState<Member[]>([]),
    [selected, setSelected] = useState<Member | null>(null);
  const [query, setQuery] = useState(""),
    [appliedQuery, setAppliedQuery] = useState(""),
    [refresh, setRefresh] = useState(0);
  const [customerQuery, setCustomerQuery] = useState(""),
    [customerId, setCustomerId] = useState(""),
    [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const write = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      write.current?.abort();
      onBusy(false);
    },
    [onBusy],
  );
  useEffect(() => {
    const controller = new AbortController(),
      session = captureNewCustomerSession();
    setLoading(true);
    setError("");
    void fetch(
      `${path}/active?${new URLSearchParams({ query: appliedQuery })}`,
      {
        headers: authJsonHeaders(),
        signal: controller.signal,
        cache: "no-store",
      },
    )
      .then(body)
      .then((value) => {
        if (!Array.isArray(value.members))
          throw new Error("会员列表格式错误，请重试。");
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setMembers(value.members);
      })
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setError(message(error));
      })
      .finally(() => {
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setLoading(false);
      });
    return () => controller.abort();
  }, [appliedQuery, refresh, user]);
  const setPending = (next: Ticket | null) => {
    setTicket(next);
    remember(key, next);
  };
  const choose = (member: Member, pending?: Ticket) => {
    setSelected(member);
    setCustomerId(pending?.targetCustomerId || "");
    setReason(pending?.reason || "");
    setCustomerQuery("");
    setError("");
  };
  const submit = async () => {
    if (!selected || write.current) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, user))
      return setError("登录状态已变化，请重新打开。");
    if (
      !ticket &&
      (!customerId || customerId === selected.customerId || !reason.trim())
    )
      return setError("请选择不同的客户档案并填写改换原因。");
    const selectedCustomer = customers.find(
      (customer) => customer.id === customerId,
    );
    if (!ticket && (!selectedCustomer || selected.pendingRequestId))
      return setError("该会员已有待审核申请，或新档案已不可用，请刷新列表。");
    let attempt = ticket;
    if (!attempt) {
      if (
        !confirmWrite(
          "提交改换关联申请？",
          `从「${selected.customerName}」改为「${selectedCustomer!.name}」。管理员审核前原关联仍有效；既有积分保留在原客户档案。`,
        )
      )
        return;
      try {
        attempt = {
          member: selected,
          mutationId: createOrderFollowupMutationId(),
          expectedCustomerId: selected.customerId,
          targetCustomerId: customerId,
          reason: reason.trim(),
        };
      } catch {
        return setError("无法生成申请编号，请刷新后重试。");
      }
      setPending(attempt);
    }
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    onBusy(true);
    setError("");
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15000);
    try {
      const value = await body(
        await fetch(
          `${path}/${encodeURIComponent(attempt.member.id)}/relink-requests`,
          {
            method: "POST",
            headers: authJsonHeaders(),
            signal: controller.signal,
            cache: "no-store",
            body: JSON.stringify({
              mutationId: attempt.mutationId,
              expectedCustomerId: attempt.expectedCustomerId,
              targetCustomerId: attempt.targetCustomerId,
              reason: attempt.reason,
            }),
          },
        ),
      );
      if (
        controller.signal.aborted ||
        !isNewCustomerSessionCurrent(session, user)
      )
        return;
      const request: RelinkRequest = value.request;
      if (
        request?.id !== attempt.mutationId ||
        request.miniCustomerId !== attempt.member.id ||
        !statuses[request.status]
      )
        throw new Error("提交结果不完整，请重试确认结果。");
      setPending(null);
      setSelected(null);
      setRefresh((count) => count + 1);
      toast.success(
        request.status === "pending"
          ? "申请已提交，管理员审核前原关联仍有效"
          : `申请${statuses[request.status]}`,
      );
    } catch (error) {
      if (
        (!controller.signal.aborted || timedOut) &&
        isNewCustomerSessionCurrent(session, user)
      ) {
        if (!timedOut && !uncertain(error)) setPending(null);
        setError(
          timedOut ? "提交超时，结果待确认。请重试同一申请。" : message(error),
        );
      }
    } finally {
      window.clearTimeout(timeout);
      if (write.current === controller) {
        write.current = null;
        setBusy(false);
        onBusy(false);
      }
    }
  };
  const frozen = busy || Boolean(ticket);
  if (selected)
    return (
      <section className="min-w-0 space-y-4" aria-label="改换会员关联">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={() => {
            setSelected(null);
            setError("");
          }}
        >
          <ArrowLeft className="size-4" />
          返回已关联
        </Button>
        <div className="min-w-0 space-y-1">
          <h3 className="font-semibold [overflow-wrap:anywhere]">
            {selected.name}
          </h3>
          <MemberNumber value={selected.memberNo} />
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            申请编号 {selected.reference}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-y py-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">当前关联</p>
            <p className="text-sm font-medium [overflow-wrap:anywhere]">
              {selected.customerName || "客户档案"}
            </p>
          </div>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={(event) =>
              onDetail(selected.customerId, event.currentTarget)
            }
          >
            原档案详情
          </Button>
        </div>
        <p className="text-sm leading-6 text-muted-foreground">
          待审核期间原关联仍有效。既有积分保留在原客户档案，不随改换迁移。
        </p>
        {selected.pendingRequestId && !ticket ? (
          <p role="status" className="rounded-md border p-3 text-sm">
            已有改换申请待管理员审核，请勿重复提交。
          </p>
        ) : (
          <>
            <h3 className="text-sm font-semibold">选择新的客户档案</h3>
            <MembershipCustomerPicker
              customers={customers}
              selectedId={customerId}
              query={customerQuery}
              onQuery={setCustomerQuery}
              onSelect={setCustomerId}
              onDetail={onDetail}
              disabled={frozen}
              excludedId={selected.customerId}
            />
            <label className="grid gap-2 text-sm font-medium">
              改换原因 <span className="sr-only">必填</span>
              <Textarea
                value={reason}
                maxLength={500}
                readOnly={frozen}
                placeholder="说明为什么需要改换客户档案"
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            {ticket && (
              <p role="status" className="text-sm leading-6">
                上次提交结果待确认。重试会使用同一申请编号，不会重复申请。
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button
              className="min-h-11"
              disabled={busy || (!ticket && (!customerId || !reason.trim()))}
              onClick={() => void submit()}
            >
              {busy
                ? "正在提交…"
                : ticket
                  ? "重试确认申请结果"
                  : "提交改换申请"}
            </Button>
          </>
        )}
      </section>
    );
  return (
    <section className="min-w-0 space-y-3" aria-label="已关联会员">
      <form
        className="flex min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setAppliedQuery(query.trim());
          setRefresh((count) => count + 1);
        }}
      >
        <Input
          aria-label="搜索已关联会员"
          className="min-h-11 min-w-0"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="会员编号、昵称、申请编号或客户资料"
        />
        <Button type="submit" className="min-h-11">
          搜索
        </Button>
      </form>
      {ticket && (
        <div className="space-y-2 rounded-md border p-3 text-sm">
          <p>有一笔改换申请的提交结果待确认。</p>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => choose(ticket.member, ticket)}
          >
            继续确认上次申请
          </Button>
        </div>
      )}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">已关联会员</h3>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
          disabled={loading}
          onClick={() => setRefresh((count) => count + 1)}
        >
          <RefreshCw className="size-4" />
          刷新
        </Button>
      </div>
      {!loading && members.length >= 50 && (
        <p className="text-xs text-muted-foreground">
          当前显示 50 位会员，输入关键词可查找其他会员。
        </p>
      )}
      {loading ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          正在加载已关联会员…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : members.length ? (
        <ul className="max-h-[52dvh] divide-y overflow-y-auto rounded-md border">
          {members.map((member) => (
            <li key={member.id} className="min-w-0 space-y-2 p-3">
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 basis-36">
                  <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">
                    {member.name}
                  </h4>
                  <MemberNumber value={member.memberNo} />
                  <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    申请编号 {member.reference} · {date(member.linkedAt)}
                  </p>
                </div>
                {member.pendingRequestId && (
                  <span className="text-xs font-medium">改换待审核</span>
                )}
              </div>
              <p className="text-sm [overflow-wrap:anywhere]">
                当前关联：{member.customerName}
              </p>
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {membershipContactDetails(
                  customers.find(
                    (customer) => customer.id === member.customerId,
                  ) ||
                    ({
                      id: member.customerId,
                      name: member.customerName,
                    } as Customer),
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="min-h-11"
                  onClick={(event) =>
                    onDetail(member.customerId, event.currentTarget)
                  }
                >
                  档案详情
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={Boolean(ticket)}
                  onClick={() => choose(member)}
                >
                  {member.pendingRequestId ? "查看改换状态" : "改换关联"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-3 text-sm text-muted-foreground">
          暂无匹配的已关联会员。
        </p>
      )}
    </section>
  );
}

export function MembershipRelinkReviews({ onDetail, onBusy }: Props) {
  const { state } = useStore();
  const user = state.user;
  const [requests, setRequests] = useState<RelinkRequest[]>([]),
    [selected, setSelected] = useState<RelinkRequest | null>(null);
  const [query, setQuery] = useState(""),
    [note, setNote] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [unknownAction, setUnknownAction] = useState<"approve" | "reject" | null>(
      null,
    );
  const write = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      write.current?.abort();
      onBusy(false);
    },
    [onBusy],
  );
  useEffect(() => {
    const controller = new AbortController(),
      session = captureNewCustomerSession();
    setLoading(true);
    setError("");
    void fetch(`${path}/relink-requests`, {
      headers: authJsonHeaders(),
      signal: controller.signal,
      cache: "no-store",
    })
      .then(body)
      .then((value) => {
        if (!Array.isArray(value.requests))
          throw new Error("审核列表格式错误，请重试。");
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setRequests(value.requests);
      })
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setError(message(error));
      })
      .finally(() => {
        if (
          !controller.signal.aborted &&
          isNewCustomerSessionCurrent(session, user)
        )
          setLoading(false);
      });
    return () => controller.abort();
  }, [attempt, user]);
  const review = async (action: "approve" | "reject") => {
    if (
      !selected ||
      write.current ||
      user?.role !== "admin" ||
      (unknownAction && unknownAction !== action)
    )
      return;
    if (action === "reject" && !note.trim())
      return setError("请填写驳回原因。");
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, user))
      return setError("登录状态已变化，请重新打开。");
    if (
      !unknownAction &&
      !confirmWrite(
        action === "approve" ? "通过改换关联？" : "驳回改换申请？",
        action === "approve"
          ? `将「${selected.memberName}」改为关联「${selected.toCustomerName}」。既有积分保留在原客户档案。`
          : "驳回后原关联保持不变。",
      )
    )
      return;
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    onBusy(true);
    setError("");
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15000);
    try {
      const value = await body(
        await fetch(
          `${path}/relink-requests/${encodeURIComponent(selected.id)}/review`,
          {
            method: "POST",
            headers: authJsonHeaders(),
            signal: controller.signal,
            cache: "no-store",
            body: JSON.stringify({ action, note: note.trim() }),
          },
        ),
      );
      if (
        controller.signal.aborted ||
        !isNewCustomerSessionCurrent(session, user)
      )
        return;
      const request: RelinkRequest = value.request;
      if (
        request?.id !== selected.id ||
        !["approved", "rejected"].includes(request.status)
      )
        throw new Error("审核结果待确认，请重试。");
      setRequests((current) =>
        current.map((item) => (item.id === request.id ? request : item)),
      );
      setSelected(null);
      setUnknownAction(null);
      setNote("");
      toast.success(`改换申请${statuses[request.status]}`);
    } catch (error) {
      if (
        (!controller.signal.aborted || timedOut) &&
        isNewCustomerSessionCurrent(session, user)
      ) {
        setUnknownAction(timedOut || uncertain(error) ? action : null);
        setError(
          timedOut ? "审核超时，结果待确认。请重试相同操作。" : message(error),
        );
      }
    } finally {
      window.clearTimeout(timeout);
      if (write.current === controller) {
        write.current = null;
        setBusy(false);
        onBusy(false);
      }
    }
  };
  if (selected)
    return (
      <section className="min-w-0 space-y-4" aria-label="审核改换关联">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={() => {
            setSelected(null);
            setUnknownAction(null);
            setNote("");
            setError("");
            setAttempt((count) => count + 1);
          }}
        >
          <ArrowLeft className="size-4" />
          返回改换审核
        </Button>
        <div className="space-y-1">
          <h3 className="font-semibold [overflow-wrap:anywhere]">
            {selected.memberName} · {statuses[selected.status]}
          </h3>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {selected.reference}
          </p>
          <p className="text-sm">
            申请人：{selected.requestedBy} · {date(selected.requestedAt)}
          </p>
        </div>
        <div className="divide-y border-y">
          {[
            ["原档案", selected.fromCustomerId, selected.fromCustomerName],
            ["新档案", selected.toCustomerId, selected.toCustomerName],
          ].map(([label, id, name]) => (
            <div
              key={label}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-sm font-medium [overflow-wrap:anywhere]">
                  {name}
                </p>
              </div>
              <Button
                variant="outline"
                className="min-h-11"
                disabled={busy}
                onClick={(event) => onDetail(id, event.currentTarget)}
              >
                {label}详情
              </Button>
            </div>
          ))}
        </div>
        <div className="text-sm">
          <h4 className="font-medium">改换原因</h4>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {selected.reason}
          </p>
        </div>
        <p className="text-sm leading-6 text-muted-foreground">
          通过后改换关联；既有积分保留在原客户档案，不随改换迁移。
        </p>
        {selected.status === "pending" ? (
          <>
            <label className="grid gap-2 text-sm font-medium">
              审核说明（驳回时必填）
              <Textarea
                maxLength={500}
                value={note}
                readOnly={busy || Boolean(unknownAction)}
                onChange={(event) => setNote(event.target.value)}
                placeholder="填写核对情况或驳回原因"
              />
            </label>
            {unknownAction && (
              <p role="status" className="text-sm">
                上次审核结果待确认，请重试相同操作。
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                className="min-h-11"
                disabled={busy || unknownAction === "reject"}
                onClick={() => void review("approve")}
              >
                {busy
                  ? "正在审核…"
                  : unknownAction === "approve"
                    ? "重试确认通过结果"
                    : "通过改换"}
              </Button>
              <Button
                variant="outline"
                className="min-h-11"
                disabled={busy || unknownAction === "approve" || !note.trim()}
                onClick={() => void review("reject")}
              >
                {unknownAction === "reject" ? "重试确认驳回结果" : "驳回申请"}
              </Button>
            </div>
          </>
        ) : (
          <div className="space-y-1 text-sm">
            <p>
              审核人：{selected.reviewedBy} · {date(selected.reviewedAt)}
            </p>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {selected.reviewNote || "未填写审核说明"}
            </p>
          </div>
        )}
      </section>
    );
  const visible = requests.filter((request) =>
    [
      request.memberName,
      request.reference,
      request.fromCustomerName,
      request.toCustomerName,
      request.requestedBy,
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const pending = visible.filter((request) => request.status === "pending"),
    history = visible.filter((request) => request.status !== "pending");
  return (
    <section className="min-w-0 space-y-3" aria-label="会员改换审核列表">
      {!loading && requests.filter((request) => request.status !== "pending").length >= 200 && (
        <p className="text-xs text-muted-foreground">
          审核历史显示最近 200 条已处理申请。
        </p>
      )}
      <div className="flex min-w-0 gap-2">
        <Input
          aria-label="搜索改换审核"
          className="min-h-11 min-w-0"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="昵称、客户、申请编号或申请人"
        />
        <Button
          variant="outline"
          className="min-h-11"
          disabled={loading}
          onClick={() => setAttempt((count) => count + 1)}
        >
          刷新
        </Button>
      </div>
      {loading ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          正在加载改换申请…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        <>
          {[
            ["待审核", pending],
            ["审核历史", history],
          ].map(([label, items]) => (
            <section key={label as string} className="space-y-2">
              <h3 className="text-sm font-medium">
                {label as string}（{(items as RelinkRequest[]).length}）
              </h3>
              {(items as RelinkRequest[]).length ? (
                <ul className="max-h-[38dvh] divide-y overflow-y-auto rounded-md border">
                  {(items as RelinkRequest[]).map((request) => (
                    <li key={request.id}>
                      <button
                        type="button"
                        className="min-h-11 w-full space-y-1 p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                        onClick={() => {
                          setSelected(request);
                          setNote("");
                          setError("");
                        }}
                      >
                        <span className="block text-sm font-semibold [overflow-wrap:anywhere]">
                          {request.memberName} · {statuses[request.status]}
                        </span>
                        <span className="block text-sm [overflow-wrap:anywhere]">
                          {request.fromCustomerName} → {request.toCustomerName}
                        </span>
                        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          {request.requestedBy} · {date(request.requestedAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-sm text-muted-foreground">
                  {label === "待审核"
                    ? "暂无待审核的改换申请。"
                    : "暂无审核历史。"}
                </p>
              )}
            </section>
          ))}
        </>
      )}
    </section>
  );
}
