import { useEffect, useRef, useState } from "react";
import { RefreshCw, Wallet } from "lucide-react";
import { isStoredValuePayment } from "../../../server/order-completion-finance.mjs";
import { useStore, type Order } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { createStoredValueMutationId, parseBalanceFen, storedValueMoney as money } from "../utils/storedValue";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const endpoint = "/api/orders/stored-value";
type Quote = {
  ok: true; orderId: string; customerId: string; orderNo: string; customerName: string;
  account: { enabled: true; balanceFen: number; version: number } | null;
  outstandingFen: number; maxFen: number; pending: boolean; blockedReason: string;
  snapshot: string; storedValuePaymentIds: string[];
};
type Result = { context: string; quote?: Quote; error?: string; syncing?: boolean; stale?: boolean };
const validFen = (value: number) => Number.isSafeInteger(value) && value >= 0;

export function validateOrderQuote(quote: Quote, orderId: string) {
  const invalid = "储值抵扣信息不完整，请刷新后重试。";
  if (!quote?.ok || quote.orderId !== orderId || typeof quote.customerId !== "string" ||
      !validFen(quote.outstandingFen) || !Array.isArray(quote.storedValuePaymentIds) ||
      quote.storedValuePaymentIds.some(id => typeof id !== "string" || !id)) throw new Error(invalid);
  if (quote.account === null) return quote;
  const account = quote.account;
  if (account?.enabled !== true || !validFen(account.balanceFen) || account.balanceFen > 9_999_999_999 ||
      !Number.isSafeInteger(account.version) || account.version < 1 ||
      !validFen(quote.maxFen) || quote.maxFen > Math.min(account.balanceFen, quote.outstandingFen) ||
      typeof quote.pending !== "boolean" || typeof quote.blockedReason !== "string" ||
      typeof quote.snapshot !== "string" || !quote.snapshot || !quote.customerId) throw new Error(invalid);
  return quote;
}

export function matchesOrderQuote(quote: Quote, customerId: string, outstandingFen: number, ids: string[]) {
  return quote.customerId === customerId && quote.outstandingFen === outstandingFen &&
    quote.storedValuePaymentIds.length === ids.length && ids.every(id => quote.storedValuePaymentIds.includes(id));
}

export function orderDeduction(quote: Quote, text: string) {
  const amountFen = parseBalanceFen(text);
  if (quote.pending || quote.blockedReason || !quote.account?.enabled || !amountFen ||
      amountFen > Math.min(quote.maxFen, quote.outstandingFen, quote.account.balanceFen)) return null;
  return { orderId: quote.orderId, customerId: quote.customerId, amountFen,
    expectedVersion: quote.account.version, snapshot: quote.snapshot };
}

async function request(url: string, signal: AbortSignal, body?: string) {
  const response = await fetch(url, { method: body ? "POST" : "GET", signal, cache: "no-store", headers: authJsonHeaders(), body });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) throw new Error(typeof data?.error === "string" ? data.error :
    body ? "提交结果待确认，请刷新后核对审批状态。" : "储值信息加载失败，请刷新重试。");
  return data;
}

/** The private quote and the order in the shared store may come from different revisions. */
export function useOrderStoredValue(order: Order, active: boolean, outstandingFen: number, refreshRequest: number) {
  const { state, refreshOrderCashier } = useStore();
  const refresh = useRef(refreshOrderCashier);
  refresh.current = refreshOrderCashier;
  const [result, setResult] = useState<Result>();
  const { id, customerId } = order;
  const session = active && customerId ? captureNewCustomerSession() : null;
  const ids = order.payments.filter(isStoredValuePayment).map(p => p.id);
  const context = session && isNewCustomerSessionCurrent(session, state.user)
    ? JSON.stringify([session.key, id, customerId, order.status, outstandingFen, ids, refreshRequest]) : "";
  useEffect(() => {
    if (!context || !session) { setResult(undefined); return; }
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && isNewCustomerSessionCurrent(session);
    const invalidate = (event: StorageEvent) => {
      if (!event.key || event.key === "fishroom-auth-session") { controller.abort(); setResult(undefined); }
    };
    window.addEventListener("storage", invalidate);
    async function load() {
      try {
        const quote = validateOrderQuote(await request(endpoint + "?orderId=" + encodeURIComponent(id), controller.signal), id);
        if (!current()) return;
        const hasStoredValue = quote.account || quote.storedValuePaymentIds.length || ids.length;
        if (hasStoredValue && !matchesOrderQuote(quote, customerId, outstandingFen, ids)) {
          setResult({ context, stale: true, syncing: true });
          // Reuse App's session/sequence guards. A changed order starts a fresh quote.
          await refresh.current?.();
          if (current()) setResult({ context, stale: true });
          return;
        }
        setResult({ context, quote });
      } catch (error) {
        if (current()) setResult({ context, error: error instanceof Error ? error.message : "储值信息加载失败，请刷新重试。" });
      }
    }
    void load();
    return () => { controller.abort(); window.removeEventListener("storage", invalidate); };
  }, [context]);
  return context && result?.context === context ? { ...result, session } : null;
}

