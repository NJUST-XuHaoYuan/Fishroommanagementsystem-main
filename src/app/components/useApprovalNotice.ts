import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useStore } from "../store";
import { authJsonHeaders, getAuthSessionExpiresAt } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";

export type Notice = {
  id: string;
  type: string;
  recipientUsername: string;
  notificationRole?: string;
  status: "pending" | "completed";
  approvalRequestId?: string;
  canApprove?: boolean;
};

export type ApprovalDialogProps = {
  notice: Notice; onClose: () => void; onRefresh: () => void; onCloseAutoFocus: (event: Event) => void;
};

// Fetch fresh private details before any action and cancel on user/session changes.
export function useApprovalNotice<T extends { item: { status: string } }>(
  { notice, onClose, onRefresh }: ApprovalDialogProps,
  resolveTarget: (selected: Notice, fresh: Notice, user?: { username: string; role: string } | null) => T | null,
) {
  const { state: { user } } = useStore();
  const [session] = useState(captureNewCustomerSession);
  const [detail, setDetail] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const writer = useRef<AbortController | null>(null);
  const invalidateList = useRef(onRefresh); invalidateList.current = onRefresh;
  const current = () => isNewCustomerSessionCurrent(session, user);

  useEffect(() => {
    const controller = new AbortController();
    const checkSession = () => { if (!current()) { controller.abort(); writer.current?.abort(); onClose(); } };
    const expires = getAuthSessionExpiresAt() || Date.now();
    const timeout = window.setTimeout(checkSession, Math.max(1, expires - Date.now() + 10));
    window.addEventListener("storage", checkSession);
    window.addEventListener("focus", checkSession);
    const read = async () => {
      if (!current()) return onClose();
      setError(""); setDetail(null);
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/api/notifications/detail?id=${encodeURIComponent(notice.id)}`, {
          headers: authJsonHeaders(), cache: "no-store", signal: controller.signal,
        });
        const result = await response.json();
        if (!current() || controller.signal.aborted) return;
        if (!response.ok || !result.ok) throw new Error(result.error || "无法读取申请，请刷新后重试。");
        const target = resolveTarget(notice, result.notification, user);
        if (!target) throw new Error("审批明细与所选申请不符，请刷新后核对。");
        setDetail(target);
        if (notice.status === "pending" && target.item.status !== "pending") invalidateList.current();
      } catch (cause) {
        if (active && current()) setError(controller.signal.aborted ? "加载超时，请刷新重试。" :
          cause instanceof Error ? cause.message : "无法读取申请，请刷新后重试。");
      } finally { window.clearTimeout(timer); }
    };
    let active = true;
    void read();
    return () => {
      active = false; controller.abort(); writer.current?.abort();
      window.clearTimeout(timeout);
      window.removeEventListener("storage", checkSession);
      window.removeEventListener("focus", checkSession);
    };
  }, [refresh, notice, session]);

  async function submit(url: string, body: object, success: string, verified: (result: Record<string, unknown>) => boolean) {
    if (writer.current || !current()) return;
    const controller = new AbortController();
    writer.current = controller;
    setBusy(true); setError("");
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 15000);
    try {
      const response = await fetch(url, { method: "POST", headers: authJsonHeaders(), cache: "no-store",
        body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json().catch(() => null);
      if (!current() || controller.signal.aborted) return;
      if (!response.ok && response.status >= 400 && response.status < 500) {
        if (response.status !== 400) { setDetail(null); invalidateList.current(); }
        setError(result?.error || "审批未完成，请刷新后核对。");
        return;
      }
      if (!response.ok || !result?.ok || !verified(result)) throw new Error();
      toast.success(success);
      onClose(); invalidateList.current();
    } catch {
      if (current() && (!controller.signal.aborted || timedOut)) {
        setDetail(null); setError("未收到确切的审批结果，请刷新明细核对后再操作。");
        invalidateList.current();
      }
    } finally {
      window.clearTimeout(timer); writer.current = null;
      if (current() && (!controller.signal.aborted || timedOut)) setBusy(false);
    }
  }

  return { detail, error, busy, submit, refresh: () => setRefresh(v => v + 1),
    close: (open: boolean) => { if (!open && !writer.current) onClose(); } };
}
