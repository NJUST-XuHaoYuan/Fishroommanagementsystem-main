import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "../store";
import { usePermission } from "../utils/permissions";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { Button } from "./ui/button";

export function MaintenancePublicVisibilityControl({ kind, recordId, hidden = false, disabled = false, groupRecord = false }: {
  kind: "bio" | "daily"; recordId: string; hidden?: boolean; disabled?: boolean; groupRecord?: boolean;
}) {
  const { state, activeSiteId, saveMaintenancePublicVisibility } = useStore();
  const permission = usePermission("daily");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false), mounted = useRef(true);
  const context = `${activeSiteId}:${state.user?.username || ""}:${kind}:${recordId}`;
  const currentContext = useRef(context); currentContext.current = context;
  const viewer = useRef(state.user); viewer.current = state.user;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const change = async () => {
    if (lock.current || !permission.requirePermission("update")) return;
    const session = captureNewCustomerSession();
    const current = () => mounted.current && currentContext.current === context && isNewCustomerSessionCurrent(session, viewer.current);
    if (!current()) return;
    lock.current = true; setBusy(true);
    try {
      const result = await saveMaintenancePublicVisibility({ kind, recordId, hidden: !hidden, expectedHidden: hidden });
      if (!current()) return;
      if (!result.ok) return toast.error(result.error || "展示设置保存失败，请重试");
      toast.success(hidden ? "已恢复小程序展示" : "已从小程序隐藏，内部记录仍保留");
    } finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    {hidden && <span className="inline-flex items-center gap-1 text-muted-foreground"><EyeOff className="size-3.5" />小程序已隐藏</span>}
    {permission.canUpdate && <Button type="button" size="sm" variant="outline" className="min-h-9 text-xs" disabled={disabled || busy} onClick={() => void change()}
      title={groupRecord || kind === "daily" ? "设置该养护日志及其同步到所有鱼只的记录；内部历史和附件保留" : "仅设置这条记录在小程序中的展示，内部历史和附件保留"}>
      {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}{busy ? "保存中…" : hidden ? "恢复展示" : "小程序隐藏"}
    </Button>}
  </div>;
}