export function OrderStoredValue({ quote, session, onRefresh }: {
  quote: Quote; session: NewCustomerSession; onRefresh: () => void;
}) {
  const { state } = useStore();
  const [amount, setAmount] = useState((quote.maxFen / 100).toFixed(2));
  const [status, setStatus] = useState<"ready" | "saving" | "submitted" | "error">("ready");
  const [error, setError] = useState("");
  const sending = useRef<AbortController | null>(null);
  useEffect(() => () => sending.current?.abort(), []);
  if (!quote.account) return null;
  const pending = quote.pending || status === "submitted";
  const saving = status === "saving";
  const deduction = orderDeduction(quote, amount);
  const blocked = quote.blockedReason || (quote.maxFen === 0 ? quote.outstandingFen ? "暂无可抵扣余额" : "本单已无待收金额" : "");
  const balance = quote.account.balanceFen;
  async function submit() {
    if (!deduction || sending.current || status !== "ready" || !isNewCustomerSessionCurrent(session, state.user)) return;
    const fen = deduction.amountFen;
    if (!confirmWrite("确认提交抵扣申请？", [
      quote.orderNo + " · " + quote.customerName,
      "本次申请抵扣 " + money(fen) + "，管理员审批通过后才会扣款。",
      "订单待收 " + money(quote.outstandingFen) + " → " + money(quote.outstandingFen - fen),
      "储值余额 " + money(balance) + " → " + money(balance - fen),
    ].join("\n")) || !isNewCustomerSessionCurrent(session, state.user)) return;
    const controller = new AbortController();
    sending.current = controller;
    setStatus("saving");
    try {
      const data = await request(endpoint, controller.signal, JSON.stringify({ mutationId: createStoredValueMutationId(), ...deduction }));
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session)) return;
      if (!data.request?.id || data.request.status !== "pending") { onRefresh(); return; }
      setStatus("submitted");
    } catch (err) {
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session)) return;
      setError(err instanceof Error ? err.message : "提交结果待确认，请刷新后核对审批状态。");
      setStatus("error");
    }
  }
  return <section aria-label="会员储值抵扣" className="min-w-0 rounded-xl border p-4 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Wallet className="size-4 text-primary" aria-hidden="true" />会员储值余额
        <strong className="text-base tabular-nums">{money(balance)}</strong>
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={saving} className="min-h-10" onClick={onRefresh}>
        <RefreshCw className="size-4" aria-hidden="true" />刷新储值
      </Button>
    </div>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
      : pending ? <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-300">{status === "submitted"
        ? "抵扣待管理员审批，暂未扣款。审批通过后自动计入本单收款。"
        : "该客户有储值申请待审批，暂时不能再次申请抵扣。"}</p>
      : blocked ? <p className="text-sm text-muted-foreground">{blocked}</p> : <>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <label className="flex min-w-0 flex-[1_1_13rem] items-center gap-3 text-sm">
            <span className="shrink-0">抵扣金额（元）</span>
            <Input type="text" inputMode="decimal" value={amount} disabled={saving} aria-invalid={!deduction}
              className="min-h-11 min-w-0 max-w-48 tabular-nums" onChange={e => setAmount(e.target.value)} />
          </label>
          <Button type="button" variant="outline" className="min-h-11 min-w-32" onClick={submit} disabled={saving || !deduction}>
            {saving ? "提交中…" : "申请储值抵扣"}
          </Button>
        </div>
        <p role="status" className={"mt-2 text-xs leading-5 " + (deduction ? "text-muted-foreground" : "text-destructive")}>
          {deduction ? "管理员审批通过后，订单还需收款 " + money(quote.outstandingFen - deduction.amountFen) + "，储值剩余 " + money(balance - deduction.amountFen) + "。"
            : "请输入 0.01 至 " + money(quote.maxFen) + " 之间的金额，最多两位小数。"}
        </p>
      </>}
  </section>;
}
