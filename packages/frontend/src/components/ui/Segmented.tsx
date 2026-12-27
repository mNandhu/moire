import type { KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** For a `radiogroup` of buttons: an arrow key goes to the next of its radios,
 * round at the ends, and presses it. The key stays the group's own, so a
 * gallery or viewer listening for arrows never moves along. Give only the
 * picked radio a tab stop. */
export function onRadioKeys(e: KeyboardEvent<HTMLElement>) {
  const by = STEP[e.key];
  const from = (e.target as HTMLElement).closest<HTMLElement>("[role=radio]");
  if (!by || !from || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  e.stopPropagation();
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]:not([disabled])")];
  const to = all[(all.indexOf(from) + by + all.length) % all.length];
  if (!to || to === from) return;
  to.focus();
  to.click();
}

/** A few choices side by side, one of them picked. */
export function Segmented<T extends string | boolean>({ label, value, options, onChange, disabled, className }: {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode; Icon?: LucideIcon }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const on = options.findIndex((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onRadioKeys}
      className={cn("inline-flex shrink-0 gap-0.5 rounded-lg border border-line bg-canvas p-0.5", disabled && "opacity-50", className)}>
      {options.map((o, i) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={i === on} disabled={disabled}
          tabIndex={i === Math.max(0, on) ? 0 : -1} onClick={() => onChange(o.value)}
          className={cn("inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors max-md:h-10 [@media(pointer:coarse)]:h-10",
            i === on ? "bg-raised text-neutral-50" : "text-muted hover:text-neutral-100")}>
          {o.Icon && <o.Icon size={13} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}
