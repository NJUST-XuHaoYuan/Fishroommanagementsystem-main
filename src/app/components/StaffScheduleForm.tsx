import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import type { Panel, Schedule, SiteId, SubmitSchedule } from "../utils/staffSchedule";
import { Button } from "./ui/button";

export type EditorProps = {
  panel: Panel; board: Schedule; site: SiteId; edit: (next: Panel | null) => void;
  saving: boolean; submit: SubmitSchedule; failure: string; conflict: boolean; reload: () => void;
};

export function Actions({ ctx, children }: { ctx: EditorProps; children: ReactNode }) {
  return <div className="rs-editor-actions">
    {ctx.failure && <div className="rs-error" role="alert">
      {ctx.failure}{ctx.conflict && <Button variant="outline" onClick={ctx.reload}>刷新核对</Button>}
    </div>}
    <div><Button type="button" variant="outline" disabled={ctx.saving} onClick={() => ctx.edit(null)}>取消</Button>
      {children}
    </div>
  </div>;
}

export function Save({ busy, disabled, onClick, children }: { busy: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <Button disabled={disabled || busy} onClick={onClick}>
    {busy ? <><Loader2 className="animate-spin" />保存中</> : children}
  </Button>;
}
