import { useEffect, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { Button } from "./ui/button";

type ServiceOwner = { ownerId: string; ownerName: string; isMine: boolean };
type Snapshot = { key: string; owner: ServiceOwner | null; error: string };
type Lookup = { loading: boolean; owner: ServiceOwner | null; error: string; retry: () => void };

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

/** Only fetch when selecting a customer. Unchanged historical links keep the order's original owner. */
export function useOrderCustomerService(customerId: string, scope: string): Lookup {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  const sessionKey = captureNewCustomerSession()?.key;
  const key = JSON.stringify([customerId, scope, sessionKey, revision]);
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
        const response = await fetch(`/api/customers/service-owners?customerId=${encodeURIComponent(customerId)}`, {
          headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!current()) return;
        if (!response.ok) throw new Error(result?.error || "无法核对客服，请重试。");
        setSnapshot({ key, owner: readCustomerService(result, customerId), error: "" });
      } catch (error) {
        if (current()) setSnapshot({ key, owner: null, error: error instanceof Error && !(error instanceof TypeError)
          ? error.message : "无法核对客服，请检查网络后重试。" });
      } finally { window.clearTimeout(timeout); }
    })();
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [key, customerId, sessionKey]);
  const matching = snapshot?.key === key ? snapshot : null;
  return {
    loading: Boolean(customerId && sessionKey && !matching),
    error: customerId && !sessionKey ? "登录已过期，请重新登录。" : matching?.error || "",
    owner: matching?.owner ?? null,
    retry: () => setRevision(value => value + 1),
  };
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
