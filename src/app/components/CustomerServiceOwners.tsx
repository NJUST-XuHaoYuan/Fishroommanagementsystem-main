import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightLeft, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { isMemberNumber } from "./MemberNumber";
import { SearchableSelect } from "./SearchableSelect";
import { ServiceWechatDirectory } from "./ServiceWechatDirectory";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Binding = {
  customerId: string;
  ownerId: string;
  ownerName: string;
  source: "history" | "created" | "first_order" | "transfer" | "unassigned";
  isMine: boolean;
  canApply: boolean;
  canTakeOver: boolean;
  pending: boolean;
};
type Transfer = {
  id: string;
  kind: "transfer" | "takeover";
  applicantId: string;
  applicantName: string;
  customerId: string;
  customerName: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  note: string;
};
type OwnerData = {
  actorId: string;
  bindings: Binding[];
  memberNumbers?: { customerId: string; memberNo: string }[];
  voucherBalances?: { customerId: string; count: number; total: number }[];
  candidates: { id: string; name: string }[];
  requests: Transfer[];
  canReview: boolean;
};
type Application = Pick<Customer, "id" | "name"> & { kind: Transfer["kind"]; expectedOwnerId: string };
type View = "history" | Application;
const path = "/api/customers/service-owners";

function personLabel(data: OwnerData, id: string, name: string) {
  if (!id) return "未分配";
  return data.candidates.some(person => person.id !== id && person.name === name)
    ? `${name}（${id.slice(-8)}）` : name;
}
const sources = { history: "按历史订单分配", created: "建档时绑定给建档人", first_order: "按首单分配", transfer: "经管理员审批转交", unassigned: "尚未分配专属客服" };
const statuses = { pending: "待审批", approved: "已通过", rejected: "已驳回" };
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });
function time(value: string | null) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? dateFormat.format(ms) : "—";
}

export function serviceApplicationKind(owner: Binding | undefined) {
  if (!owner || owner.pending) return null;
  if (owner.isMine) return owner.canApply ? "transfer" : null;
  return owner.canTakeOver === true ? "takeover" : null;
}

// Preserve the action and original owner shown when opening the dialog. A
// refresh can invalidate the application, but must never change its direction.
export function serviceApplicationPayload(view: Application, data: OwnerData, selectedId: string, reason: string) {
  const owner = data.bindings.find(row => row.customerId === view.id);
  if (!owner || owner.ownerId !== view.expectedOwnerId || serviceApplicationKind(owner) !== view.kind || !reason.trim()) return null;
  const targetId = view.kind === "takeover" ? data.actorId : selectedId;
  if (!targetId || targetId === owner.ownerId || !data.candidates.some(person => person.id === targetId)) return null;
  return view.kind === "takeover"
    ? { customerId: view.id, kind: view.kind, expectedOwnerId: view.expectedOwnerId, reason: reason.trim() }
    : { customerId: view.id, toId: targetId, reason: reason.trim() };
}

export function TransferParties({ data, item }: { data: OwnerData; item: Transfer }) {
  return <>
    <span className="block">{personLabel(data, item.fromId, item.fromName)} → {personLabel(data, item.toId, item.toName)}</span>
    <span className="block text-xs text-muted-foreground">
      申请人 {personLabel(data, item.applicantId, item.applicantName)} · {item.kind === "takeover" ? "申请接手" : "申请转交"} · {time(item.createdAt)}
    </span>
  </>;
}

