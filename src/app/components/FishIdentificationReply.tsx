import { ScanLine } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { TimeLinks } from "./FishTriageReply";

type Reference = { id: string; name: string };
type Preview = { id: string; frame: string };
type IdentifiedFish = {
  position: string; name: string; scientific: string; confidence: "明确" | "倾向" | "待确认";
  evidence: string; comparison: string; at: number[];
  references?: Reference[];
};
export type IdentificationReply = {
  mode: "identify"; version: string; answer: string; fish: IdentifiedFish[]; followUp: string;
  previews?: Preview[];
};

const nonempty = (value: unknown) => typeof value === "string" && !!value.trim();
export function validIdentification(report: IdentificationReply, video: boolean) {
  return report?.mode === "identify" && nonempty(report.version) && nonempty(report.answer) &&
    typeof report.followUp === "string" && (report.previews === undefined ||
      (Array.isArray(report.previews) && report.previews.length <= 36 && report.previews.every(p =>
        nonempty(p?.id) && typeof p?.frame === "string" && p.frame.length <= 65536 && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(p.frame)))) &&
    Array.isArray(report.fish) && report.fish.every(f =>
      f && nonempty(f.position) && nonempty(f.name) && nonempty(f.evidence) &&
      typeof f.scientific === "string" && typeof f.comparison === "string" &&
      (f.references === undefined || (Array.isArray(f.references) && f.references.length <= 7 &&
        f.references.every(r => r && nonempty(r.id) && nonempty(r.name)))) &&
      ["明确", "倾向", "待确认"].includes(f.confidence) && Array.isArray(f.at) &&
      f.at.every(ms => video && Number.isInteger(ms) && ms >= 0 && ms <= 180100));
}

function ReferencePhotos({ fish, previews }: { fish: IdentifiedFish; previews?: Preview[] }) {
  const [shown, setShown] = useState(false);
  const [selected, setSelected] = useState<Reference>();
  const references = fish.references?.filter(r => previews?.some(p => p.id === r.id));
  if (!references || references.length < 2) return null;
  const image = (r: Reference) => "data:image/jpeg;base64," + previews?.find(p => p.id === r.id)?.frame;
  return <details className="text-sm" onToggle={event => setShown(event.currentTarget.open)}>
    <summary className="cursor-pointer py-1 font-medium text-primary focus-visible:outline-offset-2">
      查看海森品种库对照图（{references.length} 张）
    </summary>
    {shown && <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {references.map((r, i) => {
        const match = i === 0 && fish.confidence !== "待确认" && r.name === fish.name;
        return <button type="button" key={r.id}
          className={"min-w-0 overflow-hidden rounded-lg border text-left text-xs leading-5 " +
            (match ? "border-primary bg-accent font-semibold text-primary" : "border-border bg-background")}
          onClick={() => setSelected(r)}>
          <img src={image(r)} alt="" loading="lazy" decoding="async" className="aspect-video w-full bg-muted object-contain" />
          <span className="block px-2 py-1">{match ? fish.confidence + " · " : ""}{r.name}</span>
        </button>;
      })}
    </div>}
    {selected && <Dialog open onOpenChange={open => { if (!open) setSelected(undefined); }}>
      <DialogContent className="sm:max-w-2xl" aria-describedby={undefined}>
        <DialogTitle>品种库参考图 · {selected.name}</DialogTitle>
        <img src={image(selected)} alt={selected.name}
          className="max-h-[65dvh] w-full rounded-lg bg-muted object-contain" />
      </DialogContent>
    </Dialog>}
  </details>;
}

export function FishIdentificationReply({ reply, turn, viewFrame }: {
  reply: IdentificationReply; turn: number; viewFrame: (seconds: number) => void;
}) {
  return <article aria-label={`第 ${turn} 轮识别`} className="min-w-0 space-y-3 text-[15px] leading-[1.75] [overflow-wrap:anywhere]">
    <div className="flex items-center gap-2 text-sm font-semibold text-primary">
      <ScanLine className="size-5" aria-hidden />海水鱼识别
    </div>
    <p className="whitespace-pre-line">{reply.answer}</p>
    {!!reply.fish.length && <ul aria-label="逐条识别结果" className="space-y-4">
      {reply.fish.map((f, i) => <li key={i} className="space-y-1.5 border-l-2 border-primary/35 pl-3 text-sm leading-6">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-muted-foreground">{f.position}</span>
          <strong className="text-base">{f.name}</strong>
          <span className={f.confidence === "明确" ? "font-medium text-primary" : "font-medium text-amber-800"}>
            {f.confidence}
          </span>
        </div>
        {f.scientific && <p className="italic text-muted-foreground">{f.scientific}</p>}
        <p className="whitespace-pre-line"><strong className="text-primary">识别依据　</strong>{f.evidence}</p>
        {f.comparison && <p className="whitespace-pre-line"><strong>相似种对比　</strong>{f.comparison}</p>}
        <ReferencePhotos fish={f} previews={reply.previews} />
        {!!f.at.length && <div className="space-y-1 text-xs leading-5 text-muted-foreground">
          <p>点时间回看原视频</p>
          <TimeLinks points={Array.from(new Set(f.at))} viewFrame={viewFrame} />
        </div>}
      </li>)}
    </ul>}
    {reply.followUp && <p className="whitespace-pre-line font-medium">{reply.followUp}</p>}
    <p className="text-xs leading-5 text-muted-foreground">仅供初步辨认。识别版本 {reply.version}</p>
  </article>;
}
