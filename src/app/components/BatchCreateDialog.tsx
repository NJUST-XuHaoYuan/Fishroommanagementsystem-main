import { useRef, useState } from "react";
import type { PurchaseBatch } from "../store";
import { uid } from "../store";
import { emptyPurchaseProcurement, purchaseBasicError } from "../utils/purchaseBatchDisplay";
import { nowDatetimeLocal } from "../utils/localDateTime";
import { BatchPublicArrivalDateField } from "./BatchPublicArrivalDateField";
import type { PurchaseBatchEditorSave } from "./PurchaseBatchEditor";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function BatchCreateDialog({ batch, onClose, onSave, isAdmin }: { isAdmin: boolean; batch: PurchaseBatch; onClose: () => void; onSave: (value: PurchaseBatchEditorSave) => Promise<void> }) {
  const [draft, setDraft] = useState(batch), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const lock = useRef(false), attempt = useRef<{ body: string; id: string }>();
  const dirty = JSON.stringify(draft) !== JSON.stringify(batch);
  const close = () => { if (!lock.current && (!dirty || window.confirm("批次尚未创建，确定放弃填写吗？"))) onClose(); };
  const save = async () => {
    if (lock.current) return;
    const problem = purchaseBasicError(draft, nowDatetimeLocal().slice(0, 10));
    if (problem) return setError(problem);
    const body = JSON.stringify(draft);
    if (attempt.current?.body !== body) attempt.current = { body, id: `batch-${uid()}-${uid()}` };
    lock.current = true; setBusy(true); setError("");
    try { await onSave({ batch: draft, procurement: emptyPurchaseProcurement(), mode: "draft", clientMutationId: attempt.current.id }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "创建失败，填写内容已保留。"); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Dialog open onOpenChange={value => !value && close()}><DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" onInteractOutside={event => event.preventDefault()}>
    <DialogHeader><DialogTitle>创建采购批次</DialogTitle><DialogDescription>{batch.batchNo} · 创建后即可入库活鱼或登记到货死亡。</DialogDescription></DialogHeader>
    <fieldset disabled={busy} className="space-y-4">
      <div className="space-y-2"><Label htmlFor="new-batch-supplier">供应商 *</Label><Input id="new-batch-supplier" autoFocus value={draft.supplier} onChange={e => setDraft({ ...draft, supplier: e.target.value })} placeholder="填写本批供应商" /></div>
      <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="new-batch-arrival">实际到货日期 *</Label><Input id="new-batch-arrival" type="date" max={nowDatetimeLocal().slice(0, 10)} value={draft.arrivalDate} onChange={e => setDraft({ ...draft, arrivalDate: e.target.value })} /></div>
        <BatchPublicArrivalDateField readOnly={!isAdmin} id="new-batch-public-arrival" arrivalDate={draft.arrivalDate} value={draft.publicArrivalDate} onChange={publicArrivalDate => setDraft({ ...draft, publicArrivalDate })} /></div>
      <div className="space-y-2"><Label htmlFor="new-batch-notes">备注（选填）</Label><Textarea id="new-batch-notes" rows={2} maxLength={6000} value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })} /></div>
    </fieldset>
    <p className="rounded-lg border bg-muted/30 p-3 text-sm leading-6">先按实际到货登记活鱼或到货死亡。入库时不用填箱号，之后在“鱼只分箱”选择具体鱼只归入哪个箱，再补齐采购价格和费用。</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button disabled={busy} onClick={save}>{busy ? "正在创建…" : "创建批次"}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
