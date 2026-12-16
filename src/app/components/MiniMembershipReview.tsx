import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { useStore, type Customer } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";
import { MembershipCustomerDetailDialog } from "./NewCustomerLinkedDetailDialog";
import { MembershipCustomerPicker } from "./MembershipCustomerPicker";
import { MembershipApplicationDetail, readApplicationDetail, type ApplicationDetail, type MembershipApplication } from "./MembershipApplicationDetail";
import { MembershipLinkedAccounts, MembershipRelinkReviews } from "./MembershipRelinkManagement";
import { usePermission } from "../utils/permissions";
import { canManageMiniMemberships } from "../utils/miniMembershipPermissions";

type ReviewAction = "link" | "create" | "reject";

const membershipPath = "/api/customers/mini-memberships";

function applicationDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

async function membershipResult(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("登录已过期，请重新登录。");
  if (!response.ok || body.ok !== true) {
    throw new Error(typeof body.error === "string" && body.error ? body.error : fallback);
  }
  return body;
}

function observeSession(notify: () => void) {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
}

type MembershipReviewProps = { customers: Customer[]; onClose?: () => void };

export function MiniMembershipReview({ customers, onClose }: MembershipReviewProps) {
  const { state, activeSiteId } = useStore();
  const orders = usePermission("orders");
  // Switching accounts in another tab must also unmount the applicant's private details.
  const sessionKey = useSyncExternalStore(observeSession, () => captureNewCustomerSession()?.key, () => undefined);
  if (!canManageMiniMemberships(state.user?.role, orders.canCreate)) return null;
  const contextKey = JSON.stringify([state.user?.username, state.user?.role, state.user?.visibleSiteIds, activeSiteId, orders.canCreate, sessionKey]);
  return <MembershipReviewContent key={contextKey} customers={customers} onClose={onClose} />;
}