async function request(url: string, signal: AbortSignal, payload?: object) {
  const response = await fetch(url, {
    method: payload ? "POST" : "GET", headers: authJsonHeaders(), cache: "no-store", signal,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    throw new Error(response.status === 401 ? "登录已过期，请重新登录。" : data?.error || "无法获取客服转交信息，请刷新重试。");
  }
  return data;
}

// Keep assignments outside the editable customer payload and use the full-history result from the server.
export function useCustomerServiceOwners() {
  const { state: { user, customers } } = useStore();
  const [data, setData] = useState<OwnerData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const session = captureNewCustomerSession();
    const current = () => !controller.signal.aborted && isNewCustomerSessionCurrent(session, user);
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      if (!current()) return;
      controller.abort();
      setError("客服信息加载超时。");
      setLoading(false);
    }, 15000);
    void request(path, controller.signal).then(result => {
      if (!Array.isArray(result.bindings) || !Array.isArray(result.requests) || !Array.isArray(result.candidates))
        throw new Error("客服信息不完整，请刷新重试。");
      if (current()) setData(result);
    }).catch(error => {
      if (current()) setError(error instanceof TypeError ? "加载客服信息失败，请检查网络。" : error.message);
    }).finally(() => {
      window.clearTimeout(timer);
      if (current()) setLoading(false);
    });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [user, version, customers?.length]);

  const memberNumbers = useMemo(() => {
    const result = new Map<string, string>();
    if (!loading && !error && Array.isArray(data?.memberNumbers)) {
      for (const row of data.memberNumbers) {
        if (row?.customerId && isMemberNumber(row.memberNo)) result.set(row.customerId, row.memberNo);
      }
    }
    return result;
  }, [data, loading, error]);
  const voucherBalances = useMemo(() => {
    if (loading || error || !Array.isArray(data?.voucherBalances)) return null;
    const result = new Map<string, { count: number; total: number }>();
    for (const row of data.voucherBalances) {
      if (!row?.customerId || !Number.isSafeInteger(row.count) || row.count < 1 ||
          !Number.isSafeInteger(row.total) || row.total < 1 || result.has(row.customerId)) return null;
      result.set(row.customerId, row);
    }
    return result;
  }, [data, loading, error]);
  const owners = useMemo(() => new Map(data?.bindings.map(binding => [binding.customerId, binding])), [data]);
  const pending = useMemo(() => new Set(data?.requests.filter(r => r.status === "pending").map(r => r.customerId)), [data]);
  const canReview = user?.role === "admin" && data?.canReview === true;
  const hasTransfers = canReview || data?.requests.length || data?.bindings.some(b => b.isMine || b.canTakeOver);
  const toolbar = <>
    {error && <div className="flex flex-wrap items-center gap-2">
      <span role="alert" className="text-sm text-destructive">{error}</span>
      <Button size="sm" variant="outline" onClick={refresh}>重新加载</Button>
    </div>}
    {hasTransfers && <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={() => { setView("history"); refresh(); }}>
      <ArrowRightLeft className="size-4" aria-hidden="true" />
      {canReview ? "客服转交审批" : "我的转交申请"}
      {pending.size > 0 && <span className="rounded-full bg-primary px-2 text-xs text-primary-foreground">
        {pending.size}<span className="max-sm:sr-only"> 待审批</span>
      </span>}
    </Button>}
    {canReview && user && <ServiceWechatDirectory key={user.username} username={user.username} />}
    {view && data && <TransfersDialog view={view} data={data} canReview={canReview} loading={loading}
      loadError={error} refresh={refresh} close={() => setView(null)} />}
  </>;

  function renderOwner(customer: Customer) {
    if (error) return <span className="text-muted-foreground">加载失败</span>;
    if (!data) return <span className="text-muted-foreground">加载中…</span>;
    const owner = owners.get(customer.id);
    if (!owner) return <span className="text-muted-foreground">{loading ? "加载中…" : "未分配"}</span>;
    const kind = serviceApplicationKind(owner);
    return <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium" title={sources[owner.source]}>{personLabel(data, owner.ownerId, owner.ownerName)}{owner.isMine && "（我）"}</span>
      {owner.pending || pending.has(customer.id)
        ? <span className="text-xs text-muted-foreground">转交待审批</span>
        : kind && (
          <Button type="button" variant="link" size="sm" className="min-h-10 px-0 text-xs underline md:min-h-8"
            disabled={loading} onClick={() => {
              setView({ id: customer.id, name: customer.name, kind, expectedOwnerId: owner.ownerId });
              refresh();
            }}>{kind === "takeover" ? "申请转给我" : "申请转交"}</Button>
        )}
    </div>;
  }
  return { owners, memberNumbers, voucherBalances, renderOwner, toolbar, refresh, loaded: Boolean(data && !error && !loading) };
}

