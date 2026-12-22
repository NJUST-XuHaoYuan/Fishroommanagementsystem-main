import { useEffect, useRef, useState } from "react";
import { ClipboardList, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createStoredValueMutationId, parseBalanceFen, storedValueMoney as money } from "../utils/storedValue";
import { usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type Account = { customerId: string; enabled: boolean; balanceFen: number; version: number };
const kinds = { open: "开通储值会员", recharge: "充值", deduct: "扣减", close: "取消储值会员", order: "订单抵扣" };
type Kind = keyof typeof kinds;
type ManualKind = Exclude<Kind, "order">;
type ValueRequest = {
  id: string; kind: Kind; customerId: string; customerName: string; orderId: string | null; orderNo: string | null;
  amountFen: number; beforeFen: number; afterFen: number; reason: string; requestedBy: string; createdAt: string;
  status: "pending" | "approved" | "rejected"; reviewedBy: string | null; reviewedAt: string | null; reviewNote: string | null; own: boolean;
};
type Snapshot = {
  accounts: Map<string, Account>; canManage: boolean; canReview: boolean;
  pending: Map<string, ValueRequest>; history: ValueRequest[];
};
type Selection = { customer: Customer; account: Account };
const endpoint = "/api/customers/stored-value";
const maxFen = 9_999_999_999;
const invalidNote = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

export { parseBalanceFen };

function validFen(n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= maxFen;
}

function validAccount(row: Account) {
  return row && typeof row.customerId === "string" && Boolean(row.customerId.trim()) &&
    typeof row.enabled === "boolean" && validFen(row.balanceFen) && (row.enabled || row.balanceFen === 0) &&
    Number.isSafeInteger(row.version) && row.version > 0;
}

function preview(before: number, kind: Kind, amount: number | null) {
  if (amount === null || !validFen(amount)) return null;
  if (kind === "open") return before === 0 ? amount : null;
  if (kind === "close") return before === 0 && amount === 0 ? 0 : null;
  const after = kind === "recharge" ? before + amount : before - amount;
  return amount > 0 && validFen(after) ? after : null;
}

function validRequest(row: ValueRequest, canReview: boolean) {
  return row && Object.prototype.hasOwnProperty.call(kinds, row.kind) && ["pending", "approved", "rejected"].includes(row.status) &&
    typeof row.customerName === "string" && [row.id, row.customerId, row.requestedBy, row.createdAt].every(s => typeof s === "string" && s.trim()) &&
    typeof row.own === "boolean" && [row.orderNo, row.orderId, row.reviewNote, row.reviewedBy, row.reviewedAt].every(s => s == null || typeof s === "string") &&
    typeof row.reason === "string" && ((!row.own && !canReview) ||
      (row.reason.trim() && (row.kind !== "order" || Boolean(row.orderNo || row.orderId)))) &&
    validFen(row.beforeFen) && validFen(row.afterFen) && preview(row.beforeFen, row.kind, row.amountFen) === row.afterFen;
}

export function readStoredValue(body: { accounts?: Account[]; canManage?: boolean; canReview?: boolean; requests?: ValueRequest[] }): Snapshot {
  const invalid = "储值资料不完整，请重新加载。";
  if (!Array.isArray(body?.accounts) || !Array.isArray(body.requests) ||
    typeof body.canManage !== "boolean" || typeof body.canReview !== "boolean") throw new Error(invalid);
  const accounts = new Map<string, Account>();
  for (const row of body.accounts) {
    if (!validAccount(row) || accounts.has(row.customerId)) throw new Error(invalid);
    accounts.set(row.customerId, row);
  }
  const ids = new Set<string>();
  const pending = new Map<string, ValueRequest>();
  const history: ValueRequest[] = [];
  for (const row of body.requests) {
    if (!validRequest(row, body.canReview) || ids.has(row.id)) throw new Error(invalid);
    ids.add(row.id);
    if (row.status === "pending") {
      if (pending.has(row.customerId)) throw new Error(invalid);
      pending.set(row.customerId, row);
    } else history.push(row);
  }
  history.sort((a, b) => Date.parse(b.reviewedAt ?? b.createdAt) - Date.parse(a.reviewedAt ?? a.createdAt));
  return { accounts, canManage: body.canManage, canReview: body.canReview, pending, history };
}

export function storedValueChange(account: Account, kind: ManualKind, amount: string, note: string) {
  if (!["open", "close", "recharge", "deduct"].includes(kind)) return null;
  if (kind === "open" ? account.enabled : !account.enabled) return null;
  const amountFen = parseBalanceFen(amount);
  if (amountFen === null || preview(account.balanceFen, kind, amountFen) === null) return null;
  const reason = note.trim() || (kind === "open" || kind === "close" ? kinds[kind] : "");
  if (!reason || [...reason].length > 120 || invalidNote.test(reason)) return null;
  return { customerId: account.customerId, kind, amountFen, expectedVersion: account.version, reason };
}

async function request(signal: AbortSignal, path = "", change?: object) {
  const response = await fetch(endpoint + path, {
    method: change ? "POST" : "GET", headers: authJsonHeaders(), cache: "no-store", signal,
    body: change ? JSON.stringify(change) : undefined,
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401) throw new Error("请重新登录并确认储值权限。");
  if (!response.ok || body?.ok !== true) throw new Error(typeof body?.error === "string" ? body.error :
    change ? "提交结果待确认，请核对申请记录。" : "储值资料加载失败。");
  return body;
}

export function StoredValueLabel({ account, pending, open }: { account?: Account; pending?: ValueRequest; open?: () => void }) {
  const label = account?.enabled && <span className="inline-flex flex-wrap items-baseline gap-x-1.5 text-xs font-medium text-primary">
    储值会员 <strong className="whitespace-nowrap text-sm tabular-nums">{money(account.balanceFen)}</strong>
  </span>;
  if (pending) return <div className="mt-1">{label}<span className="block text-xs text-muted-foreground">{kinds[pending.kind]}待审批</span></div>;
  if (!open) return label ? <div className="mt-1">{label}</div> : null;
  const action = !account?.enabled ? "设为储值会员" : account.balanceFen ? "充值 / 扣减" : "充值 / 取消储值";
  return <button type="button" className="flex flex-wrap items-baseline gap-x-2 rounded py-1 text-xs text-primary max-md:min-h-10 max-md:items-center"
    onClick={open}>{label}<span className="underline decoration-dotted underline-offset-4">{action}</span></button>;
}

type Submit = (path: string, body: object, matches: (row: ValueRequest) => boolean, success: string) => void;

// Keep balances out of the editable customer store, local storage and generic customer patches.
export function useCustomerStoredValue() {
  const { state: { user }, refreshOrderCashier } = useStore();
  const finance = usePermission("finance").canUpdate;
  const [session] = useState(captureNewCustomerSession);
  const allowed = (usePermission("customers").canUpdate || finance) && isNewCustomerSessionCurrent(session, user);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [queue, setQueue] = useState(false);
  const [onlyMembers, setOnlyMembers] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const writer = useRef<AbortController | null>(null);
  const reload = () => { setSnapshot(null); setRefresh(n => n + 1); };

  useEffect(() => {
    const controller = new AbortController();
    const current = () => isNewCustomerSessionCurrent(session);
    setError("");
    setSaving(false);
    setSelection(null);
    setSnapshot(null);
    if (!allowed || !current()) return;
    function checkSession() {
      if (current()) return;
      controller.abort();
      writer.current?.abort();
      setSelection(null);
      setQueue(false);
      setSnapshot(null);
    }
    window.addEventListener("storage", checkSession);
    const timer = window.setTimeout(() => {
      if (!current()) return;
      controller.abort();
      setError("储值资料加载超时。");
    }, 15000);
    void request(controller.signal).then(readStoredValue).then(data => {
      if (current() && !controller.signal.aborted) setSnapshot(data);
    }).catch(err => {
      if (current() && !controller.signal.aborted) setError(err instanceof TypeError ? "无法连接储值服务。" : err.message);
    }).finally(() => window.clearTimeout(timer));
    return () => {
      controller.abort();
      writer.current?.abort();
      writer.current = null;
      window.clearTimeout(timer);
      window.removeEventListener("storage", checkSession);
    };
  }, [allowed, session, refresh]);

  // Recheck after another tab was active, never replacing a draft's original version.
  useEffect(() => {
    if (!allowed || selection || queue) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [allowed, selection, queue]);

  const submit: Submit = async (path, body, matches, success) => {
    if (writer.current || !allowed) return;
    if (!isNewCustomerSessionCurrent(session, user)) return toast.error("登录状态已变化，请重新登录。");
    const controller = new AbortController();
    writer.current = controller;
    setSaving(true);
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const result = await request(controller.signal, path, body);
      if (!isNewCustomerSessionCurrent(session, user) || controller.signal.aborted) return;
      if (!validRequest(result.request, true) || !matches(result.request)) throw new Error("提交结果待确认，请核对申请记录。");
      toast.success(success);
      if (result.request.kind === "order" && result.request.status === "approved" && refreshOrderCashier) {
        // The ledger and order were committed together. Refresh the shared order slice too.
        void refreshOrderCashier().catch(() => false).then(ok => {
          if (!ok && isNewCustomerSessionCurrent(session, user)) toast.warning("抵扣已生效，请刷新订单核对收款。");
        });
      }
    } catch (err) {
      if (writer.current !== controller || !isNewCustomerSessionCurrent(session, user)) return;
      toast.error(controller.signal.aborted || err instanceof TypeError ? "连接中断，请先核对申请记录及最新余额。" : (err as Error).message);
    } finally {
      window.clearTimeout(timer);
      if (writer.current === controller && isNewCustomerSessionCurrent(session, user)) {
        writer.current = null;
        setSaving(false);
        setSelection(null);
        reload();
      }
    }
  };

  const data = allowed ? snapshot : null;
  const toolbar = !allowed ? null : error ? <div className="col-span-2 flex flex-wrap items-center gap-2">
    <span className="text-sm text-destructive" role="alert">{error}</span>
    <Button variant="outline" size="sm" onClick={reload}>重新加载</Button>
    {onlyMembers && <Button variant="outline" size="sm" onClick={() => setOnlyMembers(false)}>显示全部客户</Button>}
  </div> : <>
    <Button variant={onlyMembers ? "default" : "outline"} size="sm" aria-pressed={onlyMembers}
      className="min-h-11 sm:min-h-0" disabled={!data} onClick={() => setOnlyMembers(value => !value)}>
      <Wallet className="size-4" aria-hidden="true" />{data ? "只看储值会员" : "储值加载中…"}
    </Button>
    {data && <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={() => { setQueue(true); reload(); }}>
      <ClipboardList className="size-4" aria-hidden="true" />{data.canReview ? "储值审批" : "储值申请"}
      {data.pending.size > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{data.pending.size}</span>}
    </Button>}
  </>;

  function render(customer: Customer) {
    if (!data) return null;
    const account = data.accounts.get(customer.id);
    return <StoredValueLabel account={account} pending={data.pending.get(customer.id)} open={data.canManage ? () => setSelection({
      customer, account: account ?? { customerId: customer.id, enabled: false, balanceFen: 0, version: 0 },
    }) : undefined} />;
  }

  const dialog = queue && allowed ? <StoredValueQueue data={data} saving={saving} submit={submit} error={error}
    reload={reload} close={() => setQueue(false)} /> : selection && data?.canManage && <StoredValueEditor selection={selection}
    saving={saving} submit={submit} close={() => setSelection(null)} />;
  const emptyMessage = !data ? error || "正在加载储值资料…" : "没有符合条件的储值会员";
  return { toolbar, render, dialog, emptyMessage, filter: allowed && onlyMembers, isMember: (id: string) => data?.accounts.get(id)?.enabled };
}

type DialogProps = { saving: boolean; submit: Submit; close: () => void };

function StoredValueEditor({ selection, saving, submit, close }: DialogProps & { selection: Selection }) {
  const { customer, account } = selection;
  const { state: { customers } } = useStore();
  const [kind, setKind] = useState<ManualKind>(account.enabled ? "recharge" : "open");
  const [amount, setAmount] = useState(account.enabled ? "" : "0.00");
  const [note, setNote] = useState("");
  const change = storedValueChange(account, kind, amount, note);
  const fen = parseBalanceFen(amount);
  const after = preview(account.balanceFen, kind, fen);
  const contact = [customer.phone && "手机 " + customer.phone, customer.wechat && "微信 " + customer.wechat].filter(Boolean).join(" · ");
  const matches = customers.filter(c => c.id === customer.id);
  const stale = matches.length !== 1 || matches[0].name !== customer.name ||
    matches[0].phone !== customer.phone || matches[0].wechat !== customer.wechat;
  const options: ManualKind[] = account.balanceFen ? ["recharge", "deduct"] : ["recharge", "close"];
  const required = kind === "recharge" || kind === "deduct";

  function apply() {
    if (!change || stale || after === null || saving) return;
    if (!confirmWrite("确认提交" + kinds[kind] + "申请？", [customer.name + " · 档案 " + customer.id, contact,
      kinds[kind] + " " + money(change.amountFen), "余额 " + money(account.balanceFen) + " → " + money(after),
      change.reason, "管理员审批通过后生效。"].filter(Boolean).join("\n"))) return;
    let mutationId: string;
    try { mutationId = createStoredValueMutationId(); }
    catch (err) { toast.error((err as Error).message); return; }
    submit("/requests", { ...change, mutationId }, row => row.id === mutationId && row.own && row.customerId === customer.id && row.kind === kind &&
      row.status === "pending" && row.amountFen === change.amountFen && row.beforeFen === account.balanceFen &&
      row.afterFen === after, "已提交申请，等待管理员审批。");
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{account.enabled ? "储值变动申请" : kinds.open}</DialogTitle>
        <DialogDescription className="break-all">
          <span className="font-medium text-foreground">{customer.name}</span> · 档案 {customer.id}
          {contact && <span className="mt-1 block">{contact}</span>}
        </DialogDescription>
      </DialogHeader>
      <fieldset disabled={saving || stale} className="grid min-w-0 gap-4">
        {account.enabled && <div className="grid grid-cols-2 gap-2">{options.map(option => (
          <Button key={option} variant={kind === option ? "default" : "outline"} aria-pressed={kind === option}
            onClick={() => { if (kind !== option) { setKind(option); setAmount(option === "close" ? "0" : ""); setNote(""); } }}>
            {kinds[option]}
          </Button>
        ))}</div>}
        {kind !== "close" && <div className="grid gap-2">
          <Label htmlFor="stored-value-yuan">{kind === "open" ? "首充金额（元，可填 0）" : "本次" + kinds[kind] + "金额（元）"}</Label>
          <Input id="stored-value-yuan" type="text" inputMode="decimal" autoComplete="off" value={amount} placeholder="0.00"
            onFocus={event => event.target.select()} onChange={event => setAmount(event.target.value)}
            aria-invalid={Boolean(amount && after === null)} />
          {amount && after === null && <span role="alert" className="text-sm text-destructive">
            {kind === "deduct" && fen !== null && fen > account.balanceFen ? "扣减金额超过可用余额。" :
              kind === "recharge" && fen && fen + account.balanceFen > maxFen ? "充值后余额不能超过 99,999,999.99 元。" :
                "请输入" + (required ? "大于 0 的" : "有效") + "金额，最多两位小数。"}
          </span>}
        </div>}
        <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-muted p-3 text-xs text-muted-foreground" aria-live="polite">
          <div>当前余额<strong className="mt-1 block text-base tabular-nums text-foreground">{money(account.balanceFen)}</strong></div>
          <div className="text-right">审批后余额<strong className="mt-1 block text-base tabular-nums text-primary">{after === null ? "—" : money(after)}</strong></div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="stored-value-reason">{required ? "申请原因（必填）" : "备注（选填）"}</Label>
          <Input id="stored-value-reason" value={note} maxLength={120} autoComplete="off" aria-invalid={invalidNote.test(note)} onChange={event => setNote(event.target.value)}
            placeholder={required ? "填写本次" + kinds[kind] + "原因" : kinds[kind]} />
          {invalidNote.test(note) && <span role="alert" className="text-sm text-destructive">请移除特殊控制字符。</span>}
        </div>
      </fieldset>
      {stale && <p role="alert" className="text-sm text-destructive">客户档案已变化，请关闭后重新核对。</p>}
      <p className="text-sm text-muted-foreground">管理员审批通过后生效。{account.balanceFen > 0 && "余额为零后才可取消储值会员。"}</p>
      <DialogFooter>
        <Button variant="outline" disabled={saving} onClick={close}>返回</Button>
        <Button disabled={!change || saving || stale} onClick={apply}>{saving ? "提交中…" : "提交申请"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function StoredValueQueue({ data, error, saving, submit, reload, close }: DialogProps & {
  data: Snapshot | null; error: string; reload: () => void;
}) {
  const [history, setHistory] = useState(false);
  const rows = data && (history ? data.history : [...data.pending.values()]);
  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>储值申请与审批</DialogTitle>
        <DialogDescription>所有储值变动均需管理员审批，申请人不能自审。</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={history ? "outline" : "default"} aria-pressed={!history} disabled={saving} onClick={() => setHistory(false)}>待审批 {data?.pending.size}</Button>
        <Button size="sm" variant={history ? "default" : "outline"} aria-pressed={history} disabled={saving} onClick={() => setHistory(true)}>近期记录</Button>
        <Button size="sm" variant="ghost" className="ml-auto" disabled={saving || !(data || error)} onClick={reload}>刷新</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : !rows?.length ?
        <p className="py-6 text-center text-sm text-muted-foreground">{!data ? "正在加载…" : history ? "暂无审批记录" : "暂无待审批申请"}</p> :
        rows.map(row => <StoredValueReview key={row.id} row={row} canReview={Boolean(data?.canReview)} saving={saving} submit={submit} />)}
    </DialogContent>
  </Dialog>;
}

function time(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function StoredValueReview({ row, canReview, saving, submit }: Omit<DialogProps, "close"> & { row: ValueRequest; canReview: boolean }) {
  const [note, setNote] = useState("");
  const pending = row.status === "pending";
  const actionable = canReview && pending && !row.own;
  const rejected = row.status === "rejected";
  const detail = kinds[row.kind] + " " + money(row.amountFen);
  const balances = money(row.beforeFen) + " → " + money(row.afterFen);
  const order = row.kind === "order" && (row.orderNo || row.orderId) ? "订单 " + (row.orderNo || row.orderId) : "";
  function review(action: "approve" | "reject") {
    const approve = action === "approve";
    if (!actionable || saving || invalidNote.test(note) || (!approve && !note.trim())) return;
    if (!confirmWrite(approve ? "确认通过该申请？" : "确认驳回该申请？",
      [(row.customerName || "未命名客户") + " · 档案 " + row.customerId, order, "申请人 " + row.requestedBy + " · " + detail, row.reason,
        "储值余额 " + balances, note.trim(), approve ? "通过后立即生效。" : "驳回后余额不变。"].filter(Boolean).join("\n"))) return;
    submit("/requests/" + encodeURIComponent(row.id) + "/review", { action, note: note.trim() },
      result => result.id === row.id && result.customerId === row.customerId && result.kind === row.kind &&
        result.orderId === row.orderId && result.beforeFen === row.beforeFen && result.afterFen === row.afterFen &&
        result.amountFen === row.amountFen && result.status === (approve ? "approved" : "rejected"),
      approve ? "审批通过，已生效。" : "已驳回，余额未变。");
  }
  return <article className="grid min-w-0 gap-2 break-all rounded-lg border p-3 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-1">
      <strong className="text-base">{row.customerName || "未命名客户"}</strong>
      <strong className="text-primary tabular-nums">{detail}</strong>
    </div>
    <div className="text-xs text-muted-foreground">档案 {row.customerId}{order && " · " + order}</div>
    <div className="flex flex-wrap items-center justify-between gap-1 rounded-md bg-muted px-2 py-2">
      <span className="text-xs">{pending ? "审批前后余额" : rejected ? "申请变动（未生效）" : "余额变动"}</span>
      <span className="font-medium tabular-nums">{balances}</span>
    </div>
    <div>申请人 {row.requestedBy} · {time(row.createdAt)}{row.reason && <div className="mt-1 text-muted-foreground">{row.reason}</div>}</div>
    {actionable ? <>
      <Input aria-label="审批意见" placeholder="审批意见（驳回必填）" disabled={saving} maxLength={120} value={note} autoComplete="off"
        aria-invalid={invalidNote.test(note)} onChange={e => setNote(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={saving || !note.trim() || invalidNote.test(note)} onClick={() => review("reject")}>驳回</Button>
        <Button disabled={saving || invalidNote.test(note)} onClick={() => review("approve")}>通过</Button>
      </div>
    </> : pending ? <p className="text-muted-foreground">{row.own ? "本人申请，等待其他管理员审批" : "待管理员审批"}</p> :
      <div className="border-t pt-2"><strong>{rejected ? "已驳回" : "已通过"}</strong> · {row.reviewedBy}{row.reviewedAt && " · " + time(row.reviewedAt)}
        {row.reviewNote && <p className="mt-1 text-muted-foreground">{row.reviewNote}</p>}
      </div>}
  </article>;
}
