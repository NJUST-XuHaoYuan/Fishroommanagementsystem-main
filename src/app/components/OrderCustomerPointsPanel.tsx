import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Order } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type CustomerPointsAward = { points: number; createdAt: string; applied: boolean };
type CustomerPointsDetail = { ok: true; eligible: boolean; reason: string; award: CustomerPointsAward | null };

const MAX_ORDER_POINTS = 1_000_000;
const awardTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

async function requestOrderCustomerPoints(
  orderId: string, siteId: string, signal: AbortSignal, points?: number,
): Promise<CustomerPointsDetail> {
  const url = `/api/orders/${encodeURIComponent(orderId)}/customer-points?${new URLSearchParams({ siteId })}`;
  const response = await fetch(url, {
    method: points === undefined ? "GET" : "POST",
    headers: authJsonHeaders(),
    cache: "no-store",
    signal,
    ...(points === undefined ? {} : { body: JSON.stringify({ points }) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok !== true) {
    if (response.status === 401) throw new Error("登录已过期，请重新登录。");
    if (response.status === 403) throw new Error("当前账号没有权限执行此操作。");
    throw new Error(payload?.error || (points === undefined ? "读取积分状态失败。" : "暂时无法确认发放结果。"));
  }
  const { eligible, reason, award } = payload;
  if (typeof eligible !== "boolean" || typeof reason !== "string" ||
    (award !== null && (!Number.isSafeInteger(award?.points) || award.points <= 0 ||
      typeof award.applied !== "boolean" || typeof award.createdAt !== "string" || !Number.isFinite(Date.parse(award.createdAt)))) ||
    (points !== undefined && !award)) {
    throw new Error("服务端返回的积分记录有误。");
  }
  return { ok: true, eligible, reason, award };
}

export function OrderCustomerPointsPanel({ order, siteId, customerName, canUpdate }: {
  order: Pick<Order, "id" | "status" | "customerId" | "payments" | "paymentClaims">;
  siteId: string;
  customerName?: string;
  canUpdate: boolean;
}) {
  const { id: orderId, status, customerId, payments, paymentClaims } = order;
  const inputId = useId();
  const hintId = useId();
  const [detail, setDetail] = useState<CustomerPointsDetail | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving" | null>("reading");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const pending = useRef<{ controller: AbortController; saving: boolean } | null>(null);

  useEffect(() => () => {
    pending.current?.controller.abort();
    pending.current = null;
  }, []);

  const request = useCallback(async (points?: number) => {
    const saving = points !== undefined;
    if (pending.current && (pending.current.saving || saving)) return;
    pending.current?.controller.abort();
    const session = captureNewCustomerSession();
    if (!session) {
      pending.current = null;
      setDetail(null);
      setBusy(null);
      setError("登录已过期，请重新登录。");
      return;
    }

    const controller = new AbortController();
    pending.current = { controller, saving };
    setBusy(saving ? "saving" : "reading");
    setError("");
    try {
      const result = await requestOrderCustomerPoints(orderId, siteId, controller.signal, points);
      if (!controller.signal.aborted && isNewCustomerSessionCurrent(session)) {
        setDetail(result);
        if (saving) setDraft("");
      }
    } catch (cause) {
      if (!controller.signal.aborted && isNewCustomerSessionCurrent(session)) {
        // A network failure can happen after the server has committed the award.
        setDetail(null);
        setError(cause instanceof TypeError ? "网络连接失败。" : cause instanceof Error ? cause.message : "读取积分状态失败。");
      }
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        setBusy(null);
        if (!isNewCustomerSessionCurrent(session)) {
          setDetail(null);
          setError("登录状态已变化，请重新登录。");
        }
      }
    }
  }, [orderId, siteId]);

  useEffect(() => {
    if (canUpdate) void request();
  }, [request, canUpdate, status, customerId, payments, paymentClaims]);

  const points = Number(draft);
  const validPoints = /^\d+$/.test(draft) && Number.isSafeInteger(points) && points > 0 && points <= MAX_ORDER_POINTS;
  const canAward = detail?.eligible && !detail.award;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAward || busy || pending.current || !validPoints) return;
    if (!confirmWrite("确认发放积分？", `将向${customerName ? `「${customerName}」` : "此订单关联的会员"}发放 ${points.toLocaleString("zh-CN")} 积分。每笔订单只能发放一次。`)) return;
    void request(points);
  };

  if (!canUpdate) return (
    <section aria-label="客户积分" className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-semibold">客户积分</h3>
      <p className="text-sm text-muted-foreground">由有订单修改权限的负责人或管理员查看和发放。</p>
    </section>
  );

  return (
    <section aria-label="客户积分" aria-busy={busy !== null} className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">客户积分</h3>
        {detail?.award && <Badge variant={detail.award.applied ? "secondary" : "outline"}>{detail.award.applied ? "已发放" : "已失效"}</Badge>}
      </div>
      {busy === "reading" && <p role="status" className="text-sm text-muted-foreground">正在读取积分状态…</p>}
      {error && <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void request()}>重新读取</Button>
      </div>}
      {detail?.award && <div role="status" className="space-y-1">
        <p className="text-sm">
          <span className="font-semibold tabular-nums">{detail.award.points.toLocaleString("zh-CN")} 积分</span>
          <span className="ml-2 text-xs text-muted-foreground">
            <time dateTime={detail.award.createdAt}>{awardTimeFormat.format(new Date(detail.award.createdAt))}</time>
          </span>
        </p>
        {!detail.award.applied && <p className="text-sm text-muted-foreground">{detail.reason || "此笔积分已从客户余额中扣除。"}</p>}
      </div>}
      {detail && !detail.award && !detail.eligible && <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">{detail.reason || "当前订单暂不满足积分发放条件。"}</p>
        <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void request()}>刷新状态</Button>
      </div>}
      {canAward && (
        <form className="space-y-2" onSubmit={submit}>
          <label htmlFor={inputId} className="text-sm font-medium">发放积分数</label>
          <div className="flex flex-wrap items-center gap-2">
            <Input id={inputId} inputMode="numeric" autoComplete="off" aria-describedby={hintId}
              className="w-36 tabular-nums" value={draft} onChange={event => setDraft(event.target.value)}
              aria-invalid={draft !== "" && !validPoints} disabled={busy !== null} />
            <Button type="submit" size="sm" disabled={busy !== null || !validPoints}>{busy === "saving" ? "发放中…" : "发放积分"}</Button>
          </div>
          <p id={hintId} className="text-xs text-muted-foreground">请输入 1 至 {MAX_ORDER_POINTS.toLocaleString("zh-CN")} 的整数，每笔订单只能发放一次。</p>
        </form>
      )}
    </section>
  );
}
