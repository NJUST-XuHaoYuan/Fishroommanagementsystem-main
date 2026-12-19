import { batchPublicArrivalDate } from "../../../server/batch-public-arrival.mjs";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

/** Empty stores the default-following mode; an explicit date remains independent. */
export function BatchPublicArrivalDateField({ id, arrivalDate, value, onChange, readOnly = false }: {
  id: string; readOnly?: boolean; arrivalDate: string; value?: string; onChange: (value: string) => void;
}) {
  const customized = Boolean(value?.trim());
  return <div className="min-w-0 space-y-2">
    <Label htmlFor={id}>小程序展示到货日期</Label>
    <Input disabled={readOnly} id={id} type="date" value={batchPublicArrivalDate({ arrivalDate, publicArrivalDate: value })}
      aria-describedby={`${id}-help`} onChange={event => onChange(event.target.value)} />
    <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
      <p id={`${id}-help`} className="text-xs leading-5 text-muted-foreground">
        {readOnly ? "仅管理员可修改展示日期。" : customized ? "已单独设置，仅影响小程序展示。" : "默认跟随实际到货日期，可单独修改。"}
      </p>
      {!readOnly && customized && <Button type="button" variant="link" size="sm" className="h-auto min-h-11 p-0 text-xs leading-5 sm:min-h-5" onClick={() => onChange("")}>恢复实际日期</Button>}
    </div>
  </div>;
}
