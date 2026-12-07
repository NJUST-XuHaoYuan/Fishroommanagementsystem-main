import { useRef, useState } from "react";
import { normalizePublicArrivalDate } from "../../../server/batch-public-arrival.mjs";
import { uid, type PurchaseBatch } from "../store";
import { BatchPublicArrivalDateField } from "./BatchPublicArrivalDateField";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function BatchPublicArrivalDialog({ batch, onClose, onSave }: {
  batch: PurchaseBatch; onClose: () => void;
  onSave: (date: string, clientMutationId: string) => Promise<void>;
}) {
  const [date, setDate] = useState(batch.publicArrivalDate ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [stale, setStale] = useState(false);
  const lock = useRef(false), attempt = useRef<{ date: string; id: string } | null>(null);
  const close = () => {
    if (!lock.current && (date === (batch.publicArrivalDate ?? "") || window.confirm("展示日期尚未保存，确定关闭吗？"))) onClose();
  };
  const save = async () => {
    if (lock.current || stale) return;
    let normalized: string;
    try { normalized = normalizePublicArrivalDate(date); }
    catch { setError("请选择有效的小程序展示到货日期，或恢复实际日期。"); return; }
    if (attempt.current?.date !== normalized) attempt.current = { date: normalized, id: `batch-date-${uid()}-${uid()}` };
    lock.current = true; setBusy(true); setError("");
    try { await onSave(normalized, attempt.current.id); }
    catch (cause) {
      const failure = cause as Error & { status?: number };
      if (failure.status === 409) setStale(true);
      setError(failure.message || "保存失败，填写内容已保留。");
    } finally { lock.current = false; setBusy(false); }
  };
  return <Dialog open onOpenChange={open => !open && close()}><DialogContent className="sm:max-w-md" onInteractOutside={event => event.preventDefault()}>
    <DialogHeader><DialogTitle>设置小程序展示日期</DialogTitle><DialogDescription>{batch.batchNo} · {batch.supplier}</DialogDescription></DialogHeader>
    <p className="text-sm text-muted-foreground">实际到货日期：<span className="font-medium text-foreground">{batch.arrivalDate}</span></p>
    <fieldset disabled={busy || stale}>
      <BatchPublicArrivalDateField id="batch-public-date-only" arrivalDate={batch.arrivalDate} value={date} onChange={setDate} />
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive">{error}{stale && " 请关闭后重新打开，核对最新资料。"}</p>}
    <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button disabled={busy || stale} onClick={save}>{busy ? "保存中…" : "保存展示日期"}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
