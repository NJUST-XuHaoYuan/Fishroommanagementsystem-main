import { useId, useRef, type ClipboardEventHandler, type DragEventHandler } from "react";
import { ClipboardPaste, Loader2 } from "lucide-react";
import { Button } from "./ui/button";

type DragProps = { onDragEnter: DragEventHandler<HTMLElement>; onDragOver: DragEventHandler<HTMLElement>; onDragLeave: DragEventHandler<HTMLElement>; onDrop: DragEventHandler<HTMLElement> };
export function RecordMediaPasteArea({ onPaste, onPasteUpload, dropZoneProps, disabled = false, busy = false, status = "", dragging = false }: {
  onPaste: ClipboardEventHandler<HTMLElement>; onPasteUpload: () => Promise<void>; dropZoneProps: DragProps;
  disabled?: boolean; busy?: boolean; status?: string; dragging?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null), helpId = useId();
  return <div ref={ref} role="group" aria-label="粘贴或拖入维护附件" aria-describedby={helpId} aria-busy={busy} aria-disabled={disabled || undefined}
    tabIndex={disabled ? -1 : 0} onPaste={onPaste} {...dropZoneProps}
    onClick={event => { if (event.target === event.currentTarget && !disabled) ref.current?.focus(); }}
    className={`space-y-2 rounded-md border border-dashed p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${dragging ? "border-teal-700 bg-teal-50" : "border-border bg-background/50"}`}>
    <Button type="button" variant="outline" className="min-h-11" disabled={disabled || busy} onClick={() => void onPasteUpload()}>
      {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <ClipboardPaste className="size-4" />}{busy ? status || "正在处理附件…" : "粘贴上传"}
    </Button>
    <p id={helpId} className="text-xs leading-5 text-muted-foreground">复制图片或视频后点「粘贴上传」，也可点击本区域按 Ctrl+V / ⌘V，或拖入文件。</p>
    <p className="text-xs leading-5 text-muted-foreground">视频无法粘贴时，可拖入视频文件，或点击「上传视频」。</p>
    {dragging && <p role="status" className="text-sm font-medium text-teal-800">松开即可上传照片或视频</p>}
  </div>;
}
