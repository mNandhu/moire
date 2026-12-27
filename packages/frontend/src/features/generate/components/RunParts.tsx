import type { ReactNode } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { Picker } from "@/components/ui/Picker";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { limitText, TIME_LIMITS, type Run } from "../lib/runs";
import { runHref } from "../lib/runHref";

/** One plain row of a start panel: its name, its control, and a word at the
 * end. */
export function PanelRow({ name, children, end }: { name: string; children: ReactNode; end?: ReactNode }) {
  return (
    <div role="group" aria-label={name} className="grid min-h-10 grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line/60 py-1 text-xs first:border-t-0">
      <span className="text-muted">{name}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</div>
      {end ? <span className="shrink-0 tabular-nums text-faint">{end}</span> : <span />}
    </div>
  );
}

/** A choice that is on or off. */
export function Chip({ on, toggle, children, off, name }: { on: boolean; toggle: () => void; children: ReactNode; off?: boolean; name?: string }) {
  const touch = useMediaQuery(TOUCH);
  return (
    <button type="button" aria-pressed={on} aria-label={name} aria-disabled={off || undefined} onClick={off ? undefined : toggle}
      className={cn("max-w-full rounded-md border px-2 tabular-nums outline-none transition-colors [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-brand-400", touch ? "min-h-10 min-w-10" : "min-h-6",
        off ? "border-line text-faint" : on ? "border-brand-500/60 bg-brand-600/20 text-brand-100 hover:bg-brand-600/30" : "border-line text-muted hover:border-line-strong hover:text-neutral-100")}>
      {children}
    </button>
  );
}

/** The mark of a control that adds a value to a row of chips. */
export function AddMark() {
  const touch = useMediaQuery(TOUCH);
  return <span className={cn("grid place-items-center rounded-md border border-dashed border-line-strong text-muted hover:text-neutral-100", touch ? "size-10" : "size-6")}><Plus size={12} /></span>;
}

export function LimitPicker({ value, set, side }: { value: number; set: (s: number) => void; side?: "up" | "down" }) {
  const touch = useMediaQuery(TOUCH);
  return <Picker aria-label="Time limit" side={side} value={String(value)} onChange={v => set(Number(v))}
    trigger={({ open }) => (
      <span className={cn("flex items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs tabular-nums text-neutral-100 hover:border-line-strong", touch ? "h-10" : "h-7")}>
        {limitText(value)}<ChevronDown size={12} className={cn("text-faint transition-transform", open && "rotate-180")} />
      </span>
    )}
    options={TIME_LIMITS.map(s => ({ value: String(s), label: limitText(s) }))} />;
}

/** The run that is going, with the way to it: one at a time. `where`, its
 * conversation's name. */
export function ActiveRun({ run, where, onClick }: { run: Run; where?: string; onClick?: () => void }) {
  const what = run.kind === "sweep" ? "A calibration" : "An experiment";
  return (
    <p className="text-xs leading-relaxed text-amber-300 [overflow-wrap:anywhere]">
      {what} is going{where ? ` in ${where}` : ""}. <Link className="underline" to={runHref(run.id, run.thread)} onClick={onClick}>Show it</Link>
    </p>
  );
}
