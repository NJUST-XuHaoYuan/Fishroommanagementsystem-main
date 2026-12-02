import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ImagePlus, Plus, Trash2 } from "lucide-react";
import { useStore, uid } from "../store";
import { authJsonHeaders } from "../utils/authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "../utils/newCustomerEvidence";
import { createMaintenanceClientMutationId } from "../utils/maintenanceMutation";
import { nowDatetimeLocal } from "../utils/localDateTime";
import { matchesSite } from "../utils/sites";
import { useRecordMediaUpload } from "../utils/useRecordMediaUpload";
import { directIntakeEntries, validateDirectIntake, type DirectIntakeDisposition, type DirectIntakeDraft } from "../utils/directBatchIntake";
import type { BatchReceivingResult, BatchReceivingSnapshot } from "../utils/batchReceiving";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";

export function DirectBatchIntakeDialog({ snapshot, disposition, initialSubTankId = "", onClose, onHistory, onSaved, refresh }: {
  snapshot: BatchReceivingSnapshot; disposition: DirectIntakeDisposition; initialSubTankId?: string; onClose: () => void; onHistory: () => void;
  onSaved: (result: BatchReceivingResult, session: NonNullable<ReturnType<typeof captureNewCustomerSession>>) => void; refresh: () => Promise<unknown>;
}) {
  const { state, activeSiteId } = useStore();
  const groups = state.tankGroups.filter(group => matchesSite(group, activeSiteId));
  const newRow = (): DirectIntakeDraft => ({ key: uid(), productId: "", quantity: "", boxNo: "", groupId: groups.find(group => group.subTanks.some(t => t.id === initialSubTankId))?.id || "", subTankId: initialSubTankId });
  const [rows, setRows] = useState<DirectIntakeDraft[]>(() => [newRow()]);
  const [date, setDate] = useState(nowDatetimeLocal().slice(0, 10)), [notes, setNotes] = useState(""), [reason, setReason] = useState("");
  const [media, setMedia] = useState({ photos: [] as string[], videos: [] as string[] });
  const [search, setSearch] = useState(""), [error, setError] = useState(""), [saving, setSaving] = useState(false), [stage, setStage] = useState<"edit" | "confirm" | "saved">("edit");
  const lock = useRef(false), alive = useRef(true), ticket = useRef<{ fingerprint: string; body: object } | null>(null);
  const context = `${activeSiteId}:${state.user?.username}:${captureNewCustomerSession()?.key}`, currentContext = useRef(context); currentContext.current = context;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const upload = useRecordMediaUpload(setMedia, snapshot.permissions.canLoss && disposition === "arrival_dead");
  const busy = saving || upload.isUploading, dead = disposition === "arrival_dead", title = dead ? "登记到货死亡" : "活鱼入库";
  const entries = directIntakeEntries(rows, disposition), total = entries.reduce((n, row) => n + (Number.isFinite(row.quantity) ? row.quantity : 0), 0);
  const dirty = rows.some(row => row.productId || row.quantity || row.boxNo) || notes || reason || media.photos.length;
  const close = () => { if (!busy && (stage === "saved" || !dirty || window.confirm("本次尚未提交，确定放弃填写吗？"))) onClose(); };
  const update = (key: string, patch: Partial<DirectIntakeDraft>) => { setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row)); setError(""); };
  const productLabel = (id: string) => { const product = state.products.find(p => p.id === id); return product ? [product.name, product.size, product.origin].filter(Boolean).join(" · ") : "请选择商品"; };
  const location = (id: string) => { const group = groups.find(g => g.subTanks.some(t => t.id === id)); return group ? `${group.name} / ${group.subTanks.find(t => t.id === id)?.name}` : "未选缸位"; };
  const validate = () => !date || date < snapshot.batch.arrivalDate || date > nowDatetimeLocal().slice(0, 10) ? "登记日期须在到货日期至今天之间。" : validateDirectIntake(rows, disposition, media.photos, snapshot.permissions);
  const save = async () => {
    if (lock.current || busy) return;
    const problem = validate(); if (problem) { setError(problem); setStage("edit"); return; }
    const session = captureNewCustomerSession(), captured = context;
    if (!session || !isNewCustomerSessionCurrent(session, state.user)) return setError("登录状态已变化，请重新登录。");
    const fields = { mode: "direct", disposition, siteId: activeSiteId, batchId: snapshot.batch.id, date, entries, proofPhotos: media.photos, reason: reason.trim(), notes: notes.trim() };
    const fingerprint = JSON.stringify(fields);
    if (ticket.current?.fingerprint !== fingerprint) ticket.current = { fingerprint, body: { ...fields, expectedRevision: snapshot.revision, expectedCostingRevision: snapshot.costingRevision, clientMutationId: createMaintenanceClientMutationId() } };
    lock.current = true; setSaving(true); setError("");
    try {
      const response = await fetch("/api/batches/receive", { method: "POST", headers: authJsonHeaders(), body: JSON.stringify(ticket.current.body) });
      const result: BatchReceivingResult = await response.json();
      if (!alive.current || currentContext.current !== captured || !isNewCustomerSessionCurrent(session)) return;
      if (!response.ok || !result.ok) { if (response.status === 409) { ticket.current = null; await refresh(); setStage("edit"); } throw new Error(result.error || "保存失败，填写内容已保留。"); }
      onSaved(result, session); ticket.current = null; setStage("saved");
    } catch (cause) { if (alive.current && currentContext.current === captured) setError(cause instanceof Error ? cause.message : "网络中断，请重试核对。重试不会重复登记。"); }
    finally { if (alive.current) { lock.current = false; setSaving(false); } }
  };
  return <Dialog open onOpenChange={value => !value && close()}><DialogContent className="batch-receiving-dialog" onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={event => busy && event.preventDefault()}>
    <DialogHeader><DialogTitle>{title} · {snapshot.batch.batchNo}</DialogTitle><DialogDescription>{stage === "edit" ? dead ? "到货时已死亡的鱼在这里登记，不进入活鱼库存。" : "只登记实际入缸的活鱼。采购单价、箱重和费用随后核算。" : stage === "confirm" ? "核对本次鱼只、数量和来源箱号。" : "登记完成，采购与装箱数量已同步。"}</DialogDescription></DialogHeader>
    <div className="br-body">
      {error && <p role="alert" className="br-error">{error}</p>}{!snapshot.directIntakeAllowed && <div className="br-warning"><p>{snapshot.directIntakeBlockedReason || "成本已确认，后续新增鱼只需由管理员先补齐采购与装箱资料。"}</p><Button variant="outline" onClick={onHistory}>查看采购清单</Button></div>}
      {stage === "saved" ? <div className="br-success"><Check /><h3>{dead ? `已登记到货死亡 ${total} 条` : `已入库活鱼 ${total} 条`}</h3><p>{dead ? "死亡照片和记录已保存，未计入活鱼库存。" : "可以在库存明细和日常管理中查看这些鱼。"}</p><p>成本待核算。由管理员补齐采购单价、各箱重量、箱内占比和费用后确认分摊。</p></div> : stage === "confirm" ? <><h3 className="font-semibold">本次{dead ? "到货死亡" : "入库"} {total} 条</h3><p className="br-help">登记日期：{date}</p><div className="br-confirm-list">{rows.map(row => <div key={row.key}><strong>{productLabel(row.productId)}</strong><p>箱 {row.boxNo} · {row.quantity} 条{!dead && ` → ${location(row.subTankId)}`}</p></div>)}</div>{dead && <p className="br-help">凭证 {media.photos.length} 张 · {reason || "原因待补充"}</p>}<p className="br-help">保存后留下采购来源与操作记录，成本尚未确认。</p></> : <>
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="br-help">{dead ? "同一商品来自不同箱子，请分行登记。" : "同一商品来自不同箱子或放入不同缸位，请分行登记。"}</p><Button variant="ghost" size="sm" disabled={busy || !!dirty} onClick={onHistory}>查看登记记录</Button></div>
        <fieldset disabled={busy || !snapshot.directIntakeAllowed} className="min-w-0 space-y-4">
          <label className="br-field"><span>登记日期</span><Input type="date" min={snapshot.batch.arrivalDate} max={nowDatetimeLocal().slice(0, 10)} value={date} onChange={e => setDate(e.target.value)} /></label>
          <Input aria-label="筛选商品" placeholder="按商品名、规格或产地筛选" value={search} onChange={e => setSearch(e.target.value)} />
          <datalist id="intake-box-numbers">{snapshot.batch.procurement?.boxes.map(box => <option key={box.id} value={box.boxNo} />)}</datalist>
          <div className="br-entry-list">{rows.map((row, index) => <section key={row.key}><header><strong>鱼只 {index + 1}</strong>{rows.length > 1 && <Button size="icon" variant="ghost" aria-label={`移除第 ${index + 1} 行`} onClick={() => setRows(current => current.filter(item => item.key !== row.key))}><Trash2 /></Button>}</header>
            <label className="br-field"><span>商品 *</span><select aria-label={`第 ${index + 1} 行商品`} value={row.productId} onChange={e => update(row.key, { productId: e.target.value })}><option value="">请选择商品</option>{state.products.filter(p => !p.archivedAt && (p.id === row.productId || `${p.name} ${p.size} ${p.origin}`.toLowerCase().includes(search.toLowerCase()))).map(p => <option key={p.id} value={p.id}>{productLabel(p.id)}</option>)}</select></label>
            <div className="br-two"><label className="br-field"><span>{dead ? "死亡数量" : "活鱼数量"} *</span><Input aria-label={`第 ${index + 1} 行数量`} type="number" min={1} max={500} step={1} inputMode="numeric" value={row.quantity} onChange={e => update(row.key, { quantity: e.target.value })} /></label><label className="br-field"><span>来源箱号 *</span><Input aria-label={`第 ${index + 1} 行箱号`} list="intake-box-numbers" value={row.boxNo} maxLength={120} placeholder="如 1 或 A01" onChange={e => update(row.key, { boxNo: e.target.value })} /></label></div>
            {!dead && <div className="br-two"><label className="br-field"><span>入库缸组 *</span><select aria-label={`第 ${index + 1} 行缸组`} value={row.groupId} onChange={e => { const group = groups.find(g => g.id === e.target.value); update(row.key, { groupId: e.target.value, subTankId: group?.subTanks.length === 1 ? group.subTanks[0].id : "" }); }}><option value="">选择缸组</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label><label className="br-field"><span>入库子缸 *</span><select aria-label={`第 ${index + 1} 行子缸`} value={row.subTankId} disabled={!row.groupId} onChange={e => update(row.key, { subTankId: e.target.value })}><option value="">选择子缸</option>{groups.find(g => g.id === row.groupId)?.subTanks.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div>}
          </section>)}</div>
          <Button type="button" variant="outline" disabled={rows.length >= 100} onClick={() => setRows(current => [...current, newRow()])}><Plus />添加一行鱼只</Button>
          {dead && <section className="br-loss-proof"><h3>到货死亡照片 <span>必填</span></h3><div className="br-photos">{media.photos.map((url, i) => <div key={`${url}-${i}`}><MediaPreviewTrigger src={url} mediaType="image" title="到货死亡凭证"><img src={url} alt={`到货死亡凭证 ${i + 1}`} /></MediaPreviewTrigger><Button variant="ghost" size="icon" aria-label={`删除照片 ${i + 1}`} onClick={() => setMedia(current => ({ ...current, photos: current.photos.filter((_, j) => j !== i) }))}><Trash2 /></Button></div>)}</div><label className="br-upload"><ImagePlus />{upload.isUploading ? "正在上传…" : "上传死亡照片"}<input type="file" accept="image/*" multiple onChange={e => { void upload.uploadImages(e.target.files); e.target.value = ""; }} /></label><label className="br-field"><span>死亡原因 <small>可事后补充</small></span><Textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} /></label></section>}
          <label className="br-field"><span>备注 <small>选填</small></span><Textarea rows={2} maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
        </fieldset>
      </>}
    </div>
    <DialogFooter className="br-footer">{stage === "saved" ? <><Button variant="outline" onClick={onClose}>完成</Button><Button onClick={() => { setRows([newRow()]); setMedia({ photos: [], videos: [] }); setReason(""); setNotes(""); setStage("edit"); }}>继续{dead ? "登记到损" : "入库活鱼"}</Button></> : <><Button variant="outline" disabled={busy} onClick={() => stage === "confirm" ? setStage("edit") : close()}>{stage === "confirm" ? <><ArrowLeft />返回修改</> : "取消"}</Button><Button disabled={busy || !snapshot.directIntakeAllowed} onClick={() => { if (stage === "confirm") void save(); else { const problem = validate(); if (problem) setError(problem); else { setError(""); setStage("confirm"); } } }}>{saving ? "正在保存…" : stage === "confirm" ? dead ? "确认到货报损" : "确认活鱼入库" : "下一步：核对数量"}</Button></>}</DialogFooter>
  </DialogContent></Dialog>;
}
