import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle, LockKeyhole } from "lucide-react";
import type { CustomerType } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { Button } from "./ui/button";
import { isMemberNumber } from "./MemberNumber";

type ServiceOwner = { ownerId: string; ownerName: string; isMine: boolean };
export type OrderVoucher = { id: string; amount: number; issuedAt: string };
type AccountSummary = {
  customerId: string;
  memberNo?: string | null;
  points?: number | null;
  vouchers?: { count: number; total: number };
  storedValue?: { enabled: boolean; balanceFen: number | null };
};
type CustomerService = { vouchers?: OrderVoucher[]; accountSummary?: AccountSummary; owner: ServiceOwner | null; miniProgramBound?: boolean; isWholesaleCustomer?: boolean };
type Snapshot = CustomerService & { key: string; error: string };
type Lookup = CustomerService & { loading: boolean; error: string; retry: () => void };
type LookupOptions = {
  include?: "account" | "vouchers";
  orderSource?: string;
  customerType?: CustomerType;
};

export function readCustomerService(result: unknown, customerId: string): ServiceOwner | null {
  const data = result as { ok?: boolean; bindings?: (ServiceOwner & { customerId: string })[] } | null;
  const invalid = "客户的客服信息不完整，请重试。";
  if (data?.ok !== true || !Array.isArray(data.bindings)) throw new Error(invalid);
  if (!data.bindings.length) return null;
  const row = data.bindings[0];
  if (data.bindings.length !== 1 || row?.customerId !== customerId
    || typeof row.ownerId !== "string" || !row.ownerId.trim()
    || typeof row.ownerName !== "string" || !row.ownerName.trim() || typeof row.isMine !== "boolean") throw new Error(invalid);
  return { ownerId: row.ownerId, ownerName: row.ownerName, isMine: row.isMine };
}

function isNonnegativeInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// The membership belongs to the customer, including legacy customers without an owner.
export function readOrderCustomerLookup(result: unknown, customerId: string, includeAccount = false, wholesaleOrder = false): CustomerService {
  const owner = readCustomerService(result, customerId);
  const { miniProgramBound, isWholesaleCustomer, orderCustomerId } = result as {
    miniProgramBound?: unknown; isWholesaleCustomer?: unknown; orderCustomerId?: unknown;
  };
  // A stale generic response must not be interpreted as a retail profile.
  if (wholesaleOrder && (orderCustomerId !== customerId || typeof isWholesaleCustomer !== "boolean")) {
    throw new Error("未能确认当前客户的批发资格，请重新核对。");
  }
  const service: CustomerService = { owner, miniProgramBound: typeof miniProgramBound === "boolean" ? miniProgramBound : undefined,
    isWholesaleCustomer: isWholesaleCustomer === true };
  const { vouchers } = result as { vouchers?: OrderVoucher[] };
  if (vouchers !== undefined) {
    if (!Array.isArray(vouchers) || vouchers.some(r => !r || typeof r.id !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.id) || ![10, 50, 88, 100, 200, 500, 1000].includes(r.amount) ||
      !Number.isFinite(Date.parse(r.issuedAt))) || new Set(vouchers.map(r => r.id)).size !== vouchers.length) {
      throw new Error("抵扣券信息不完整，请刷新重试。");
    }
    service.vouchers = vouchers;
  }
  if (!includeAccount) return service;

  // A missing key is permission-restricted. A null value means a confirmed absence.
  const { accountSummary } = result as { accountSummary?: AccountSummary };
  const invalid = "客户会员信息不完整，请重试。";
  if (typeof miniProgramBound !== "boolean" || !accountSummary || accountSummary.customerId !== customerId) throw new Error(invalid);
  const { memberNo, points, storedValue } = accountSummary;
  if (accountSummary.vouchers !== undefined && (!isNonnegativeInteger(accountSummary.vouchers?.count)
    || !isNonnegativeInteger(accountSummary.vouchers?.total))) throw new Error(invalid);
  if (memberNo !== undefined && (miniProgramBound ? !isMemberNumber(memberNo) : memberNo !== null)) throw new Error(invalid);
  if (points !== undefined && (miniProgramBound ? !isNonnegativeInteger(points) : points !== null)) throw new Error(invalid);
  if (storedValue !== undefined && (typeof storedValue?.enabled !== "boolean" ||
    (storedValue.enabled ? !isNonnegativeInteger(storedValue.balanceFen) : storedValue.balanceFen !== null))) throw new Error(invalid);
  return { ...service, accountSummary };
}

// Tab switches and back/forward cache restores can emit both events for one return.
export function observeOrderResume(onResume: () => void, doc = document, win = window) {
  let backgrounded = doc.hidden;
  const suspend = () => { backgrounded = true; };
  const resume = () => {
    if (doc.hidden) return suspend();
    if (!backgrounded) return;
    backgrounded = false;
    onResume();
  };
  doc.addEventListener("visibilitychange", resume);
  win.addEventListener("pagehide", suspend);
  win.addEventListener("pageshow", resume);
  return () => {
    doc.removeEventListener("visibilitychange", resume);
    win.removeEventListener("pagehide", suspend);
    win.removeEventListener("pageshow", resume);
  };
}

