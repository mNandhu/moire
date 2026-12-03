import type React from "react";
import { cn } from "@/lib/cn";

/** One choice: what it is called, a picture of what it does, and the keys
 * that go with it, if any. */
export type Choice<T extends string> = {
  value: T;
  label: string;
  /** Drawn in the card's frame: show the choice rather than describe it.
   * The card is a `group` and its frame carries `data-on` while chosen, so a
   * preview can play what the choice does on hover or once chosen. */
  preview: React.ReactNode;
  keys?: readonly string[];
};

/**
 * A pick-one setting as a row of cards, each a preview of its choice. Real
 * radios underneath, so arrow keys move between them and a screen reader
 * hears a radio group. For settings about how something looks or moves,
 * where a picture says it better than a line of text.
 */
export function ChoiceCards<T extends string>({
  name,
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  /** The radios' group name (unique on the page). */
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly Choice<T>[];
  "aria-label": string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="grid max-w-3xl gap-3 sm:grid-cols-2">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <label
            key={o.value}
            className={cn(
              "group relative flex cursor-pointer select-none flex-col overflow-hidden rounded-xl border bg-canvas transition-[border-color,box-shadow] duration-200",
              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500/60",
              on
                ? "border-brand-500/70 shadow-[0_0_0_1px_rgb(130_104_230/0.35),0_8px_28px_-12px_rgb(130_104_230/0.45)]"
                : "border-line hover:border-line-strong",
            )}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={on}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            <div data-on={on || undefined} className="relative aspect-[16/9] overflow-hidden" aria-hidden="true">
              {o.preview}
            </div>
            <div className="flex items-center gap-2.5 border-t border-line bg-surface px-3 py-2.5">
              <span
                className={cn(
                  "grid h-4 w-4 shrink-0 place-items-center rounded-full border transition-colors",
                  on ? "border-brand-500 bg-brand-600" : "border-neutral-600 bg-neutral-950",
                )}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full bg-white transition-transform", on ? "scale-100" : "scale-0")} />
              </span>
              <span className={cn("text-sm font-medium", on ? "text-neutral-100" : "text-neutral-300")}>{o.label}</span>
              {!!o.keys?.length && (
                <span className="ml-auto flex gap-1">
                  {o.keys.map((k) => (
                    <kbd
                      key={k}
                      className="min-w-[1.375rem] rounded border border-line-strong bg-raised px-1 text-center font-sans text-2xs leading-5 text-muted"
                    >
                      {k}
                    </kbd>
                  ))}
                </span>
              )}
            </div>
          </label>
        );
      })}
    </div>
  );
}