function MembershipReviewContent({ customers, onClose }: MembershipReviewProps) {
  const { state, setState } = useStore();
  const [session] = useState(captureNewCustomerSession);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"pending" | "linked" | "reviews">("pending");
  const [secondaryBusy, setSecondaryBusy] = useState(false);
  const [applications, setApplications] = useState<MembershipApplication[]>([]);
  const [referenceInput, setReferenceInput] = useState("");
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState("");
  const [selected, setSelected] = useState<MembershipApplication | null>(null);
  const [application, setApplication] = useState<ApplicationDetail | null>(null);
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
  const customerPicker = useRef<HTMLDivElement | null>(null);
  const linkButton = useRef<HTMLButtonElement | null>(null);
  const referenceErrorId = useId();
  const user = state.user;

  const selectedCustomer = customers.find((customer) => customer.id === customerId);
  const openCustomerDetail = (id: string, button: HTMLButtonElement) => {
    button.focus({ preventScroll: true });
    setDetailCustomerId(id);
  };
  useEffect(() => () => pendingReview.current?.abort(), []);

  useEffect(() => {
    if (!selected) return;
    if (application && !application.matches.length && window.matchMedia("(pointer: fine) and (min-width: 640px)").matches) customerPicker.current?.querySelector("input")?.focus({ preventScroll: true });
    else backButton.current?.focus();
  }, [selected, application]);

  useEffect(() => { if (customerId) linkButton.current?.focus(); }, [customerId]);

  useEffect(() => {
    if (!open || tab !== "pending") return;
    const controller = new AbortController();

    async function load() {
      try {
        if (!isNewCustomerSessionCurrent(session, user)) throw new Error("登录状态已变化，请重新登录。");
        const search = new URLSearchParams();
        if (selected) {
          search.set("reference", selected.reference);
          search.set("detail", "1");
        } else if (reference) search.set("reference", reference);
        const path = search.toString() ? `${membershipPath}?${search}` : membershipPath;
        const response = await fetch(path, {
          headers: authJsonHeaders(), signal: controller.signal, cache: "no-store",
        });
        const body = await membershipResult(response, "会员申请加载失败，请重试。");
        if (controller.signal.aborted) return;
        if (!isNewCustomerSessionCurrent(session, user)) throw new Error("登录状态已变化，请重新登录。");
        if (!Array.isArray(body.applications)) throw new Error("会员申请数据加载失败，请重试。");
        if (selected) setApplication(readApplicationDetail(body.applications, selected));
        else setApplications(body.applications);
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
    setApplication(null);
    setError("");
    void load();
    return () => controller.abort();
  }, [open, tab, loadAttempt, reference, user, selected, session]);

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
    setSelected(item ?? null);
    setApplication(null);
    setLoading(true);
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
    if (pendingReview.current || secondaryBusy) return;
    selectApplication();
    setApplications([]);
    if (nextOpen) {
      setTab("pending");
      setReferenceInput("");
      setReference("");
      setReferenceError("");
    }
    setOpen(nextOpen);
    if (!nextOpen) onClose?.();
  };

  const review = async (action: ReviewAction) => {
    if (!application || loading || (action !== "link" && user?.role !== "admin") || pendingReview.current) return;
    if (!isNewCustomerSessionCurrent(session, user)) {
      setApplication(null);
      setError("登录状态已变化，请重新登录。");
      return;
    }

    if (action === "link") {
      if (!selectedCustomer || application.matches.some(match => match.customerId === customerId && match.bound)
        || !confirmWrite("确认关联此客户？",
        `请通过客户「${selectedCustomer.name}」原有的联系方式，核实本人提交的申请编号为 ${application.reference}。`,
      )) return;
    }
    if (action === "create") {
      if (selectedCustomer || application.existingCustomer === true || !confirmWrite("确认新建并开通会员？",
        `${application.matches.length ? "有联系方式相同的档案，请先排除重复建档。\n" : ""}请核实申请人身份。将使用「${application.name}」的申请资料新建客户档案，你将成为该客户的专属客服。`,
      )) return;
    }
    if (action === "reject" && !confirmWrite("确认拒绝此申请？", `申请编号 ${application.reference}`)) return;
    if (!isNewCustomerSessionCurrent(session, user)) {
      setApplication(null);
      setError("登录状态已变化，请重新登录。");
      return;
    }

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
        body: JSON.stringify({ action, reference: application.reference, ...(action === "link" ? { customerId } : {}) }),
      });
      if (!controller.signal.aborted && [401, 403, 404, 409].includes(response.status)) {
        setApplication(null);
        setCustomerId("");
        setCustomerQuery("");
        setDetailCustomerId("");
      }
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
          <UserRoundCheck className="size-3.5" aria-hidden="true" /> 小程序会员关联
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>小程序会员关联</DialogTitle>
          <DialogDescription>首次关联立即生效，改换关联须管理员审核。</DialogDescription>
        </DialogHeader>

        <nav aria-label="会员关联操作" className="flex min-w-0 gap-1 border-b pb-3">{([
          ["pending", "待关联"], ["linked", "已关联"], ...(user?.role === "admin" ? [["reviews", "改换审核"]] : []),
        ] as const).map(([value, label]) => <Button key={value} type="button" variant={tab === value ? "secondary" : "ghost"} className="min-h-11 min-w-0 flex-1 px-2" aria-pressed={tab === value} disabled={busy || secondaryBusy} onClick={() => {
          if (value === tab && !selected) return;
          selectApplication();
          setTab(value as typeof tab);
        }}>{label}</Button>)}</nav>
        {tab === "linked" ? <MembershipLinkedAccounts customers={customers} onDetail={openCustomerDetail} onBusy={setSecondaryBusy} /> : tab === "reviews" && user?.role === "admin" ? <MembershipRelinkReviews customers={customers} onDetail={openCustomerDetail} onBusy={setSecondaryBusy} /> : selected ? (
          <section className="min-w-0 space-y-3" aria-label="审核会员申请" aria-busy={busy || loading}>
            <Button ref={backButton} type="button" variant="ghost" className="min-h-11 px-1" disabled={busy} onClick={backToList}>
              <ArrowLeft className="size-4" aria-hidden="true" /> 返回申请列表
            </Button>
            {loading ? <p role="status" className="text-sm text-muted-foreground">正在加载申请资料…</p> : !application ? <>
              <p role="alert" className="text-sm text-destructive">{error || "无法加载申请资料。"}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={refreshApplications}>重新加载</Button>
            </> : <>
              <MembershipApplicationDetail application={application} />
              <div ref={customerPicker}><MembershipCustomerPicker customers={customers} selectedId={customerId} query={customerQuery} nickname={application.name} recommendations={application.matches}
                onQuery={value => { setCustomerQuery(value); setError(""); }} onSelect={value => { setCustomerId(value); setError(""); }} onDetail={openCustomerDetail} disabled={busy} /></div>
              {selectedCustomer && <p className="text-xs leading-5 text-muted-foreground">请通过原联系方式核实本人和申请编号。关联后会保留原档案资料。</p>}

              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              {busy && <p role="status" className="text-sm text-muted-foreground">正在提交审核…</p>}
              <div className="flex flex-wrap gap-2 border-t pt-4">
                {selectedCustomer && <Button ref={linkButton} type="button" className="min-h-11" disabled={busy} onClick={() => void review("link")}>关联并开通</Button>}
                {user?.role === "admin" && !selectedCustomer && application.existingCustomer !== true && (
                  <Button type="button" className="min-h-11" variant={application.matches.length ? "ghost" : "outline"} disabled={busy} onClick={() => void review("create")}>
                    新建客户并开通
                  </Button>
                )}
                {user?.role === "admin" && <Button type="button" className="min-h-11 text-destructive" variant="ghost" disabled={busy} onClick={() => void review("reject")}>拒绝申请</Button>}
              </div>
            </>}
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
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 font-medium [overflow-wrap:anywhere]">
                        {item.name}
                        {item.matchCount > 0 && <span className="rounded bg-accent px-1.5 py-0.5 text-xs font-medium text-[var(--fishroom-reef)] dark:text-teal-300">推荐匹配 {item.matchCount}</span>}
                      </span>
                      <span className="min-w-0 break-all text-xs text-muted-foreground">{item.reference} · {applicationDate(item.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-muted-foreground">{reference ? "未找到该编号的待审核申请。" : "暂无待审核的会员申请。"}</p>)}
          </section>
        )}
      </DialogContent>
      {open && detailCustomerId && <MembershipCustomerDetailDialog
        customerId={detailCustomerId} onClose={() => setDetailCustomerId("")} />}
    </Dialog>
  );
}