export function useOrderCustomerService(customerId: string, scope: string, { include, orderSource, customerType }: LookupOptions = {}): Lookup {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  const sessionKey = captureNewCustomerSession()?.key;
  const wholesaleOrder = orderSource === "批发";
  // A local profile change only invalidates the lookup. Eligibility is always
  // established by the server, including when the picker still has old data.
  const key = JSON.stringify([customerId, scope, sessionKey, revision, include, orderSource, customerType]);
  useEffect(() => {
    if (!customerId || !orderSource || !sessionKey) return;
    // Mobile browsers may freeze a draft while the customer is edited elsewhere.
    return observeOrderResume(() => setRevision(value => value + 1));
  }, [customerId, orderSource, sessionKey]);
  useEffect(() => {
    setSnapshot(null);
    if (!customerId || !sessionKey) return;
    const session = captureNewCustomerSession();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && session?.key === sessionKey && isNewCustomerSessionCurrent(session);
    const timeout = window.setTimeout(() => {
      if (!current()) return;
      controller.abort();
      setSnapshot({ key, owner: null, error: "查询客户的客服超时，请重试。" });
    }, 15000);
    void (async () => {
      try {
        const params = new URLSearchParams({ customerId });
        if (include) params.set("include", include);
        if (wholesaleOrder) params.set("orderSource", "批发");
        const response = await fetch(`/api/customers/service-owners?${params}`, {
          headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!current()) return;
        if (!response.ok) throw new Error(result?.error || "无法核对客服，请重试。");
        setSnapshot({ key, ...readOrderCustomerLookup(result, customerId, include === "account", wholesaleOrder), error: "" });
      } catch (error) {
        if (current()) setSnapshot({ key, owner: null, error: error instanceof Error && !(error instanceof TypeError)
          ? error.message : "无法核对客服，请检查网络后重试。" });
      } finally { window.clearTimeout(timeout); }
    })();
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [key, customerId, sessionKey, include, wholesaleOrder]);
  const matching = snapshot?.key === key ? snapshot : null;
  return {
    loading: Boolean(customerId && sessionKey && !matching),
    error: customerId && !sessionKey ? "登录已过期，请重新登录。" : matching?.error || "",
    owner: matching?.owner ?? null,
    accountSummary: matching?.accountSummary,
    vouchers: matching?.vouchers,
    miniProgramBound: matching?.miniProgramBound,
    isWholesaleCustomer: matching?.isWholesaleCustomer,
    retry: () => setRevision(value => value + 1),
  };
}

/** Check creation and changes to the wholesale exemption without blocking unrelated edits. */
export function orderMembershipBlock(service: Lookup, wholesaleSource = false) {
  if (service.loading) return wholesaleSource ? "正在核对客户档案…" : "正在核对小程序绑定…";
  if (!service.error && wholesaleSource && service.isWholesaleCustomer === true) return "";
  if (service.error || typeof service.miniProgramBound !== "boolean") {
    return wholesaleSource ? "未能核实客户档案，请重新核对。" : "未能核实小程序绑定，暂不能建单。";
  }
  if (service.miniProgramBound) return "";
  return wholesaleSource
    ? "该档案未标为 B 端，且尚未绑定小程序。仅 B 端客户下批发单可免绑。"
    : "该客户尚未绑定小程序，暂不能建单。";
}

export function OrderCustomerMembership({ service, wholesaleSource = false, review }: { service: Lookup; wholesaleSource?: boolean; review?: ReactNode }) {
  const block = orderMembershipBlock(service, wholesaleSource);
  if (!block && service.isWholesaleCustomer && !service.miniProgramBound) {
    return <p role="status" className="text-xs leading-5 text-muted-foreground">B 端客户下批发单无需绑定小程序。</p>;
  }
  if (!block) return <p role="status" className="flex items-center gap-1.5 text-xs text-emerald-700">
    <CheckCircle aria-hidden="true" className="size-3.5" />已绑定小程序
  </p>;
  // A failed shared lookup already offers a retry next to the owner error.
  if (service.loading || service.error) return <p role="status" className="text-xs leading-5 text-muted-foreground">{block}</p>;
  return <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
    <p role="alert" className="font-medium">{block}</p>
    {service.miniProgramBound === false && <p>{review
      ? "请核实客户的会员申请编号，在下方或「客户管理 → 小程序会员关联」关联当前档案，再重新核对。"
      : "请联系该客户的客服或管理员，在「客户管理 → 小程序会员关联」核实申请并关联当前档案。"}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {service.miniProgramBound === false && review}
      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={service.retry}>重新核对</Button>
    </div>
  </div>;
}

export function customerServiceBlock(service: Lookup, mode: "create" | "link", personnelId?: string) {
  if (service.loading) return "正在核对客户的客服…";
  if (service.error) return service.error;
  const owner = service.owner;
  if (!owner) return "";
  if (mode === "create" && (!owner.isMine || (personnelId && owner.ownerId !== personnelId))) {
    return `只能由该客户的客服「${owner.ownerName}」本人建单，请联系对方处理。`;
  }
  if (mode === "link" && personnelId && owner.ownerId !== personnelId) {
    return `该客户的客服是「${owner.ownerName}」，与原订单负责人不一致，不能关联。`;
  }
  return "";
}

export function FixedOrderOwner({ service, block, name, hint }: {
  service: Lookup; block: string; name?: string; hint: string;
}) {
  return <>
    {name && <div aria-label="订单负责人" className="flex min-h-10 min-w-0 items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
      <LockKeyhole aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="font-medium [overflow-wrap:anywhere]">{name}</span>
    </div>}
    <div role={block && !service.loading ? "alert" : "status"}
      className={`text-xs leading-5 [overflow-wrap:anywhere] ${block && !service.loading ? "text-destructive" : "text-muted-foreground"}`}>
      {block || hint}
      {service.error && <Button type="button" variant="ghost" className="min-h-11" onClick={service.retry}>重新核对</Button>}
    </div>
  </>;
}
