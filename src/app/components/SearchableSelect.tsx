import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "./ui/command";
import { cn } from "./ui/utils";

export type SearchableOption = { value: string; label: string; keywords?: string; disabled?: boolean };

/** Search changes only the displayed options; selection changes only after an explicit pick. */
export function SearchableSelect({ value, onChange, options, label, placeholder = "请选择", searchPlaceholder = "输入关键词搜索", disabled = false, className }: {
  value: string; onChange: (value: string) => void; options: SearchableOption[]; label: string;
  placeholder?: string; searchPlaceholder?: string; disabled?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = options.find(option => option.value === value);
  const filtered = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return options.filter(option => words.every(word => `${option.label} ${option.keywords || ""}`.toLocaleLowerCase().includes(word)));
  }, [options, query]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const changeOpen = (next: boolean) => { setQuery(""); setOpen(next && !disabled && !trigger.current?.matches(":disabled")); };
  return <Popover modal open={open} onOpenChange={changeOpen}>
    <PopoverTrigger asChild>
      <button ref={trigger} type="button" role="combobox" aria-label={label} aria-expanded={open} disabled={disabled}
        className={cn("flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-sm shadow-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", className)}>
        <span className={cn("min-w-0 truncate", !selected && "text-muted-foreground")}>{selected?.label || placeholder}</span>
        <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] overflow-hidden p-0" collisionPadding={12}>
      <Command shouldFilter={false} onKeyDownCapture={event => {
        if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.stopPropagation();
      }}>
        <CommandInput className="text-[16px] sm:text-sm" aria-label={`搜索${label}`} placeholder={searchPlaceholder} value={query} onValueChange={setQuery} />
        <CommandList className="max-h-[min(18rem,40dvh,calc(var(--radix-popover-content-available-height)-2.5rem))] overscroll-contain">
          <CommandEmpty>{options.length ? "没有匹配项，试试其他关键词" : "暂无可选项"}</CommandEmpty>
          {filtered.map((option, index) => <CommandItem key={option.value} value={`option-${index}`} disabled={option.disabled} className="min-h-11 cursor-pointer px-3" onSelect={() => {
            if (disabled || option.disabled || trigger.current?.matches(":disabled")) return;
            if (option.value !== value) onChange(option.value);
            changeOpen(false);
          }}>
            <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{option.label}</span>
            {option.value === value && <Check aria-hidden="true" className="size-4 shrink-0" />}
          </CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
