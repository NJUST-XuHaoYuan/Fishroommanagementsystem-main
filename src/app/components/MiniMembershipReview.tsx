import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Search, UserRoundCheck, X } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";
import { MembershipCustomerDetailDialog } from "./NewCustomerLinkedDetailDialog";

type MembershipApplication = {
  id: string;
  reference: string;
  name: string;
  existingCustomer: boolean | null;
  createdAt: string;
};

type ReviewAction = "link" | "create" | "reject";

const membershipPath = "/api/customers/mini-memberships";
const customerResultLimit = 20;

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

function normalizeCustomerSearch(value?: string | null) {
  const text = String(value ?? "").normalize("NFKC").trim().toLowerCase();
  return /^[+\d() .-]+$/.test(text) ? text.replace(/[() .-]/g, "") : text;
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
  const [detailCustomerId, setDetailCustomerId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingReview = useRef<AbortController | null>(null);
  const backButton = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const customerSearch = useRef<HTMLInputElement | null>(null);
  const firstCustomerResult = useRef<HTMLButtonElement | null>(null);
  const linkButton = useRef<HTMLButtonElement | null>(null);
  const referenceErrorId = useId();
  const user = state.user;

  const application = applications.find((item) => item.id === selectedId);
  const selectedCustomer = customers.find((customer) => customer.id === customerId);
  const openCustomerDetail = (id: string, button: HTMLButtonElement) => {
    button.focus({ preventScroll: true });
    setDetailCustomerId(id);
  };
  const customerIndex = useMemo(() => customers.map((customer) => ({
    customer,
    fields: [customer.name, customer.phone, customer.wechat, customer.douyin].map(normalizeCustomerSearch),
  })), [customers]);
  const searchTerm = normalizeCustomerSearch(customerQuery);
  const applicantNickname = normalizeCustomerSearch(application?.name);
  const matches = useMemo(() => {
    const term = searchTerm || applicantNickname;
    if (!term) return [];
    return customerIndex.flatMap(({ customer, fields }) => {
      if (fields.includes(term)) return [{ customer, rank: 0 }];
      if (!searchTerm) return [];
      if (fields.some((value) => value.startsWith(term))) return [{ customer, rank: 1 }];
      if (fields.some((value) => value.includes(term))) return [{ customer, rank: 2 }];
      return [];
    }).sort((left, right) => left.rank - right.rank);
  }, [customerIndex, searchTerm, applicantNickname]);

  useEffect(() => () => pendingReview.current?.abort(), []);

  useEffect(() => {
    if (!selectedId) return;
    if (window.matchMedia("(pointer: fine) and (min-width: 640px)").matches) customerSearch.current?.focus();
    else backButton.current?.focus();
  }, [selectedId]);

  useEffect(() => { if (customerId) linkButton.current?.focus(); }, [customerId]);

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
    setCustomerQuery("");
    setCustomerId("");
    setDetailCustomerId("");
    setError("");
  };

  const backToList = () => {
    selectApplication();
    requestAnimationFrame(() => refreshButton.current?.focus());
  };

  const changeOpen = (nextOpen: boolean) => {
    if (pendingReview.current) return;
    if (!nextOpen) setDetailCustomerId("");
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
      if (selectedCustomer || application.existingCustomer === true || !confirmWrite("确认新建并开通会员？",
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
          <section className="min-w-0 space-y-4" aria-label="审核会员申请" aria-busy={busy}>
            <Button ref={backButton} type="button" variant="outline" className="min-h-11" disabled={busy} onClick={backToList}>
              <ArrowLeft className="size-4" aria-hidden="true" /> 返回申请列表
            </Button>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border bg-muted/40 p-3 text-sm sm:grid-cols-3">
              <div className="min-w-0">
                <dt className="text-muted-foreground">申请昵称</dt>
                <dd className="break-words font-medium">{application.name}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">审核状态</dt>
                <dd className="font-medium">待核实</dd>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <dt className="text-muted-foreground">申请编号</dt>
                <dd className="break-all font-mono font-medium">{application.reference}</dd>
              </div>
            </dl>

            {selectedCustomer ? (
              <section className="min-w-0 space-y-2" aria-label="已选客户档案">
                <h3 className="text-sm font-medium">已选客户档案</h3>
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary/5 p-3">
                  <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1 basis-20">
                    <div className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{selectedCustomer.name}</div>
                    <div className="break-words text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{contactDetails(selectedCustomer) || `档案 ${selectedCustomer.id.slice(-8)}`}</div>
                  </div>
                  <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={busy}
                    onClick={event => openCustomerDetail(selectedCustomer.id, event.currentTarget)}>详情</Button>
                  <Button type="button" variant="ghost" className="min-h-11 shrink-0 px-2" disabled={busy} onClick={() => {
                    setCustomerId("");
                    setError("");
                    requestAnimationFrame(() => customerSearch.current?.focus());
                  }}>更换客户</Button>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">请通过档案里的联系方式核实本人和申请编号，再确认关联。</p>
              </section>
            ) : (
              <section className="min-w-0 space-y-2" aria-label="查找客户档案">
                <label htmlFor="mini-membership-customer-search" className="block text-sm font-medium">查找客户档案</label>
                <div className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input id="mini-membership-customer-search" ref={customerSearch} className="min-h-11 pl-9 pr-11" value={customerQuery}
                    disabled={busy} placeholder="姓名、手机号、微信号或抖音号" autoComplete="off" spellCheck={false}
                    onChange={(event) => { setCustomerQuery(event.target.value); setError(""); }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowDown" || event.nativeEvent.isComposing || !firstCustomerResult.current) return;
                      event.preventDefault();
                      firstCustomerResult.current.focus();
                    }} />
                  {customerQuery && <Button type="button" variant="ghost" size="icon" aria-label="清空客户搜索"
                    className="absolute inset-y-0 right-0 h-full w-11" disabled={busy} onClick={() => {
                      setCustomerQuery("");
                      customerSearch.current?.focus();
                    }}><X aria-hidden="true" className="size-4" /></Button>}
                </div>
                {matches.length > 0 ? (
                  <>
                    <p role="status" className="text-xs text-muted-foreground">
                      {searchTerm ? `找到 ${matches.length} 个档案` : `昵称匹配到 ${matches.length} 个档案`}
                      {matches.length > customerResultLimit && `，显示前 ${customerResultLimit} 个`}
                    </p>
                    <ul aria-label="匹配的客户档案" className="max-h-[min(13rem,27dvh)] divide-y overflow-y-auto overscroll-contain rounded-md border">
                      {matches.slice(0, customerResultLimit).map(({ customer }, index) => (
                        <li key={customer.id} className="flex items-center">
                          <button ref={index === 0 ? firstCustomerResult : undefined} type="button"
                            className="flex min-h-12 min-w-0 flex-1 items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
                            disabled={busy} onClick={() => { setCustomerId(customer.id); setError(""); }}>
                            <span className="min-w-0">
                              <span className="block break-words text-sm font-medium [overflow-wrap:anywhere]">{customer.name}</span>
                              <span className="block break-words text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{contactDetails(customer) || `档案 ${customer.id.slice(-8)}`}</span>
                            </span>
                            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                          </button>
                          <Button type="button" variant="outline" size="sm" className="mr-2 min-h-11 shrink-0"
                            aria-label={`档案 ${customer.id.slice(-8)} 详情`} disabled={busy}
                            onClick={event => openCustomerDetail(customer.id, event.currentTarget)}>详情</Button>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : searchTerm && <p role="status" className="rounded-md border bg-muted/40 px-3 py-3 text-sm text-muted-foreground">没有找到匹配的档案，试试手机号或微信号。</p>}
              </section>
            )}

            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {busy && <p role="status" className="text-sm text-muted-foreground">正在提交审核…</p>}
            <div className="flex flex-wrap gap-2 border-t pt-4">
              {selectedCustomer && <Button ref={linkButton} type="button" className="min-h-11" disabled={busy} onClick={() => void review("link")}>关联并开通</Button>}
              {!selectedCustomer && application.existingCustomer !== true && (
                <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => void review("create")}>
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
      {open && application && detailCustomerId && <MembershipCustomerDetailDialog
        customerId={detailCustomerId} onClose={() => setDetailCustomerId("")} />}
    </Dialog>
  );
}
