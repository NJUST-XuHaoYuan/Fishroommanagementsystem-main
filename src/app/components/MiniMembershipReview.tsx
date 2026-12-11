import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";

type MembershipApplication = {
  id: string;
  reference: string;
  name: string;
  existingCustomer: boolean | null;
  createdAt: string;
};

type ReviewAction = "link" | "create" | "reject";

const membershipPath = "/api/customers/mini-memberships";

function applicationDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

function contactDetails(customer: Customer) {
  return [
    customer.phone && `手机 ${customer.phone}`,
    customer.wechat && `微信 ${customer.wechat}`,
    customer.douyin && `抖音 ${customer.douyin}`,
  ].filter(Boolean).join(" · ");
}

async function membershipResult(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("登录已过期，请重新登录。");
  if (!response.ok || body.ok !== true) {
    throw new Error(typeof body.error === "string" && body.error ? body.error : fallback);
  }
  return body;
}

export function MiniMembershipReview({ customers }: { customers: Customer[] }) {
  const { state, setState } = useStore();
  const [open, setOpen] = useState(false);
  const [applications, setApplications] = useState<MembershipApplication[]>([]);
  const [referenceInput, setReferenceInput] = useState("");
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingReview = useRef<AbortController | null>(null);
  const backButton = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const referenceErrorId = useId();
  const user = state.user;

  const application = applications.find((item) => item.id === selectedId);
  const selectedCustomer = customers.find((customer) => customer.id === customerId);
  const matches = useMemo(() => {
    const search = customerQuery.trim().toLowerCase();
    return customers.filter((customer) =>
      [customer.name, customer.phone, customer.wechat, customer.douyin].some((value) =>
        value?.toLowerCase().includes(search),
      ),
    );
  }, [customers, customerQuery]);

  useEffect(() => () => pendingReview.current?.abort(), []);

  useEffect(() => {
    if (selectedId) backButton.current?.focus();
  }, [selectedId]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const session = captureNewCustomerSession();

    async function load() {
      try {
        if (!isNewCustomerSessionCurrent(session, user)) throw new Error("登录状态已变化，请重新登录。");
        const path = reference ? `${membershipPath}?${new URLSearchParams({ reference })}` : membershipPath;
        const response = await fetch(path, {
          headers: authJsonHeaders(), signal: controller.signal, cache: "no-store",
        });
        const body = await membershipResult(response, "会员申请加载失败，请重试。");
        if (controller.signal.aborted || !isNewCustomerSessionCurrent(session, user)) return;
        if (!Array.isArray(body.applications)) throw new Error("会员申请数据加载失败，请重试。");
        setApplications(body.applications);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof TypeError ? "网络连接失败，请检查网络后重试。" :
            cause instanceof Error ? cause.message : "会员申请加载失败，请重试。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    setLoading(true);
    setError("");
    void load();
    return () => controller.abort();
  }, [open, loadAttempt, reference, user]);

  const refreshApplications = () => {
    setLoading(true);
    setLoadAttempt((count) => count + 1);
  };

  const searchApplications = (value: string) => {
    const normalizedReference = value.trim().toUpperCase();
    if (normalizedReference && !/^[0-9A-F]{16}$/.test(normalizedReference)) {
      setReferenceError("请输入完整的 16 位申请编号。");
      return;
    }
    setReferenceError("");
    setReferenceInput(normalizedReference);
    setReference(normalizedReference);
    refreshApplications();
  };

  const selectApplication = (item?: MembershipApplication) => {
    setSelectedId(item?.id ?? "");
    setCustomerQuery(item?.name ?? "");
    setCustomerId("");
    setError("");
  };

  const backToList = () => {
    selectApplication();
    requestAnimationFrame(() => refreshButton.current?.focus());
  };

  const changeOpen = (nextOpen: boolean) => {
    if (pendingReview.current) return;
    if (nextOpen) {
      setApplications([]);
      setReferenceInput("");
      setReference("");
      setReferenceError("");
      setLoading(true);
      selectApplication();
    }
    setOpen(nextOpen);
  };

  const review = async (action: ReviewAction) => {
    if (!application || user?.role !== "admin" || pendingReview.current) return;
    const session = captureNewCustomerSession();
    if (!isNewCustomerSessionCurrent(session, user)) {
      setError("登录状态已变化，请重新登录。");
      return;
    }

    if (action === "link") {
      if (!selectedCustomer || !confirmWrite("确认关联此客户？",
        `请通过客户「${selectedCustomer.name}」原有的联系方式，核实本人提交的申请编号为 ${application.reference}。`,
      )) return;
    }
    if (action === "create") {
      if (application.existingCustomer === true || !confirmWrite("确认新建并开通会员？",
        `已核实申请人身份，确认暂无对应档案。将使用昵称「${application.name}」新建客户档案。`,
      )) return;
    }
    if (action === "reject" && !confirmWrite("确认拒绝此申请？", `申请编号 ${application.reference}`)) return;

    const controller = new AbortController();
    pendingReview.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${membershipPath}/${encodeURIComponent(application.id)}/review`, {
        method: "POST",
        headers: authJsonHeaders(),
        cache: "no-store",
        signal: controller.signal,
        body: JSON.stringify(action === "link" ? { action, customerId } : { action }),
      });
      const body = await membershipResult(response, "会员申请审核失败，请刷新申请后重试。");
      if (controller.signal.aborted || !isNewCustomerSessionCurrent(session, user)) return;

      const customer: Customer | undefined = body.customer;
      if (action === "create" && customer?.id) {
        setState((current) => {
          if (!isNewCustomerSessionCurrent(session, current.user) || current.customers.some((item) => item.id === customer.id)) {
            return current;
          }
          const sources = current.customerSources ?? [];
          return {
            ...current,
            customers: [...current.customers, customer],
            customerSources: customer.source && !sources.includes(customer.source) ? [...sources, customer.source] : sources,
          };
        });
      }
      setApplications((current) => current.filter((item) => item.id !== application.id));
      backToList();
      toast.success(action === "reject" ? "已拒绝会员申请" : "已开通会员");
    } catch (cause) {
      if (!controller.signal.aborted && isNewCustomerSessionCurrent(session, user)) {
        setError(cause instanceof TypeError ? "连接中断，请返回列表并刷新，确认申请状态。" :
          cause instanceof Error ? cause.message : "会员申请审核失败，请重试。");
      }
    } finally {
      pendingReview.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0">
          <UserRoundCheck className="size-3.5" aria-hidden="true" /> 小程序会员审核
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>小程序会员审核</DialogTitle>
          <DialogDescription>核对申请人身份后，关联已有客户档案或新建档案。</DialogDescription>
        </DialogHeader>

        {application ? (
          <section className="space-y-4" aria-label="审核会员申请" aria-busy={busy}>
            <Button ref={backButton} type="button" variant="outline" className="min-h-11" disabled={busy} onClick={backToList}>
              <ArrowLeft className="size-4" aria-hidden="true" /> 返回申请列表
            </Button>

            <dl className="grid gap-3 rounded-md border bg-muted/40 p-3 text-sm sm:grid-cols-3">
              <div className="min-w-0">
                <dt className="text-muted-foreground">申请昵称</dt>
                <dd className="break-words font-medium">{application.name}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">审核状态</dt>
                <dd className="font-medium">待核实</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">申请编号</dt>
                <dd className="break-all font-mono font-medium">{application.reference}</dd>
              </div>
            </dl>

            <div className="space-y-2">
              <label className="grid gap-1.5 text-sm font-medium">
                查找已有客户档案
                <Input className="min-h-11" value={customerQuery} disabled={busy} placeholder="姓名、手机号、微信号或抖音号" onChange={(event) => {
                  setCustomerQuery(event.target.value);
                  setCustomerId("");
                }} />
              </label>
              <label className="grid gap-1.5 text-sm font-medium">
                选择客户档案
                <select className="min-h-11 w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm" value={customerId} disabled={busy || matches.length === 0} onChange={(event) => setCustomerId(event.target.value)}>
                  <option value="">{matches.length ? "请选择客户" : "没有匹配的档案"}</option>
                  {matches.slice(0, 50).map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name} · {contactDetails(customer) || `档案 ${customer.id.slice(-8)}`}
                    </option>
                  ))}
                </select>
              </label>
              {matches.length > 50 && <p className="text-sm text-muted-foreground">仅显示前 50 条，请输入更具体的关键词。</p>}
              <p className="text-sm text-muted-foreground">先通过客户原有的联系方式核实本人和申请编号，再确认关联。</p>
            </div>

            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {busy && <p role="status" className="text-sm text-muted-foreground">正在提交审核…</p>}
            <div className="flex flex-wrap gap-2 border-t pt-4">
              <Button type="button" className="min-h-11" disabled={busy || !selectedCustomer} onClick={() => void review("link")}>关联已有客户</Button>
              {application.existingCustomer !== true && (
                <Button type="button" className="min-h-11" variant="outline" disabled={busy || Boolean(selectedCustomer)} onClick={() => void review("create")}>
                  新建客户并开通
                </Button>
              )}
              <Button type="button" className="min-h-11 text-destructive" variant="ghost" disabled={busy} onClick={() => void review("reject")}>拒绝申请</Button>
            </div>
          </section>
        ) : (
          <section className="space-y-3" aria-label="待审核会员申请" aria-busy={loading}>
            <form role="search" aria-label="按申请编号搜索" className="space-y-2" onSubmit={(event) => {
              event.preventDefault();
              searchApplications(referenceInput);
            }}>
              <div className="flex items-end gap-2">
                <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium">
                  申请编号
                  <Input className="min-h-11 font-mono" value={referenceInput} placeholder="输入 16 位编号" autoComplete="off" spellCheck={false}
                    aria-invalid={Boolean(referenceError)} aria-describedby={referenceError ? referenceErrorId : undefined} onChange={(event) => {
                      setReferenceInput(event.target.value);
                      setReferenceError("");
                    }} />
                </label>
                <Button type="submit" className="min-h-11 shrink-0">搜索</Button>
                <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={!referenceInput && !reference} onClick={() => searchApplications("")}>清除</Button>
              </div>
              {referenceError && <p id={referenceErrorId} role="alert" className="text-sm text-destructive">{referenceError}</p>}
            </form>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{reference ? "搜索结果" : "待审核申请"}{!loading && !error && `（${applications.length}）`}</h3>
              <Button ref={refreshButton} type="button" className="min-h-11" variant="outline" size="sm" disabled={loading} onClick={refreshApplications}>刷新</Button>
            </div>
            {loading && <p role="status" className="py-3 text-sm text-muted-foreground">正在加载申请…</p>}
            {error && <p role="alert" className="py-3 text-sm text-destructive">{error}</p>}
            {!loading && !error && (applications.length ? (
              <ul className="max-h-[50dvh] divide-y overflow-y-auto rounded-md border">
                {applications.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => selectApplication(item)}>
                      <span className="min-w-0 break-words font-medium">{item.name}</span>
                      <span className="min-w-0 break-all text-xs text-muted-foreground">{item.reference} · {applicationDate(item.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-muted-foreground">{reference ? "未找到该编号的待审核申请。" : "暂无待审核的会员申请。"}</p>)}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
