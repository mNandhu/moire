import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Circle, CircleCheck, Minus, Plus, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { markedPrompt, stepText, viewable, type Run, type RunStep, type RunVerdict, type Shape, type Tile } from "../lib/runs";
import { Gone, Tag } from "./CompareImage";
import { TOUCH } from "./Segments";

/** Columns by the images' shape: four portraits, three squares, two
 * landscapes. In a compact card (its own width, whatever the window's) two,
 * and landscapes one a row. `dense`, for a side column: four stay four a
 * good deal longer. */
const COLUMNS: Record<Shape, string> = {
  portrait: "grid-cols-4 [@container_(max-width:26.9rem)]:grid-cols-2",
  square: "grid-cols-3 [@container_(max-width:26.9rem)]:grid-cols-2",
  landscape: "grid-cols-2 [@container_(max-width:26.9rem)]:grid-cols-1",
};
const DENSE: Record<Shape, string> = {
  portrait: "grid-cols-4 [@container_(max-width:21.9rem)]:grid-cols-2",
  square: "grid-cols-3 [@container_(max-width:21.9rem)]:grid-cols-2",
  landscape: "grid-cols-2 [@container_(max-width:21.9rem)]:grid-cols-1",
};

export function TileGrid({ shape, dense, label, children }: { shape: Shape; dense?: boolean; label: string; children: ReactNode }) {
  return <ul aria-label={label} className={cn("grid items-start gap-x-2.5 gap-y-3", (dense ? DENSE : COLUMNS)[shape])}>{children}</ul>;
}

/** What stands in an image's place while there is none to see. */
function emptyText(tile: Tile): string {
  const s = tile.step;
  if (tile.kind === "next") return "Choosing a change";
  if (!s) return "";
  switch (s.state) {
    case "approved": return "Queued";
    case "queued": return s.elapsed != null || s.progress ? "Generating" : "Queued";
    case "made": return "Importing";
    case "hidden": return "Hidden";
    case "missing": return "Unavailable";
    case "failed": return "Failed";
    case "cancelled": return "Cancelled";
    default: return "";
  }
}

/** A step's image in a box of the run's own shape, there before the image
 * is, so nothing moves when it comes. */
export function StepImage({ step, tile, ratio, name, tag, best, open, buttonLabel }: {
  step?: RunStep; tile?: Tile; ratio: number;
  name: string; buttonLabel?: string; tag?: string; best?: boolean; open?: () => void;
}) {
  const [broken, setBroken] = useState<string>();
  const box = cn("relative block w-full overflow-hidden rounded-lg",
    best && "ring-2 ring-brand-400 ring-offset-2 ring-offset-surface");
  if (viewable(step)) return (
    <button type="button" aria-label={buttonLabel ?? `Open ${name} larger`} onClick={open} style={{ aspectRatio: ratio }}
      className={cn(box, "bg-canvas outline-none focus-visible:ring-2 focus-visible:ring-brand-300", best && "focus-visible:ring-4")}>
      {!step.thumb_url || broken === step.thumb_url ? <Gone />
        : <img src={step.thumb_url} alt="" className="h-full w-full object-cover" onError={() => setBroken(step.thumb_url!)} />}
      {tag && <Tag text={tag} className="absolute bottom-1.5 left-1.5" />}
    </button>
  );
  const progress = step?.progress;
  const text = tile && emptyText(tile) === "Generating"
    ? `Generating ${name}${progress?.max && progress.value != null ? ` · ${Math.round(100 * progress.value / progress.max)}%` : ""}`
    : tile ? emptyText(tile) : "Unavailable";
  const choosing = tile?.kind === "next";
  const words = <span className={cn("px-2 text-center tabular-nums", choosing && "motion-safe:animate-pulse")}>{text}</span>;
  return (
    <div style={{ aspectRatio: ratio }}
      className={cn(box, "grid place-items-center border border-dashed border-line-strong text-2xs text-muted")}>
      {step?.error ? <Tooltip content={step.error}><span tabIndex={0} className="rounded px-1 outline-none focus-visible:ring-2 focus-visible:ring-brand-400">{words}</span></Tooltip> : words}
    </div>
  );
}

/** What is under an image: never cut, one line of it there from the start. */
export function Caption({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <div className="mt-1.5 flow-root min-h-4 text-xs leading-4 tabular-nums">
      <span className="text-neutral-200 [overflow-wrap:anywhere]">{children}</span>
      {end && <span className="float-right ml-2 text-muted">{end}</span>}
    </div>
  );
}

