import * as React from "react";

import { cn } from "./utils";

type InputProps = React.ComponentProps<"input"> & {
  /** Monetary values must only change through deliberate text input. */
  amount?: boolean;
};

const amountStepKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

// Cancelling number-input wheel stepping also cancels native scrolling. Forward
// that scroll to its container without blurring the field or changing validation.
function scrollAmountInput(input: HTMLInputElement, event: WheelEvent) {
  const doc = input.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  const line = parseFloat(view.getComputedStyle(input).lineHeight) || 16;
  let x = event.deltaX;
  let y = event.deltaY;
  if (event.shiftKey && !x) { x = y; y = 0; }
  if (event.deltaMode === 1) { x *= line; y *= line; }
  let pageUnits = event.deltaMode === 2;

  for (let node = input.parentElement; node && (x || y); node = node.parentElement) {
    const style = view.getComputedStyle(node);
    const root = node === doc.scrollingElement;
    const bodyStyle = root && doc.body ? view.getComputedStyle(doc.body) : null;
    const canScroll = (axis: "X" | "Y") => {
      const overflow = axis === "X" ? style.overflowX : style.overflowY;
      const bodyOverflow = axis === "X" ? bodyStyle?.overflowX : bodyStyle?.overflowY;
      return root ? ![overflow, bodyOverflow].some(value => value === "hidden" || value === "clip") : /^(auto|scroll|overlay)$/.test(overflow);
    };
    const scrollX = canScroll("X");
    const scrollY = canScroll("Y");
    if (pageUnits && ((x && scrollX) || (y && scrollY))) {
      x *= node.clientWidth;
      y *= node.clientHeight;
      pageUnits = false;
    }
    if (x && scrollX) {
      const before = node.scrollLeft;
      node.scrollLeft += x;
      x -= node.scrollLeft - before;
      if (style.overscrollBehaviorX === "contain" || style.overscrollBehaviorX === "none") x = 0;
    }
    if (y && scrollY) {
      const before = node.scrollTop;
      node.scrollTop += y;
      y -= node.scrollTop - before;
      if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") y = 0;
    }
  }
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, amount = false, onClick, onKeyDown, ...props }, ref) => {
    const inputRef = React.useRef<HTMLInputElement | null>(null);
    const setInputRef = React.useCallback((input: HTMLInputElement | null) => {
      inputRef.current = input;
      if (typeof ref === "function") ref(input);
      else if (ref) ref.current = input;
    }, [ref]);
    const protectAmount = amount && type === "number";
    // Numeric forms often send Number("") and render zero as an empty field.
    // Keep the typed representation while it agrees with the controlled
    // value, otherwise entering 0.03 one key at a time can become 3.
    const [amountDraft, setAmountDraft] = React.useState<string>();
    const editAmount = protectAmount && props.value != null && !!props.onChange && !props.readOnly && !props.disabled;
    const drafting = editAmount && amountDraft !== undefined &&
      (typeof props.value === "number" || props.value === "") && Number(amountDraft) === Number(props.value);

    React.useEffect(() => {
      const input = inputRef.current;
      if (!protectAmount || !input) return;
      const handleWheel = (event: WheelEvent) => {
        if (event.defaultPrevented || input.disabled || input.readOnly || input.ownerDocument.activeElement !== input) return;
        event.preventDefault();
        // Ctrl+wheel can also step numbers in Chromium. Never change an amount
        // for a zoom gesture; normal page zoom remains available outside it.
        if (!event.ctrlKey) scrollAmountInput(input, event);
      };
      // React's delegated wheel listener is passive, so it cannot stop stepping.
      input.addEventListener("wheel", handleWheel, { passive: false });
      return () => input.removeEventListener("wheel", handleWheel);
    }, [protectAmount]);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event);
      if (protectAmount && amountStepKeys.has(event.key)) event.preventDefault();
    };
    const shouldOpenPicker = type === "date" || type === "datetime-local";

    const handleClick = (event: React.MouseEvent<HTMLInputElement>) => {
      onClick?.(event);
      if (event.defaultPrevented || !shouldOpenPicker) return;

      const input = event.currentTarget as HTMLInputElement & { showPicker?: () => void };
      if (input.disabled || input.readOnly) return;

      try {
        input.showPicker?.();
      } catch {
        // Browsers without showPicker support keep the native click behavior.
      }
    };

    return (
      <input
        ref={setInputRef}
        type={type}
        data-slot="input"
        data-amount-input={protectAmount || undefined}
        inputMode={protectAmount ? "decimal" : undefined}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        className={cn(
          "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-[var(--control-height,2.5rem)] w-full min-w-0 rounded-md border px-3 py-1 text-base bg-input-background transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-70 disabled:bg-muted md:text-sm",
          "focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-[3px]",
          "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
          protectAmount && "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:m-0 [&::-webkit-outer-spin-button]:m-0",
          className,
        )}
        {...props}
        value={drafting ? amountDraft : props.value}
        onChange={editAmount ? event => {
          setAmountDraft(event.currentTarget.value);
          props.onChange?.(event);
        } : props.onChange}
        onBlur={protectAmount ? event => {
          setAmountDraft(undefined);
          props.onBlur?.(event);
        } : props.onBlur}
      />
    );
  }
);

Input.displayName = "Input";

export { Input };
