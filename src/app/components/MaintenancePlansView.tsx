import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Plus, RefreshCw, Search } from "lucide-react";
import { useStore } from "../store";
import { usePermission } from "../utils/permissions";
import { matchesSite, siteName } from "../utils/sites";
import { useMaintenancePlans } from "../utils/useMaintenancePlans";
import { duplicateMaintenancePlans } from "../../../server/maintenance-plan-duplicates.mjs";
import { FISH_PLAN_TYPES, GROUP_PLAN_TYPES, maintenanceOperationLabel, maintenanceTargetOptions, maintenanceTargetKey, maintenanceTypeAllowed, type PlanTarget } from "../utils/maintenancePlanTargets";
import { MAINTENANCE_STATUS, isActiveMaintenanceTask, maintenanceDateTime, maintenancePlanSchedule, maintenanceToday, type MaintenancePlan, type MaintenanceTask, type MaintenanceType } from "../utils/maintenanceWorkbench";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SearchableSelect } from "./SearchableSelect";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { MediaPreviewTrigger } from "./MediaPreviewDialog";
import { ImageWithFallback } from "./figma/ImageWithFallback";
import "./maintenance-plans.css";

type PlanDraft = { title: string; type: MaintenanceType; targetType: "group" | "fish"; targets: PlanTarget[]; frequency: "once" | "daily" | "weekly"; date: string; time: string; weekdays: number[]; assignedTo: string; notes: string };
const fresh = (): PlanDraft => ({ title: "", type: "inspection", targetType: "group", targets: [], frequency: "once", date: maintenanceToday(), time: "", weekdays: [1], assignedTo: "", notes: "" });
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
export function MaintenancePlansView() {
  const { state, activeSiteId } = useStore();
  const permission = usePermission("daily");
  const api = useMaintenancePlans(permission.canCreate || permission.canUpdate || permission.canDelete);
  const { snapshot: data } = api;
  const [tab, setTab] = useState("plans"), [search, setSearch] = useState("");
  const [editor, setEditor] = useState<null | { kind: "new" | "task" | "plan"; id?: string }>(null);
  const [stage, setStage] = useState(1), [draft, setDraft] = useState<PlanDraft>(fresh);
  const [batch, setBatch] = useState(""), [targetSearch, setTargetSearch] = useState(""), [formError, setFormError] = useState("");
  const [cancelTarget, setCancelTarget] = useState<MaintenanceTask | null>(null), [reason, setReason] = useState("");
  const [discard, setDiscard] = useState(false), [detail, setDetail] = useState<MaintenanceTask | null>(null);
  const [duplicate, setDuplicate] = useState<null | {
    draft: PlanDraft; revision: number; matches: { plan: MaintenancePlan; count: number }[];
  }>(null);
  const baseline = useRef("");
  useEffect(() => { setEditor(null); setCancelTarget(null); setDetail(null); setDiscard(false); setDuplicate(null); setDraft(fresh()); }, [api.context]);
  const titleEdited = useRef(false);
  const [shown, setShown] = useState(100);
  const available = useMemo(() => editor
    ? maintenanceTargetOptions(state, activeSiteId, batch, draft.targetType) : [],
    [editor, state.stock, state.tankGroups, state.orders, state.shipments, state.inventoryProjection,
      state.products, activeSiteId, batch, draft.targetType]);
  const choices = useMemo(() => {
    const query = targetSearch.trim().toLowerCase();
    return query ? available.filter(item => item.search.includes(query)) : available;
  }, [available, targetSearch]);
  const selectedKeys = new Set(draft.targets.map(maintenanceTargetKey));
  const toggleTarget = (target: PlanTarget, selected: boolean) => {
    if (!selected && draft.targets.length >= 100) { setFormError("每次最多选择 100 个对象。"); return; }
    setFormError("");
    setDraft(current => ({ ...current, targets: selected
      ? current.targets.filter(item => maintenanceTargetKey(item) !== maintenanceTargetKey(target))
      : editor?.kind === "new" ? [...current.targets, target] : [target] }));
  };
  const person = (name?: string) => data?.assignees?.find(item => item.username === name)?.name || name || "待指派";
  const targetText = (item: MaintenanceTask | MaintenancePlan) => {
    if (item.targetType !== "fish") return `${item.tankName || state.tankGroups.find(group => group.id === item.tankId)?.name || "原缸组"} · 整个缸组`;
    const bucketNo = "status" in item && (item.status === "completed" || item.status === "cancelled")
      ? item.completion?.record?.bucketNo : item.currentBucketNo;
    return `${item.productName || "鱼只"} · ${item.fishCode || item.stockItemId}${typeof bucketNo === "string" && bucketNo ? ` · 治疗桶 ${bucketNo}` : ""}`;
  };
  const match = (item: MaintenanceTask | MaintenancePlan) => `${item.title} ${targetText(item)} ${person(item.assignedTo)}`.toLowerCase().includes(search.trim().toLowerCase());
  const tasks = (data?.tasks || []).filter(match);
  const plans = (data?.plans || []).filter(match);
  const dirty = editor && JSON.stringify(draft) !== baseline.current;
  useEffect(() => { if (!dirty) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [dirty]);
  const begin = (item?: MaintenanceTask | MaintenancePlan, kind: "new" | "task" | "plan" = "new") => {
    const next = item ? { title: item.title, type: item.type, targetType: item.targetType || "group", targets: [{ targetType: item.targetType || "group", tankId: item.currentTankId || item.tankId || "", ...(item.stockItemId ? { stockItemId: item.stockItemId } : {}) }], frequency: kind === "plan" ? (item as MaintenancePlan).frequency : "once", date: kind === "plan" ? (item as MaintenancePlan).startDate : (item as MaintenanceTask).dueDate, time: item.dueTime, weekdays: kind === "plan" ? (item as MaintenancePlan).weekdays : [1], assignedTo: item.assignedTo || "", notes: item.notes || "" } as PlanDraft : fresh();
    titleEdited.current = Boolean(item); setShown(100);
    setDraft(next); baseline.current = JSON.stringify(next); setBatch(""); setTargetSearch(""); setFormError(""); api.setError(""); setStage(1); setEditor({ kind, id: item?.id });
  };
  const requestClose = () => { if (api.saving) return; if (dirty) setDiscard(true); else setEditor(null); };
  const validateStage = () => {
    if (stage === 1 && (!draft.targets.length || draft.targets.length > 100)) return "请选择 1 至 100 个对象。";
    if (stage === 1 && draft.targets.some(target => !available.some(value => value.key === maintenanceTargetKey(target)))) return "部分对象已移缸或不在当前筛选中，请重新核对选项。";
    if (stage === 2 && !maintenanceTypeAllowed(draft.targetType, draft.type)) return "请选择与维护对象对应的操作。";
    return "";
  };
  const save = async (confirmed = false) => {
    setDuplicate(null);
    setFormError("");
    if (!draft.title.trim()) { setFormError("请填写计划名称。"); return; }
    if (!draft.date || !draft.time) { setFormError("请选择开始日期和执行时间。"); return; }
    if (draft.frequency === "weekly" && !draft.weekdays.length) { setFormError("请选择每周执行日。"); return; }
    const common = { title: draft.title.trim(), type: draft.type, assignedTo: draft.assignedTo, dueTime: draft.time, notes: draft.notes.trim() };
    const repeating = draft.frequency !== "once";
    const body = repeating ? { ...common, frequency: draft.frequency, weekdays: draft.frequency === "weekly" ? draft.weekdays : [], startDate: draft.date } : { ...common, dueDate: draft.date };
    const edit = editor?.kind !== "new";
    const action = edit ? editor?.kind === "plan" ? "update_plan" : "update_task" : repeating ? "create_plan" : "create_task";
    const field = repeating ? "plan" : "task";
    const confirmDuplicate = confirmed && action === "create_plan" && duplicate?.draft === draft && duplicate.revision === data?.revision;
    if (action === "create_plan" && data && !confirmDuplicate) {
      const matches = duplicateMaintenancePlans(data.plans, draft.targets.map(target => ({ ...body, ...target, siteId: activeSiteId })));
      if (matches.length) {
        setDuplicate({ draft, revision: data.revision, matches });
        return;
      }
    }
    const result = await api.mutate(action, edit
      ? { [editor!.kind === "plan" ? "planId" : "taskId"]: editor!.id, [field]: { ...body, ...draft.targets[0] } }
      : { [field]: body, targets: draft.targets, ...(confirmDuplicate ? { confirmDuplicate: true } : {}) });
    if (result) { setEditor(null); setTab(repeating ? "plans" : "pending"); }
  };
  const taskRow = (task: MaintenanceTask) => <article className="mp-row" key={task.id}><div className="mp-row-main"><strong>{task.title}</strong><p>{targetText(task)} · {maintenanceOperationLabel(task.type, task.targetType || "group")}</p><small>{task.dueDate} {task.dueTime} · {person(task.assignedTo)} · {MAINTENANCE_STATUS[task.status]}</small>{task.targetUnavailable && isActiveMaintenanceTask(task) && <p className="mp-warning">{task.targetUnavailableReason}</p>}{(task.result || task.reason) && <p className="mp-result">{task.result || task.reason}</p>}</div><div className="mp-row-actions">{isActiveMaintenanceTask(task) ? <>{data?.permissions.canUpdate && <Button variant="outline" size="sm" onClick={() => begin(task, "task")}>调整本次</Button>}{data?.permissions.canDelete && <Button variant="ghost" size="sm" onClick={() => { setCancelTarget(task); setReason(""); api.setError(""); }}>取消任务</Button>}</> : <Button variant="outline" size="sm" onClick={() => setDetail(task)}>查看记录</Button>}</div></article>;
  if (activeSiteId === "all") return <p className="p-6 text-muted-foreground">请先选择场地，再查看维护计划。</p>;
  return <section className="maintenance-plans"><header className="mp-header"><div><h2 className="fishroom-page-title">维护计划</h2><p>{siteName(state, activeSiteId)} · 在这里安排维护，在手机工作台记录执行情况。</p></div><div className="flex gap-2"><Button variant="outline" aria-label="刷新维护计划" disabled={api.loading || api.saving} onClick={() => void api.refresh()}><RefreshCw className={api.loading ? "animate-spin" : ""} />刷新</Button>{data?.permissions.canCreate && <Button onClick={() => begin()}><Plus />新建计划</Button>}</div></header>
    {api.error && !editor && !cancelTarget && <p className="mp-error" role="alert">{api.error}</p>}
    <div className="mp-toolbar"><div className="mp-tabs" role="tablist" aria-label="维护计划分类">{[["plans", "计划"], ["pending", "待执行"], ["history", "执行记录"]].map(([value, label]) => <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>{label}</button>)}</div><label className="mp-search"><Search /><Input aria-label="搜索维护计划" placeholder="搜索计划、缸号、鱼只或执行人" value={search} onChange={event => setSearch(event.target.value)} /></label></div>
    {api.loading && !data ? <p className="mp-empty">正在加载维护计划…</p> : !data ? <p className="mp-empty">暂未读取到计划。请点击刷新重试。</p> : <div className="mp-list">{tab === "plans" ? <>{plans.map(plan => <article className="mp-row" key={plan.id}><div className="mp-row-main"><strong>{plan.title}</strong><p>{targetText(plan)} · {maintenanceOperationLabel(plan.type, plan.targetType || "group")}</p><small>{maintenancePlanSchedule(plan)} · {person(plan.assignedTo)} · {plan.enabled ? "启用中" : "已暂停"}</small>{(plan.autoPauseReason || plan.targetUnavailable) && <p className="mp-warning">{plan.autoPauseReason || plan.targetUnavailableReason}</p>}</div>{data.permissions.canUpdate && <div className="mp-row-actions"><Button variant="outline" size="sm" disabled={api.saving} onClick={() => begin(plan, "plan")}>编辑计划</Button><Button variant="ghost" size="sm" disabled={api.saving || (!plan.enabled && plan.targetType === "fish" && plan.targetUnavailable)} onClick={() => void api.mutate("set_plan_enabled", { planId: plan.id, enabled: !plan.enabled })}>{plan.enabled ? "暂停" : "启用"}</Button></div>}</article>)}{tasks.filter(task => !task.planId && isActiveMaintenanceTask(task)).map(taskRow)}{!plans.length && !tasks.some(task => !task.planId && isActiveMaintenanceTask(task)) && <p className="mp-empty">还没有计划。新建单次、每日或每周计划，安排后会进入待执行列表。</p>}</> : tab === "pending" ? <>{tasks.filter(isActiveMaintenanceTask).map(taskRow)}{!tasks.some(isActiveMaintenanceTask) && <p className="mp-empty">暂无待执行任务。</p>}<p className="mp-footnote">请在手机工作台打开“待办计划”，保存实际维护记录后完成任务。</p></> : <>{tasks.filter(task => !isActiveMaintenanceTask(task)).map(taskRow)}{!tasks.some(task => !isActiveMaintenanceTask(task)) && <p className="mp-empty">执行或取消任务后，可在这里查看历史。</p>}</>}</div>}
    <Dialog open={Boolean(editor)} onOpenChange={open => { if (!open) requestClose(); }}><DialogContent className="mp-dialog" onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={event => { event.preventDefault(); requestClose(); }}><DialogHeader><DialogTitle>{editor?.kind === "new" ? "新建维护计划" : editor?.kind === "plan" ? "编辑维护计划" : "调整本次任务"}</DialogTitle><DialogDescription>{stage === 1 ? "1 选择对象" : stage === 2 ? "2 选择操作" : "3 安排执行"}{editor?.kind === "plan" ? " · 修改只影响未来新生成的任务" : ""}</DialogDescription></DialogHeader><div className="mp-editor-body">{(formError || api.error) && <p className="mp-error" role="alert">{formError || api.error}</p>}
      {stage === 1 ? <><div className="mp-tabs">{[["group", "整个缸组"], ["fish", "单条鱼"]].map(([value, label]) => <button key={value} aria-pressed={draft.targetType === value} onClick={() => { if (value === draft.targetType) return; setShown(100); setTargetSearch(""); setDraft(current => ({ ...current, targetType: value as "group" | "fish", targets: [], type: "inspection" })); setFormError(""); }}>{label}</button>)}</div><label className="mp-field"><span>按采购批次找对象 <small>选填</small></span><SearchableSelect label="按采购批次找对象" value={batch} searchPlaceholder="搜索批次号、供应商或日期" options={[{ value: "", label: "全部当前在缸鱼" }, ...state.batches.filter(item => matchesSite(item, activeSiteId)).map(item => ({ value: item.id, label: item.batchNo, keywords: `${item.supplier || ""} ${item.arrivalDate || ""} ${(item.arrivalDate || "").replace(/-/g, "")}` }))]} onChange={value => { if (value !== batch) { setBatch(value); setShown(100); setDraft(current => ({ ...current, targets: [] })); } }} /></label><p className="mp-footnote">按当前在缸的鱼定位缸组；只保存本次选中的对象，之后鱼只移缸不会扩大计划范围。</p><label className="mp-search"><Search /><Input aria-label="搜索维护对象" placeholder="缸号、商品或鱼只编号" value={targetSearch} onChange={event => { setTargetSearch(event.target.value); setShown(100); }} /></label><div className="mp-selection-head"><span>已选 {draft.targets.length} {draft.targetType === "group" ? "个缸组" : "条鱼"}</span>
        {editor?.kind === "new" && choices.length > 0 && choices.length <= 100 &&
          <Button variant="ghost" size="sm" onClick={() => {
            setDraft(current => ({ ...current, targets: choices.map(item => item.target) }));
            setFormError("");
          }}>{draft.targets.some(target => !choices.some(item => item.key === maintenanceTargetKey(target))) ? "仅选筛选结果" : "选择筛选结果"}</Button>}
      </div>
      <div className="mp-target-list">
        {choices.slice(0, shown).map(({ target, key, label, groupName }) => {
          const selected = selectedKeys.has(key);
          return <button key={key} aria-pressed={selected} onClick={() => toggleTarget(target, selected)}>
            <span><strong>{label}</strong>{target.targetType === "fish" && <small>{groupName}</small>}</span>
            <span className="mp-check">{selected && <Check />}</span>
          </button>;
        })}
        {choices.length > shown && <button type="button" onClick={() => setShown(count => count + 100)}>
          再显示 {Math.min(100, choices.length - shown)} 条（共 {choices.length} 条）
        </button>}
        {!choices.length && <p className="mp-empty">没有符合条件的在缸对象，请更换批次或搜索内容。</p>}</div></> : stage === 2 ? <><h3>这次做什么？</h3><div className="mp-operation-list">{(draft.targetType === "group" ? GROUP_PLAN_TYPES : FISH_PLAN_TYPES).map(type => <button key={type} aria-pressed={draft.type === type} onClick={() => { setDraft(current => ({ ...current, type: type as MaintenanceType, title: titleEdited.current && current.title.trim() ? current.title : maintenanceOperationLabel(type, current.targetType) })); setStage(3); setFormError(""); }}><span>{maintenanceOperationLabel(type, draft.targetType)}</span><ChevronRight /></button>)}</div><p className="mp-footnote">{draft.targetType === "group" ? "维护记录属于整个缸组；测水质与下药作用于共用水体。" : "单鱼计划跟随这条鱼；共用水体下药请另建缸组计划。"}报损不安排为计划。</p></> : <><p className="mp-chosen">{draft.targets.length} {draft.targetType === "group" ? "个缸组" : "条鱼"} · {maintenanceOperationLabel(draft.type, draft.targetType)}</p><label className="mp-field"><span>计划名称</span><Input value={draft.title} maxLength={120} onChange={event => { titleEdited.current = Boolean(event.target.value.trim()); setDraft(current => ({ ...current, title: event.target.value })); }} placeholder="例如：上午喂食" /></label><label className="mp-field"><span>执行频率</span><select disabled={editor?.kind !== "new"} value={draft.frequency} onChange={event => setDraft(current => ({ ...current, frequency: event.target.value as PlanDraft["frequency"] }))}><option value="once">单次</option><option value="daily">每日</option><option value="weekly">每周</option></select></label>{draft.frequency === "weekly" && <fieldset className="mp-weekdays"><legend>每周执行日</legend>{weekdays.map((day, i) => <button type="button" key={day} aria-pressed={draft.weekdays.includes(i + 1)} onClick={() => setDraft(current => ({ ...current, weekdays: current.weekdays.includes(i + 1) ? current.weekdays.filter(value => value !== i + 1) : [...current.weekdays, i + 1] }))}>{day}</button>)}</fieldset>}<div className="mp-two-fields"><label className="mp-field"><span>{draft.frequency === "once" ? "执行日期" : "开始日期"}</span><Input type="date" value={draft.date} onChange={event => setDraft(current => ({ ...current, date: event.target.value }))} /></label><label className="mp-field"><span>执行时间</span><Input type="time" value={draft.time} onChange={event => setDraft(current => ({ ...current, time: event.target.value }))} /></label></div><label className="mp-field"><span>执行人</span><select value={draft.assignedTo} onChange={event => setDraft(current => ({ ...current, assignedTo: event.target.value }))}><option value="">待指派（由有权限的人员执行）</option>{draft.assignedTo && !data?.assignees?.some(person => person.username === draft.assignedTo) && <option value={draft.assignedTo}>原执行人已停用，请重新选择</option>}{data?.assignees?.map(person => <option key={person.username} value={person.username}>{person.name}</option>)}</select></label><label className="mp-field"><span>操作要求 <small>选填</small></span><Textarea maxLength={2000} value={draft.notes} onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))} placeholder="填写要做什么，完成后由执行人记录实际情况" /></label></>}
    </div><DialogFooter className="mp-editor-footer"><Button variant="outline" disabled={api.saving} onClick={() => stage === 1 ? requestClose() : setStage(stage - 1)}>{stage === 1 ? "取消" : <><ArrowLeft />上一步</>}</Button><Button disabled={api.saving} onClick={() => { const error = validateStage(); if (error) { setFormError(error); return; } if (stage < 3) { setFormError(""); setStage(stage + 1); } else void save(); }}>{api.saving ? "正在保存…" : stage < 3 ? "下一步" : editor?.kind === "new" ? `创建${draft.targets.length > 1 ? ` ${draft.targets.length} 个` : ""}计划` : "保存修改"}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(duplicate)} onOpenChange={open => { if (!open) setDuplicate(null); }}>
      <DialogContent className="mp-duplicate">
        <DialogHeader>
          <DialogTitle>已有相同计划</DialogTitle>
          <DialogDescription>
            {draft.targets.length > 1 && `所选 ${draft.targets.length} 个对象中，${duplicate?.matches.length} 个已有相同安排。`}
            继续创建后，以下对象每次执行都会多一条待办。
          </DialogDescription>
        </DialogHeader>
        <ul aria-label="已有计划">
          {duplicate?.matches.map(({ plan, count }) => <li key={plan.id}>
            <strong>{targetText(plan)}</strong>
            <span>{plan.title}{count > 1 && ` 等 ${count} 份相同计划`}</span>
            <span>{maintenanceOperationLabel(plan.type, plan.targetType || "group")} · {maintenancePlanSchedule(plan)} · {person(plan.assignedTo)}</span>
          </li>)}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => setDuplicate(null)}>返回检查</Button>
          <Button disabled={api.saving} onClick={() => void save(true)}>仍然创建{draft.targets.length > 1 ? ` ${draft.targets.length} 个计划` : ""}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={discard} onOpenChange={setDiscard}><DialogContent><DialogHeader><DialogTitle>放弃这次修改？</DialogTitle><DialogDescription>尚未保存的内容会丢失，已保存计划不受影响。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setDiscard(false)}>继续填写</Button><Button onClick={() => { setDiscard(false); setEditor(null); }}>放弃修改</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(cancelTarget)} onOpenChange={open => { if (!open && !api.saving) setCancelTarget(null); }}><DialogContent><DialogHeader><DialogTitle>取消这次任务</DialogTitle><DialogDescription>{cancelTarget?.title} · 只取消本次，不暂停后续计划。</DialogDescription></DialogHeader><label className="mp-field"><span>取消原因</span><Textarea value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} /></label>{api.error && <p className="mp-error" role="alert">{api.error}</p>}<DialogFooter><Button variant="outline" disabled={api.saving} onClick={() => setCancelTarget(null)}>返回</Button><Button disabled={api.saving || !reason.trim()} onClick={async () => { if (await api.mutate("cancel_task", { taskId: cancelTarget!.id, reason: reason.trim() })) setCancelTarget(null); }}>确认取消</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(detail)} onOpenChange={open => { if (!open) setDetail(null); }}><DialogContent><DialogHeader><DialogTitle>{detail?.title}</DialogTitle><DialogDescription>{detail && targetText(detail)}</DialogDescription></DialogHeader>{detail && <dl className="mp-record"><dt>结果</dt><dd>{detail.result || detail.reason || MAINTENANCE_STATUS[detail.status]}</dd><dt>{detail.status === "cancelled" ? "取消人" : "执行人"}</dt><dd>{detail.cancelledByName || detail.cancelledBy || detail.completedByName || detail.completedBy || person(detail.assignedTo)}</dd><dt>记录时间</dt><dd>{maintenanceDateTime(detail.completedAt || detail.cancelledAt)}</dd><dt>计划要求</dt><dd>{detail.notes || "未填写"}</dd></dl>}{detail?.completion && <div className="mp-evidence">{Array.isArray(detail.completion.record.values) && <dl className="mp-record">{detail.completion.record.values.map((value: any, index: number) => <div key={index}><dt>{value.parameterName}</dt><dd>{value.value} {value.unit}{value.testMethod ? ` · ${value.testMethod}` : ""}</dd></div>)}</dl>}<div className="flex flex-wrap gap-3">{(Array.isArray(detail.completion.record.photos) ? detail.completion.record.photos : []).filter((src): src is string => typeof src === "string").map((src, index) => <MediaPreviewTrigger key={src} src={src} title={`维护照片 ${index + 1}`} ariaLabel={`预览维护照片 ${index + 1}`}><ImageWithFallback src={src} alt={`维护照片 ${index + 1}`} className="size-20 rounded-md object-cover" /></MediaPreviewTrigger>)}{(Array.isArray(detail.completion.record.videos) ? detail.completion.record.videos : []).filter((src): src is string => typeof src === "string").map((src, index) => <MediaPreviewTrigger key={src} src={src} mediaType="video" title={`维护视频 ${index + 1}`} ariaLabel={`预览维护视频 ${index + 1}`} className="rounded-md border px-4 py-3">视频 {index + 1}</MediaPreviewTrigger>)}</div></div>}</DialogContent></Dialog>
  </section>;
}