/** A caption that picks its image: a radio of the row it is in. */
export function PickCaption({ on, tabbable, pick, children, end }: { on: boolean; tabbable: boolean; pick: () => void; children: ReactNode; end?: ReactNode }) {
  const touch = useMediaQuery(TOUCH);
  const Icon = on ? CircleCheck : Circle;
  return (
    <button type="button" role="radio" aria-checked={on} tabIndex={tabbable ? 0 : -1} onClick={pick}
      onKeyDown={e => {
        const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!by) return;
        e.preventDefault();
        const all = [...e.currentTarget.closest("[role=radiogroup]")?.querySelectorAll<HTMLElement>("[role=radio]") ?? []];
        const to = all[(all.indexOf(e.currentTarget) + by + all.length) % all.length];
        to?.focus();
        to?.click();
      }}
      className={cn("mt-0.5 flex w-full items-center gap-x-1.5 rounded-md py-1 text-left text-xs leading-4 tabular-nums outline-none transition-colors hover:text-neutral-50 focus-visible:ring-2 focus-visible:ring-brand-400",
        touch && "min-h-10", on ? "text-brand-100" : "text-neutral-200")}>
      <Icon size={13} className={cn("shrink-0", on ? "text-brand-300" : "text-faint")} />
      <span className="flow-root min-w-0 flex-1">
        <span className="[overflow-wrap:anywhere]">{children}</span>
        {end && <span className="float-right ml-2 text-muted">{end}</span>}
      </span>
    </button>
  );
}

/** A prompt with what a change does to it marked, the mark brought into
 * view. */
function Marks({ text, held, field, before }: { text: string; held: NonNullable<Run["held"]>; field: string; before: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current, mark = el?.querySelector<HTMLElement>("ins, del");
    if (el && mark) el.scrollTop = Math.max(0, mark.offsetTop - el.clientHeight / 2 + mark.offsetHeight / 2);
  }, [text, held.n]);
  return (
    <div ref={box} tabIndex={0} role="group" aria-label={field === "negative" ? "Negative prompt" : "Prompt"}
      className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap px-2 pt-1.5 text-2xs leading-4 text-muted outline-none [overflow-wrap:anywhere] [scrollbar-width:thin] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand-400">
      {markedPrompt(text, held.change, field, before).map((m, i) => m.mark === "added"
        ? <ins key={i} className="rounded bg-brand-500/25 px-0.5 text-brand-100 no-underline">{m.text}</ins>
        : m.mark === "removed" ? <del key={i} className="mx-0.5 text-faint">{m.text}</del> : <span key={i}>{m.text}</span>)}
    </div>
  );
}

/** The next change, waiting for the user's word: in the next image's place,
 * or a row of its own when compact. */
export function HeldTile({ held, step, approve, skip, off }: {
  held: NonNullable<Run["held"]>; step?: RunStep; approve: () => void; skip: () => void; off: boolean;
}) {
  const touch = useMediaQuery(TOUCH);
  const change = held.change.map(({ field, before, after, text }) => {
    const plain = (v: string | number) => String(v).replace(/_/g, " ");
    const negative = field === "negative";
    const say = (words: string) => negative ? `Negative: ${words[0].toLowerCase()}${words.slice(1)}` : words;
    if (before == null && after != null) return say(`Add “${plain(after)}”`);
    if (before != null && after == null) return say(`Remove “${plain(before)}”`);
    if (before == null || after == null) return text;
    const weight = (v: string | number) => /^(.*?):(-?[\d.]+)$/.exec(String(v));
    const left = weight(before), right = weight(after);
    if ((left || right) && (left?.[1] ?? before) === (right?.[1] ?? after)) {
      return say(`“${plain(left?.[1] ?? before)}” ${left?.[2] ?? 1} to ${right?.[2] ?? 1}`);
    }
    return say(`Replace “${plain(before)}” with “${plain(after)}”`);
  }).join(", ") || (step ? stepText(step) : "");
  return (
    <li data-asks className="col-span-2 min-w-0 self-start space-y-2 rounded-lg border border-amber-400/50 bg-canvas/40 p-2.5 [@container_(max-width:26.9rem)]:col-span-full">
      <p className="text-sm font-medium text-neutral-100 [overflow-wrap:anywhere]">{change}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="primary" aria-disabled={off || undefined} className={cn(touch && "h-11")} onClick={() => { if (!off) approve(); }}>Approve</Button>
        <Button size="sm" aria-disabled={off || undefined} className={cn(touch && "h-11")} onClick={() => { if (!off) skip(); }}>Skip</Button>
      </div>
      <details>
        <summary className={cn("cursor-pointer text-xs text-muted", touch && "py-3.5")}>Full prompt</summary>
        <div className="mt-1 flex max-h-40 flex-col gap-1 overflow-auto">
        {(held.positive || held.change.some(c => c.field === "prompt")) &&
          <Marks text={held.positive ?? ""} held={held} field="prompt" before={held.before_positive} />}
        {(held.negative || held.change.some(c => c.field === "negative")) &&
          <Marks text={held.negative ?? ""} held={held} field="negative" before={held.before_negative} />}
        </div>
      </details>
    </li>
  );
}

