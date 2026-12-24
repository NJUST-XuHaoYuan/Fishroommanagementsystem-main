import { useState } from "react";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import type { OrderCare } from "../store";
import { formFromCare, parseCareDraft, validCareAmount } from "../utils/orderCareDraft";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

export function OrderCareDraftButton({ care, onClick }: { care?: OrderCare; onClick: () => void }) {
  return (
    <Button type="button" size="sm" variant={care ? "secondary" : "outline"} onClick={onClick}
      className="mt-2 h-9 gap-1.5 border-primary/25 px-2 text-primary md:h-8 md:text-xs">
      {care ? <><Pencil className="size-3.5" />已记 Care</> : <><Plus className="size-4" />记 Care</>}
    </Button>
  );
}

function Amount({ label, value, set }: { label: string; value: string; set: (value: string) => void }) {
  return (
    <div className="relative min-w-0">
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">¥</span>
      <Input type="text" inputMode="decimal" autoComplete="off" aria-label={label}
        aria-invalid={value !== "" && !validCareAmount(value)}
        value={value} onChange={e => set(e.target.value)} placeholder="选填"
        className="h-11 pl-7 pr-1.5 tabular-nums sm:h-10" />
    </div>
  );
}

type Props = {
  care?: OrderCare;
  name: string;
  close: () => void;
  save: (care: OrderCare | undefined) => void;
  busy?: boolean;
  error?: string;
};

export function OrderCareDraftDialog({ care, name, close, save, busy, error }: Props) {
  const [form, setForm] = useState(() => formFromCare(care));
  const [expanded, setExpanded] = useState(() => !!form.used || form.replacementFees.some(Boolean));
  const record = parseCareDraft(form);
  const badAmount = [form.fee, ...form.replacementFees].some(v => v !== "" && !validCareAmount(v));
  const badCount = form.used !== "" && (!/^\d+$/.test(form.used) || !Number.isSafeInteger(Number(form.used)));

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent className="gap-4 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{care ? "编辑 Care 记录" : "记 Care"}</DialogTitle>
          <DialogDescription className="break-words">{name}</DialogDescription>
        </DialogHeader>
        <p className="rounded-md bg-muted/60 px-3 py-2 text-sm leading-6">
          所有字段均可留空，直接保存即标记已开通。金额仅作记录，不计入订单应收。
        </p>
        <fieldset disabled={busy} className="grid min-w-0 gap-4">
          <label className="grid min-w-0 gap-1.5 text-sm">
            备注
            <Textarea aria-label="Care 备注" maxLength={1000} rows={2} className="min-h-16" value={form.note}
              onChange={e => setForm({ ...form, note: e.target.value })} placeholder="例如与客户约定的服务内容" />
          </label>
          <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
            <label className="grid min-w-0 gap-1.5 text-sm">
              Care 金额
              <Amount label="Care 金额" value={form.fee} set={fee => setForm({ ...form, fee })} />
            </label>
            <label className="grid min-w-0 gap-1.5 text-sm">
              到期日
              <Input type="date" aria-label="Care 到期日" max="9999-12-31" className="h-11 sm:h-10" value={form.expiresOn}
                onChange={e => setForm({ ...form, expiresOn: e.target.value })} />
            </label>
          </div>
          <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="min-w-0 border-t text-sm">
            <summary className="cursor-pointer pt-3 font-medium text-primary">换新次数与金额</summary>
            <label className="mt-3 flex items-center gap-3">
              已换新次数
              <Input type="text" inputMode="numeric" aria-label="已换新次数" aria-invalid={badCount} className="w-28"
                placeholder="选填" value={form.used} onChange={e => setForm({ ...form, used: e.target.value })} />
            </label>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {form.replacementFees.map((value, i) => (
                <label key={i} className="grid min-w-0 gap-1.5">
                  第 {i + 1} 次
                  <Amount label={`第${i + 1}次换新费`} value={value}
                    set={v => setForm({ ...form, replacementFees: form.replacementFees.map((old, j) => j === i ? v : old) })} />
                </label>
              ))}
            </div>
          </details>
        </fieldset>
        {!record && <p role="alert" className="text-sm text-destructive">{badAmount ? "金额请留空或填非负数字，最多两位小数。" : badCount ? "次数请留空或填非负整数。" : "请检查日期或留空。"}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {care && <Button type="button" disabled={busy} className="mr-auto px-2 text-destructive" variant="ghost" onClick={() => { if (confirmWrite("确认清除这条鱼的 Care 记录？", name)) save(undefined); }}><Trash2 />清除记录</Button>}
          <Button type="button" disabled={busy} variant="outline" onClick={close}>取消</Button>
          <Button type="button" disabled={busy || !record} onClick={() => { if (record) save(record); }}><Check />保存记录</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
