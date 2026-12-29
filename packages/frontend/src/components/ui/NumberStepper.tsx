import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { FieldLabel } from "./FieldLabel";

/** A number field with - / + either side; `compact` fits about three digits,
 * `small` (a row's own: a LoRA's strength) is shorter and fits five. */
export function NumberStepper({
  label,
  value,
  onChange,
  step,
  min,
  max,
  compact,
  small,
  bare,
  hideLabel,
  placeholder,
}: {
  /** The field's name; also shown above it unless `hideLabel` (a card titles it). */
  label: string;
  value: number | undefined;
  onChange: (n: number) => void;
  step: number;
  min: number;
  max: number;
  compact?: boolean;
  small?: boolean;
  /** Borderless and short, for inside a chip; implies `hideLabel`. */
  bare?: boolean;
  hideLabel?: boolean;
  /** While there is no value. */
  placeholder?: string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const fit = (n: number) => {
    const v = Math.max(min, Math.min(max, n));
    return step >= 1 ? Math.round(v) : Math.round(v * 100) / 100;
  };
  const set = (n: number) => onChange(fit(n));
  // Steps and counts are "fewer", a CFG scale "less".
  const less = step >= 1 ? "Fewer" : "Less";
  return (
    <div>
      {!hideLabel && !bare && <FieldLabel>{label}</FieldLabel>}
      <div
        className={cn(
          "items-center",
          bare ? "-mx-1 inline-flex h-6" : "rounded-lg border border-line",
          !bare && (small ? "inline-flex h-7 [@media(pointer:coarse)]:h-10" : "h-9"),
          !bare && !small && (compact ? "inline-flex" : "flex"),
        )}
        // After a click on - or +, the arrows go on stepping (the field
        // keeps its own: Up / Down step it, Left / Right move the caret).
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement) || e.altKey || e.ctrlKey || e.metaKey) return;
          const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (!by) return;
          e.preventDefault();
          e.stopPropagation();
          set((value ?? min) + by * step);
        }}
      >
        <button type="button" aria-label={`${less} ${label}`} onClick={() => set((value ?? min) - step)} className={cn("text-muted hover:text-neutral-100", bare ? "rounded px-0.5 py-0.5 text-faint hover:bg-raised" : "px-1.5", !bare && (small ? "py-1 [@media(pointer:coarse)]:px-3 [@media(pointer:coarse)]:py-3" : "py-2"))}>
          <Minus size={14} />
        </button>
        <input
          type="number"
          aria-label={label}
          value={typed ?? value ?? ""}
          placeholder={placeholder}
          step={step}
          min={min}
          max={max}
          onChange={(e) => {
            // Kept as typed and taken at once, clamped into range: the
            // popover can close (and unmount this) before a blur would
            // arrive, and what's kept must never differ from what's sent.
            // Leaving the field shows the kept value.
            const raw = e.target.value;
            setTyped(raw);
            const n = Number(raw);
            if (raw.trim() !== "" && Number.isFinite(n)) set(n);
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className={cn(
            "no-spin bg-transparent text-center tabular-nums outline-none placeholder:text-faint",
            bare ? "w-7 text-sm" : small ? "w-10 text-xs" : "text-sm",
            !small && !bare && (compact ? "w-8" : "w-full min-w-0"),
          )}
        />
        <button type="button" aria-label={`More ${label}`} onClick={() => set((value ?? min) + step)} className={cn("text-muted hover:text-neutral-100", bare ? "rounded px-0.5 py-0.5 text-faint hover:bg-raised" : "px-1.5", !bare && (small ? "py-1 [@media(pointer:coarse)]:px-3 [@media(pointer:coarse)]:py-3" : "py-2"))}>
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}