const MATCH = {
  yes: { icon: Check, name: "Matches", tone: "text-brand-300", text: "text-neutral-200" },
  partly: { icon: Minus, name: "Partly", tone: "text-muted", text: "text-neutral-200" },
  no: { icon: X, name: "Missing", tone: "text-faint", text: "text-muted" },
};

/** What an image must have to match the run's references, and which of it
 * `step`'s has. `shows`: with what is there where it doesn't match. */
export function Traits({ run, step, shows, change }: { run: Run; step?: RunStep; shows?: boolean; change?: (traits: string[]) => void }) {
  const touch = useMediaQuery(TOUCH);
  // The one being typed; past the last, a new one.
  const [at, setAt] = useState<number>();
  const keep = (i: number, text: string) => {
    setAt(undefined);
    const next = [...run.traits];
    if (text.trim() === (next[i] ?? "")) return;
    next[i] = text.trim();
    if (next.some(Boolean)) change?.(next.filter(Boolean));
  };
  return (
    <ul aria-label="To match" className={cn("grid gap-x-4 gap-y-1 text-xs leading-4 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]", shows && "max-h-[22dvh] overflow-y-auto")}>
      {run.traits.map((trait, i) => {
        const check = step?.checks[i];
        const m = check && MATCH[check.match];
        if (at === i) return <li key={i}><TraitBox text={trait} keep={text => keep(i, text)} cancel={() => setAt(undefined)} /></li>;
        return trait && (
          <li key={i} className="flex min-w-0 gap-1.5">
            {m ? <m.icon size={13} role="img" aria-label={m.name} className={cn("mt-px shrink-0", m.tone)} /> : <span className="mt-[7px] size-1 shrink-0 rounded-full bg-line-strong" />}
            <span className={cn("min-w-0 [overflow-wrap:anywhere]", m ? m.text : "text-muted")}>
              {change ? <button type="button" aria-label={`Change ${trait}`} onClick={() => setAt(i)}
                className={cn("rounded text-left outline-none hover:text-neutral-50 hover:underline hover:decoration-line-strong hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-brand-400", touch && "min-h-8")}>{trait}</button> : trait}{shows && check && check.match !== "yes" && check.shows && <span className="text-faint"> · {check.shows}</span>}
            </span>
          </li>
        );
      })}
      {change && run.traits.length < TRAITS && (at === run.traits.length
        ? <li><TraitBox text="" keep={text => keep(run.traits.length, text)} cancel={() => setAt(undefined)} /></li>
        : <li><button type="button" onClick={() => setAt(run.traits.length)}
          className={cn("flex items-center gap-1.5 rounded text-faint outline-none hover:text-neutral-100 focus-visible:ring-2 focus-visible:ring-brand-400", touch && "min-h-8")}><Plus size={13} />Add</button></li>)}
    </ul>
  );
}

/** The most a run is to match (`TraitsIn` on the server). */
const TRAITS = 12;

/** A trait being typed: Enter or leaving it keeps it, empty takes it off. */
function TraitBox({ text, keep, cancel }: { text: string; keep: (text: string) => void; cancel: () => void }) {
  const [value, setValue] = useState(text);
  const done = useRef(false);
  const end = (then: () => void) => { if (!done.current) { done.current = true; then(); } };
  return <input autoFocus aria-label="To match" value={value} maxLength={120} onChange={e => setValue(e.target.value)} onBlur={() => end(() => keep(value))}
    onKeyDown={e => {
      if (e.key === "Enter") { e.preventDefault(); end(() => keep(value)); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(cancel); }
    }}
    className="w-full rounded border border-brand-500/60 bg-canvas px-1.5 py-0.5 text-xs text-neutral-100 outline-none" />;
}

export const VERDICTS: { value: RunVerdict; text: string; name: string }[] = [
  { value: "closer", text: "Closer", name: "Closer" }, { value: "same", text: "Same", name: "Same" }, { value: "worse", text: "Worse", name: "Worse" },
];

/** Whether the new image is closer to the goal than the best. */
export function VerdictAsk({ give, off, text = "Is the new one closer?", compare }: { give: (v: RunVerdict) => void; off?: boolean; text?: string; compare?: () => void }) {
  const touch = useMediaQuery(TOUCH);
  return (
    <div data-asks className="space-y-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-amber-300">{text}</span>
        {compare && <Button size="sm" variant="ghost" className={touch ? "h-11" : ""} onClick={compare}>Compare</Button>}
      </div>
      <div role="group" aria-label={text} className="grid grid-cols-3 gap-1.5">
        {VERDICTS.map(v => <Button key={v.value} size="sm" className={touch ? "h-11" : ""} disabled={off} onClick={() => give(v.value)}>{v.text}</Button>)}
      </div>
    </div>
  );
}
