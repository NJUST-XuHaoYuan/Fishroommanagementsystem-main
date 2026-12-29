import { useEffect,useRef,useState } from "react";
import { toast } from "sonner";
import { authJsonHeaders } from "../utils/authSession";
import { offsetDate,pendingRest,scheduleRequestId,type Command,type Panel,type SiteId,type Schedule } from "../utils/staffSchedule";
import { clickDate,makeTrial,trialResult,type Trial } from "../utils/rosterCoordination";
import type { TrialEdit } from "./StaffScheduleCoordination";
import { useScheduleTimeline } from "./useScheduleTimeline";

export function useStaffSchedule(initialSite: string) {
  const [panel, open] = useState<Panel | null>(null);
  const [draft,setDraft]=useState<Trial|null>(null);
  const timeline = useScheduleTimeline(initialSite, !!panel || !!draft, draft?.week);
  const { board, loading, changeSite, stopRead, afterSave, refresh } = timeline;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [conflict, setConflict] = useState(false);
  const live = useRef(true);
  const writing = useRef(false);
  const attempt = useRef({ key: "", id: "" });

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const edit = (next: Panel | null) => {
    if (writing.current || (next && (loading || draft))) return;
    stopRead();
    setFailure(""); setConflict(false);
    attempt.current = { key: "", id: "" };
    open(next);
  };

  const submit = async (command: Command, message: string, target?: SiteId) => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setConflict(false);
    setFailure("");
    const key = JSON.stringify(command);
    if (key !== attempt.current.key) attempt.current = { key, id: scheduleRequestId() };
    try {
      const response = await fetch("/api/schedule", {
        method: "POST", headers: authJsonHeaders(),
        body: JSON.stringify({ ...command, requestId: attempt.current.id }),
      });
      const result = await response.json();
      if (!live.current) return;
      if (!response.ok || !result.ok) {
        setFailure(result.error || "保存失败，请稍后重试");
        setConflict([409, 401, 403].includes(response.status));
        return;
      }
      if (command.action === "requestRest" || command.action === "reviewRest") {
        window.dispatchEvent(new CustomEvent("fishroom:notifications-refresh"));
      }
      open(null);
      setDraft(null);
      if (target) changeSite(target);
      toast.success(message);
      // A quick shift edit or note must not scroll away from the edited row.
      const planDay = typeof command.date === "string" ? command.date : "";
      const selectedRest = Array.isArray(command.restDates) ? command.restDates[0] : undefined;
      if (command.action === "choose" && !draft) {
        afterSave(selectedRest ?? board.nextWeek, selectedRest ? "day" : "week");
      } else {
        afterSave(panel?.type === "plan" && planDay !== panel.date ? planDay : undefined);
      }
    } catch {
      if (live.current) setFailure("网络中断，尚未确认保存结果。可用原内容重试，系统会防止重复登记。");
    } finally {
      writing.current = false;
      if (live.current) setSaving(false);
    }
  };
  const trialFocus=useRef("");
  useEffect(()=>{
    const node=timeline.grid.current;
    if (!draft || !node || !trialFocus.current) return;
    const focus=trialFocus.current;
    trialFocus.current="";
    const frame=requestAnimationFrame(()=>{
      // The bottom of today's view can hide a suitable date later in the week.
      // Show the whole trial week if it fits, keeping the chosen date in view.
      const end=node.querySelector('tr[data-date="'+offsetDate(draft.week,6)+'"]');
      const row=node.querySelector('tr[data-date="'+focus+'"]');
      if (!row || !end) return;
      const height=node.clientHeight-(node.querySelector("thead")?.clientHeight??0);
      const bottom=node.getBoundingClientRect().top+node.clientTop+node.clientHeight;
      const desiredBottom=Math.min(end.getBoundingClientRect().bottom,row.getBoundingClientRect().top+height);
      node.scrollTop+=desiredBottom-bottom;
      node.scrollLeft=0;
    });
    return ()=>cancelAnimationFrame(frame);
  },[draft,timeline.grid]);
  const update = (next:Trial|null)=>{
    if (writing.current) return;
    if (!next || !draft) {
      stopRead();
      setConflict(false);
      attempt.current={key:"",id:""};
    }
    if (!conflict || !next) setFailure("");
    setDraft(next);
  };
  const selected=draft && timeline.weeks.find(w=>w.week===draft.week);
  const member=selected?.rows.find(row=>row.id===draft?.personId);
  const active:TrialEdit|undefined=draft && selected && member ?
    {trial:draft,board:selected,member,update,result:trialResult(selected,member,draft)}:undefined;
  const start=(slice:Schedule,mode:Trial["mode"],date?:string)=>{
    if (writing.current || loading || panel || draft) return;
    if (pendingRest(slice,slice.week)) return edit({type:"applications"});
    const row=slice.rows.find(p=>p.id===slice.me);
    if (!row?.siteId) return;
    const trial=makeTrial(slice,row,mode);
    trialFocus.current=date??(slice.week===slice.currentWeek?slice.today:slice.week);
    update(date?clickDate(slice,row,trial,date):trial);
  };
  return { ...timeline,board:active?.board??board,panel,edit,saving,submit,failure,conflict,active,start,
    reload: () => { update(null); edit(null); refresh(); } };
}