function TransfersDialog({ view, data, canReview, loading, loadError, refresh, close }: {
  view: View; data: OwnerData; canReview: boolean; loading: boolean; loadError: string;
  refresh: () => void; close: () => void;
}) {
  const { state: { user } } = useStore();
  const [toId, setToId] = useState("");
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writer = useRef<AbortController | null>(null);
  useEffect(() => () => writer.current?.abort(), []);
  const applying = view !== "history";
  const takeover = applying && view.kind === "takeover";
  const owner = applying ? data.bindings.find(row => row.customerId === view.id) : undefined;
  const available = applying && owner?.ownerId === view.expectedOwnerId && serviceApplicationKind(owner) === view.kind;
  const candidates = data.candidates.filter(person => person.id !== owner?.ownerId);
  const target = candidates.find(person => person.id === (takeover ? data.actorId : toId));
  const selected = data.requests.find(row => row.id === selectedId);
  const pendingReview = canReview && selected?.status === "pending";
  const disabled = busy || loading || Boolean(loadError);
  const reset = (id = "") => { setSelectedId(id); setText(""); setError(""); };

  const submit = async (action: "apply" | "approve" | "reject") => {
    if (disabled || writer.current) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, user)) return setError("登录状态已变化，请重新打开。");
    const reason = text.trim();
    let url = path + "/requests";
    let payload: object;
    if (action === "apply") {
      if (!applying || !target) return;
      const application = serviceApplicationPayload(view, data, toId, reason);
      if (!application) return;
      if (!confirmWrite(takeover ? "提交接手申请？" : "提交转交申请？", `管理员审批通过后，客户「${view.name}」将由${takeover ? "你" : `「${personLabel(data, target.id, target.name)}」`}负责。`)) return;
      payload = application;
    } else {
      if (!selected || !pendingReview || (action === "reject" && !reason)) return;
      if (!confirmWrite(action === "approve" ? "确认通过转交？" : "确认驳回申请？",
        action === "approve" ? `客户「${selected.customerName}」的专属客服将变更为「${personLabel(data, selected.toId, selected.toName)}」。`
          : `驳回后，客户「${selected.customerName}」的客服归属不变。`)) return;
      url += `/${encodeURIComponent(selected.id)}/review`;
      payload = { action, note: reason };
    }
    const controller = new AbortController();
    writer.current = controller;
    setBusy(true);
    setError("");
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const { request: result } = await request(url, controller.signal, payload);
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session, user)) return;
      const expectedStatus = action === "apply" ? "pending" : action === "approve" ? "approved" : "rejected";
      if (!result?.id || result.status !== expectedStatus ||
        (applying ? result.customerId !== view.id || result.toId !== target?.id : result.id !== selectedId))
        throw new Error("操作结果待确认，请查看转交记录。");
      window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
      toast.success(action === "apply" ? "申请已提交，管理员可在站内信审批" : action === "approve" ? "已转交客户" : "已驳回，原客服不变");
      if (applying) close();
      else reset();
    } catch (error) {
      if (!isNewCustomerSessionCurrent(session, user)) return;
      setError(controller.signal.aborted || error instanceof TypeError
        ? "连接中断，提交结果待确认，请核对转交记录。" : (error as Error).message);
    } finally {
      window.clearTimeout(timer);
      writer.current = null;
      if (isNewCustomerSessionCurrent(session, user)) {
        setBusy(false);
        refresh();
      }
    }
  };

  const visible = data.requests.filter(row => [row.customerName, row.customerId, row.fromName, row.toName, row.applicantName]
    .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const title = applying ? takeover ? "申请转给我" : "申请转交客户" : canReview ? "客服转交审批" : "我的转交申请";
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="min-w-0 grid-cols-1 text-sm [overflow-wrap:anywhere]">
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>管理员审批通过后，只有新客服可以为该客户建单。历史订单负责人和小程序关联保持不变。</DialogDescription>
      </DialogHeader>
      {loadError ? <div className="flex flex-wrap items-center gap-2">
        <span role="alert" className="text-destructive">{loadError}</span>
        <Button size="sm" variant="outline" onClick={refresh}>重新加载</Button>
      </div> : applying ? <>
        <div className="space-y-1 border-y py-3">
          <p className="font-semibold">{view.name}</p>
          <p className="text-xs text-muted-foreground">档案 {view.id} · 当前客服 {owner && personLabel(data, owner.ownerId, owner.ownerName)}</p>
        </div>
        {!available ? <p role="status">当前无法申请转交，请查看最新客服和转交记录。</p> :
          takeover && !target ? <p role="status">当前账号无法接收客户，请刷新后重试。</p> :
          candidates.length === 0 ? <p role="status">暂无其他可接收客户的客服。</p> : <>
            {takeover && target ? <p>接收客服 <strong>{personLabel(data, target.id, target.name)}（我）</strong></p> : <div className="grid gap-2">
              <span className="font-medium">新客服</span>
              <SearchableSelect label="新客服" placeholder="选择接收客户的人员" searchPlaceholder="搜索姓名"
                value={toId} onChange={setToId} disabled={disabled}
                options={candidates.map(person => ({ value: person.id, label: personLabel(data, person.id, person.name) }))} />
            </div>}
            <label className="grid gap-2 font-medium">{takeover ? "申请原因" : "转交原因"}
              <Textarea value={text} onChange={event => setText(event.target.value)} maxLength={500}
                placeholder={takeover ? "请说明为什么需要由你负责该客户" : "说明需要转交的原因"} required readOnly={disabled} />
            </label>
          </>}
      </> : selected ? <>
        <div className="space-y-1 border-y py-3">
          <p className="font-semibold">{selected.customerName} · {statuses[selected.status]}</p>
          <p className="text-xs text-muted-foreground">档案 {selected.customerId}</p>
          <TransferParties data={data} item={selected} />
        </div>
        <div className="space-y-1">
          <p className="font-medium">{selected.kind === "takeover" ? "申请原因" : "转交原因"}</p>
          <p className="whitespace-pre-wrap">{selected.reason}</p>
        </div>
        {pendingReview && <label className="grid gap-2 font-medium">审批说明（驳回时必填）
          <Textarea value={text} onChange={event => setText(event.target.value)} maxLength={500}
            placeholder="填写审批说明或驳回原因" readOnly={disabled} />
        </label>}
        {selected.status !== "pending" && <div className="space-y-1">
          <p className="font-medium">审批结果 · {statuses[selected.status]}</p>
          <p className="text-xs text-muted-foreground">{selected.reviewedBy} · {time(selected.reviewedAt)}</p>
          {selected.note && <p className="whitespace-pre-wrap">{selected.note}</p>}
        </div>}
      </> : <>
        <div className="flex items-center gap-2">
          <Input className="min-h-11" aria-label="搜索转交申请" placeholder="搜索客户、档案编号或客服"
            value={query} onChange={event => setQuery(event.target.value)} />
          <Button variant="outline" className="min-h-11" disabled={loading} onClick={refresh}><RefreshCw />刷新</Button>
        </div>
        {loading ? <p role="status">正在加载转交记录…</p> :
          (["pending", "history"] as const).map(group => {
            const rows = visible.filter(item => (item.status === "pending") === (group === "pending"));
            return <section key={group} className="space-y-2">
              <h3 className="font-medium">{group === "pending" ? "待审批" : "审批历史"}（{rows.length}）</h3>
              {rows.length ? <ul className="max-h-[36dvh] divide-y overflow-y-auto rounded-md border">
                {rows.map(item => <li key={item.id}>
                  <button type="button" className="w-full space-y-1 p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2"
                    onClick={() => reset(item.id)}>
                    <span className="flex flex-wrap items-center justify-between gap-1 font-medium">
                      <span>{item.customerName} <span className="text-xs font-normal text-muted-foreground">档案 {item.customerId}</span></span>
                      <span className="shrink-0 text-xs">{statuses[item.status]}</span>
                    </span>
                    <TransferParties data={data} item={item} />
                  </button>
                </li>)}
              </ul> : <p className="text-muted-foreground">{query ? "没有匹配的记录" : group === "pending" ? "暂无待审批申请" : "暂无审批历史"}</p>}
            </section>;
          })}
      </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {loading && (applying || selected) && <p role="status">正在核对最新状态…</p>}
      {(applying || selected) && !loadError && <DialogFooter>
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => applying ? close() : reset()}>
          {applying ? "取消" : "返回列表"}
        </Button>
        {available && candidates.length > 0 && (!takeover || target) && (
          <Button className="min-h-11" disabled={disabled || !target || !text.trim()} onClick={() => void submit("apply")}>
            {busy ? "正在提交…" : takeover ? "提交接手申请" : "提交转交申请"}
          </Button>
        )}
        {pendingReview && <>
          <Button variant="outline" className="min-h-11" disabled={disabled || !text.trim()} onClick={() => void submit("reject")}>驳回申请</Button>
          <Button className="min-h-11" disabled={disabled} onClick={() => void submit("approve")}>通过转交</Button>
        </>}
      </DialogFooter>}
    </DialogContent>
  </Dialog>;
}
