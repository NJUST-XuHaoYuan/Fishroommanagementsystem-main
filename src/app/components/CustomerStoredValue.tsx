import { useEffect, useRef, useState } from "react";
import { Pencil, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent, type NewCustomerSession } from "../utils/newCustomerEvidence";
import { usePermission } from "../utils/permissions";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type Account = { customerId: string; enabled: boolean; balanceFen: number; version: number };
type Snapshot = { accounts: Map<string, Account>; canManage: boolean };
type Selection = { customer: Customer; account: Account };
const endpoint = "/api/customers/stored-value";
const maxFen = 9_999_999_999;
const invalidNote = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

// Keep the wire representation in integer fen. In particular, never round pasted values.
export function parseBalanceFen(text: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

function money(fen: number) {
  return "¥" + Math.floor(fen / 100).toLocaleString("zh-CN") + "." + String(fen % 100).padStart(2, "0");
}

function validAccount(row: Account) {
  return row && typeof row.customerId === "string" && Boolean(row.customerId.trim()) &&
    typeof row.enabled === "boolean" && Number.isSafeInteger(row.balanceFen) && row.balanceFen >= 0 &&
    row.balanceFen <= maxFen && (row.enabled || row.balanceFen === 0) && Number.isSafeInteger(row.version) && row.version > 0;
}

export function readStoredValue(body: { accounts?: Account[]; canManage?: boolean }): Snapshot {
  const invalid = "储值资料不完整，请重新加载。";
  if (!Array.isArray(body?.accounts) || typeof body.canManage !== "boolean") throw new Error(invalid);
  const accounts = new Map<string, Account>();
  for (const row of body.accounts) {
    if (!validAccount(row) || accounts.has(row.customerId)) throw new Error(invalid);
    accounts.set(row.customerId, row);
  }
  return { accounts, canManage: body.canManage };
}

export function storedValueChange(account: Account, amount: string, note: string, disable = false) {
  const balanceFen = disable ? 0 : parseBalanceFen(amount);
  if (disable && (!account.enabled || account.balanceFen !== 0)) return null;
  if (balanceFen === null || (!disable && account.enabled && balanceFen === account.balanceFen)) return null;
  const reason = disable ? "取消储值会员" : note.trim() || (!account.enabled ? "开通储值会员" : "");
  if (!reason || [...reason].length > 120 || invalidNote.test(reason)) return null;
  return { customerId: account.customerId, enabled: !disable, balanceFen, expectedVersion: account.version, reason };
}

async function request(signal: AbortSignal, change?: NonNullable<ReturnType<typeof storedValueChange>>) {
  const response = await fetch(endpoint, {
    method: change ? "POST" : "GET", headers: authJsonHeaders(), cache: "no-store", signal,
    body: change ? JSON.stringify(change) : undefined,
  });
  const body = await response.json().catch(() => null);
  if (response.status === 409 && body?.code === "STORED_VALUE_CONFLICT") throw new Error("储值资料已变化，请核对最新余额后重新操作。");
  if (response.status === 401 || response.status === 403) throw new Error("请重新登录并确认储值权限。");
  if (!response.ok || body?.ok !== true) throw new Error(typeof body?.error === "string" ? body.error :
    change ? "保存结果待确认，请核对最新余额。" : "储值资料加载失败。");
  return body;
}

export function StoredValueLabel({ account, open }: { account?: Account; open?: () => void }) {
  if (!account?.enabled) return open ? (
    <Button variant="link" size="sm" className="block h-auto px-0 py-1 text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-primary max-md:min-h-10"
      onClick={open}>设为储值会员</Button>
  ) : null;
  const label = <span className="inline-flex flex-wrap items-baseline gap-x-1.5 text-xs font-medium text-primary">
    储值会员 <strong className="whitespace-nowrap text-sm tabular-nums">{money(account.balanceFen)}</strong>
  </span>;
  return open ? (
    <button type="button" className="flex items-center gap-1 rounded py-1 text-left text-primary hover:underline max-md:min-h-10"
      onClick={open} title="调整储值余额">{label}<Pencil className="size-3 shrink-0" aria-hidden="true" /><span className="sr-only">调整储值余额</span></button>
  ) : <div className="mt-1">{label}</div>;
}

// Keep balances out of the editable customer store, local storage and generic customer patches.
export function useCustomerStoredValue() {
  const { state: { user } } = useStore();
  const finance = usePermission("finance").canUpdate;
  const [session] = useState(captureNewCustomerSession);
  const allowed = (usePermission("customers").canUpdate || finance) && isNewCustomerSessionCurrent(session, user);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [onlyMembers, setOnlyMembers] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reload = () => { setSnapshot(null); setRefresh(n => n + 1); };

  useEffect(() => {
    const controller = new AbortController();
    const current = () => isNewCustomerSessionCurrent(session);
    setError("");
    setSelection(null);
    setSnapshot(null);
    if (!allowed || !current()) return;
    function checkSession() {
      if (current()) return;
      controller.abort();
      setSelection(null);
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
      window.clearTimeout(timer);
      window.removeEventListener("storage", checkSession);
    };
  }, [allowed, session, refresh]);

  // Recheck after another tab was active, never replacing a draft's original version.
  useEffect(() => {
    if (!allowed || selection) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [allowed, selection]);

  const data = allowed ? snapshot : null;
  const canManage = finance && Boolean(data?.canManage);
  const toolbar = !allowed ? null : error ? <div className="col-span-2 flex flex-wrap items-center gap-2">
    <span className="text-sm text-destructive" role="alert">{error}</span>
    <Button variant="outline" size="sm" onClick={reload}>重新加载</Button>
    {onlyMembers && <Button variant="outline" size="sm" onClick={() => setOnlyMembers(false)}>显示全部客户</Button>}
  </div> : (
    <Button variant={onlyMembers ? "default" : "outline"} size="sm" aria-pressed={onlyMembers}
      className="min-h-11 sm:min-h-0" disabled={!data} onClick={() => setOnlyMembers(value => !value)}>
      <Wallet className="size-4" aria-hidden="true" />{data ? "只看储值会员" : "储值加载中…"}
    </Button>
  );

  function render(customer: Customer) {
    if (!data) return null;
    const account = data.accounts.get(customer.id);
    return <StoredValueLabel account={account} open={canManage ? () => setSelection({
      customer, account: account ?? { customerId: customer.id, enabled: false, balanceFen: 0, version: 0 },
    }) : undefined} />;
  }

  const dialog = selection && session && canManage && <StoredValueEditor selection={selection} session={session}
    close={() => setSelection(null)} complete={() => { setSelection(null); reload(); }} />;
  const emptyMessage = !data ? error || "正在加载储值资料…" : "没有符合条件的储值会员";
  return { toolbar, render, dialog, emptyMessage, filter: allowed && onlyMembers, isMember: (id: string) => data?.accounts.get(id)?.enabled };
}

function StoredValueEditor({ selection, session, close, complete }: {
  selection: Selection; session: NewCustomerSession; close: () => void; complete: () => void;
}) {
  const { customer, account } = selection;
  const { state: { user, customers } } = useStore();
  const [amount, setAmount] = useState(account.enabled ? "" : "0.00");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const writer = useRef<AbortController | null>(null);
  useEffect(() => () => { writer.current?.abort(); writer.current = null; }, []);
  const title = account.enabled ? "调整储值余额" : "设为储值会员";
  const change = storedValueChange(account, amount, note);
  const fen = parseBalanceFen(amount);
  const contact = [customer.phone && "手机 " + customer.phone, customer.wechat && "微信 " + customer.wechat].filter(Boolean).join(" · ");
  const matches = customers.filter(c => c.id === customer.id);
  const stale = matches.length !== 1 || matches[0].name !== customer.name ||
    matches[0].phone !== customer.phone || matches[0].wechat !== customer.wechat;

  async function save(disable = false) {
    const payload = storedValueChange(account, amount, note, disable);
    if (!payload || stale || writer.current) return;
    const action = disable ? "取消储值会员" : title;
    const from = account.enabled ? money(account.balanceFen) : "未开通";
    const to = disable ? "未开通" : money(payload.balanceFen);
    if (!confirmWrite("确认" + action + "？", [customer.name + " · 档案 " + customer.id, contact, from + " → " + to, payload.reason].filter(Boolean).join("\n"))) return;
    if (!isNewCustomerSessionCurrent(session, user)) return toast.error("登录状态已变化，请重新登录。");
    const controller = new AbortController();
    writer.current = controller;
    setSaving(true);
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const result = await request(controller.signal, payload);
      if (!isNewCustomerSessionCurrent(session, user) || controller.signal.aborted) return;
      const saved = result.account;
      if (!validAccount(saved) || saved.customerId !== customer.id || saved.version !== account.version + 1 ||
        saved.enabled !== payload.enabled || saved.balanceFen !== payload.balanceFen) {
        throw new Error("保存结果待确认，请核对最新余额。");
      }
      toast.success(disable ? "已取消储值会员" : "已保存储值余额");
    } catch (err) {
      if (writer.current !== controller || !isNewCustomerSessionCurrent(session, user)) return;
      toast.error(controller.signal.aborted || err instanceof TypeError ? "连接中断，请先核对最新余额。" : (err as Error).message);
    } finally {
      window.clearTimeout(timer);
      if (writer.current === controller && isNewCustomerSessionCurrent(session, user)) complete();
      writer.current = null;
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="break-all">
          <span className="font-medium text-foreground">{customer.name}</span> · 档案 {customer.id}
          {contact && <span className="mt-1 block">{contact}</span>}
        </DialogDescription>
      </DialogHeader>
      {account.enabled && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2">
        <span className="text-sm">当前余额</span>
        <strong className="text-lg tabular-nums">{money(account.balanceFen)}</strong>
      </div>}
      <fieldset disabled={saving || stale} className="grid min-w-0 gap-4">
        <div className="grid gap-2">
          <Label htmlFor="stored-value-yuan">{account.enabled ? "调整后余额（元）" : "初始余额（元）"}</Label>
          <Input id="stored-value-yuan" type="text" inputMode="decimal" autoComplete="off" value={amount} placeholder={account.enabled ? "输入调整后的余额" : "可填 0.00"}
            onFocus={event => event.target.select()} onChange={event => setAmount(event.target.value)}
            aria-invalid={Boolean(amount && fen === null)} aria-describedby="stored-value-note" />
          <span id="stored-value-note" aria-live="polite" className={amount && fen === null ? "text-sm text-destructive" : "text-xs text-muted-foreground"}>
            {amount && fen === null ? "请输入 0 至 99,999,999.99 元，最多两位小数。" :
              account.enabled && fen !== null ? fen === account.balanceFen ? "余额未变化" :
                (fen > account.balanceFen ? "增加 " : "减少 ") + money(Math.abs(fen - account.balanceFen)) :
                "仅登记余额，订单不会自动扣款。"}
          </span>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="stored-value-reason">{account.enabled ? "调整原因（必填）" : "备注（选填）"}</Label>
          <Input id="stored-value-reason" value={note} maxLength={120} autoComplete="off" aria-invalid={invalidNote.test(note)} onChange={event => setNote(event.target.value)}
            placeholder={account.enabled ? "填写本次变动原因" : "例如，登记原有余额"} />
          {invalidNote.test(note) && <span role="alert" className="text-sm text-destructive">请移除特殊控制字符。</span>}
        </div>
      </fieldset>
      {stale && <p role="alert" className="text-sm text-destructive">客户档案已变化，请关闭后重新核对。</p>}
      <p className="text-sm text-muted-foreground">已关联的会员可在小程序查看余额。{account.enabled && account.balanceFen > 0 && "余额为零后才可取消储值会员。"}</p>
      <DialogFooter>
        {account.enabled && account.balanceFen === 0 && <Button className="text-destructive sm:mr-auto" variant="ghost"
          disabled={saving || stale || Boolean(amount || note)} onClick={() => save(true)}>取消储值会员</Button>}
        <Button variant="outline" disabled={saving} onClick={close}>返回</Button>
        <Button disabled={!change || saving || stale} onClick={() => save()}>{saving ? "保存中…" : account.enabled ? "保存余额" : "确认开通"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
