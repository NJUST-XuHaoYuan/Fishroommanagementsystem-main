import { useEffect, useState } from "react";
import type { Order } from "../store";
import { authHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

type CustomerPointsAward = { points: number; createdAt: string; applied: boolean; kind: "order" | "legacy" };
type CustomerPointsDetail = { eligible: boolean; reason: string; award: CustomerPointsAward | null };
type CustomerPointsRead =
  | { status: "loading" }
  | { status: "ready"; detail: CustomerPointsDetail }
  | { status: "error"; message: string };

const awardTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

async function readOrderCustomerPoints(orderId: string, siteId: string, signal: AbortSignal): Promise<CustomerPointsDetail> {
  const params = new URLSearchParams({ siteId });
  const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/customer-points?${params}`, {
    method: "GET", headers: authHeaders(), cache: "no-store", signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok !== true) {
    if (response.status === 401) throw new Error("登录已过期，请重新登录。");
    if (response.status === 403) throw new Error("当前账号没有查看此订单积分的权限。");
    throw new Error(typeof payload?.error === "string" ? payload.error : "读取积分状态失败。");
  }
  const { eligible, reason, award } = payload;
  if (typeof eligible !== "boolean" || typeof reason !== "string" ||
    (award !== null && (!Number.isSafeInteger(award?.points) || award.points <= 0 ||
      typeof award.applied !== "boolean" || typeof award.createdAt !== "string" || !Number.isFinite(Date.parse(award.createdAt)) ||
      (award.kind !== "order" && award.kind !== "legacy")))) {
    throw new Error("服务端返回的积分记录有误。");
  }
  return { eligible, reason, award };
}

export function OrderCustomerPointsPanel({ order, siteId, canUpdate }: {
  order: Pick<Order, "id" | "status" | "customerId" | "payments" | "paymentClaims">;
  siteId: string;
  customerName?: string;
  canUpdate: boolean;
}) {
  const { id: orderId, status, customerId, payments, paymentClaims } = order;
  const [result, setResult] = useState<CustomerPointsRead>({ status: "loading" });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!canUpdate) return;

    const session = captureNewCustomerSession();
    if (!session) {
      setResult({ status: "error", message: "登录已过期，请重新登录。" });
      return;
    }

    const controller = new AbortController();
    setResult({ status: "loading" });
    const read = async () => {
      let next: CustomerPointsRead;
      try {
        next = { status: "ready", detail: await readOrderCustomerPoints(orderId, siteId, controller.signal) };
      } catch (cause) {
        next = { status: "error", message: cause instanceof TypeError ? "网络连接失败。" : cause instanceof Error ? cause.message : "读取积分状态失败。" };
      }
      if (controller.signal.aborted) return;
      setResult(isNewCustomerSessionCurrent(session) ? next : { status: "error", message: "登录状态已变化，请重新登录。" });
    };
    void read();
    return () => controller.abort();
  }, [canUpdate, orderId, siteId, status, customerId, payments, paymentClaims, revision]);

  if (!canUpdate) return (
    <section aria-label="客户积分" className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-semibold">客户积分</h3>
      <p className="text-sm text-muted-foreground">订单积分自动计算。有订单修改权限的负责人或管理员可查看结果。</p>
    </section>
  );

  const detail = result.status === "ready" ? result.detail : null;
  const award = detail?.award;
  const refresh = () => setRevision(value => value + 1);

  return (
    <section aria-label="客户积分" aria-busy={result.status === "loading"} className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">客户积分</h3>
        {award && <Badge variant={award.applied ? "secondary" : "outline"}>{award.applied ? "已入账" : "已失效"}</Badge>}
      </div>
      {result.status === "loading" && <p role="status" className="text-sm text-muted-foreground">正在读取积分状态…</p>}
      {result.status === "error" && <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">{result.message}</p>
        <Button type="button" variant="outline" size="sm" onClick={refresh}>重新读取</Button>
      </div>}
      {award && <div role="status" className="space-y-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-semibold tabular-nums">{award.points.toLocaleString("zh-CN")} 积分</span>
          <span className="text-xs text-muted-foreground">{award.kind === "legacy" ? "历史订单发放" : "订单自动积分"}</span>
          <time className="text-xs text-muted-foreground" dateTime={award.createdAt}>{awardTimeFormat.format(new Date(award.createdAt))}</time>
        </p>
        {!award.applied && <p className="text-sm text-muted-foreground">{detail?.reason || "此笔积分已失效。"}</p>}
      </div>}
      {detail && !award && <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">{detail.reason || (detail.eligible ? "符合条件后自动计分。" : "此订单未产生积分。")}</p>
        <Button type="button" variant="ghost" size="sm" onClick={refresh}>刷新状态</Button>
      </div>}
    </section>
  );
}
