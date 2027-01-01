import { ScanLine } from "lucide-react";
import { TimeLinks } from "./FishTriageReply";

type IdentifiedFish = {
  position: string; name: string; scientific: string; confidence: "明确" | "倾向" | "待确认";
  evidence: string; comparison: string; at: number[];
};
export type IdentificationReply = {
  mode: "identify"; version: string; answer: string; fish: IdentifiedFish[]; followUp: string;
};

const nonempty = (value: unknown) => typeof value === "string" && !!value.trim();
export function validIdentification(report: IdentificationReply, video: boolean) {
  return report?.mode === "identify" && nonempty(report.version) && nonempty(report.answer) &&
    typeof report.followUp === "string" && Array.isArray(report.fish) && report.fish.every(f =>
      f && nonempty(f.position) && nonempty(f.name) && nonempty(f.evidence) &&
      typeof f.scientific === "string" && typeof f.comparison === "string" &&
      ["明确", "倾向", "待确认"].includes(f.confidence) && Array.isArray(f.at) &&
      f.at.every(ms => video && Number.isInteger(ms) && ms >= 0 && ms <= 180100));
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
