import { cn } from "@/lib/cn";
import { byState, meanText, percent, type Mark, type Scores, type TagState } from "@/features/llm/lib/advice";

/** How much of a name's end always shows. */
const TAIL = 10;

/** A checkpoint's name on one line, cut in its middle when it is too long:
 * versions of one model differ at the end. */
export function CheckpointName({ name, className }: { name: string; className?: string }) {
  if (name.length <= TAIL * 1.6) return <span className={cn("block truncate", className)}>{name}</span>;
  return (
    <span className={cn("flex min-w-0", className)}>
      <span className="sr-only">{name}</span>
      <span aria-hidden className="truncate whitespace-pre">{name.slice(0, -TAIL)}</span>
      <span aria-hidden className="shrink-0 whitespace-pre">{name.slice(-TAIL)}</span>
    </span>
  );
}

/** One tag's state. Told by shape as well as colour: a box full, half full
 * or nearly empty, and only a dot where nothing is known. */
export function StateSquare({ state, unsure }: { state: TagState; unsure?: boolean }) {
  return (
    <span aria-hidden data-state={state} className={cn(
      "flex size-[9px] shrink-0 items-center justify-center rounded-[2px]",
      state === "usually" && "bg-brand-400",
      state === "sometimes" && "border border-brand-400 bg-[linear-gradient(0deg,theme(colors.brand.400)_50%,transparent_50%)]",
      state === "rarely" && (unsure ? "border border-b-2 border-faint" : "border border-b-2 border-amber-400"),
    )}>
      {state === "unknown" && <span className="size-[3px] rounded-full bg-faint" />}
    </span>
  );
}

/** The most tags drawn one by one; more are counted by state. */
const MAX_SQUARES = 36;
const PER_LINE = 12;

/** The prompt's tags as squares, in the prompt's order: the same place is the
 * same tag on every row. */
export function TagStrip({ tags }: { tags: readonly (Pick<Mark, "state"> & { unsure?: boolean })[] }) {
  if (tags.length > MAX_SQUARES) {
    return (
      <span aria-hidden className="grid shrink-0 grid-cols-[repeat(2,2.25rem)] gap-x-1 gap-y-0.5 text-2xs tabular-nums text-muted">
        {byState(tags).map(({ state, n }) => (
          <span key={state} className={cn("flex items-center justify-end gap-1", !n && "opacity-40")}>{n}<StateSquare state={state} /></span>
        ))}
      </span>
    );
  }
  const lines = Math.ceil(tags.length / PER_LINE);
  return (
    <span aria-hidden className="grid shrink-0 gap-[2px]" style={{ gridTemplateColumns: `repeat(${Math.ceil(tags.length / lines)}, 9px)` }}>
      {tags.map((t, i) => <StateSquare key={i} state={t.state} unsure={t.unsure} />)}
    </span>
  );
}

/** A rate as a thin bar, its percent and the images it is of; a low one in
 * amber, unless every checkpoint is low on the tag. */
export function RateBar({ mark, className }: { mark: Mark; className?: string }) {
  if (mark.rate == null) return null;
  const rare = mark.state === "rarely", low = rare && !mark.unsure, unsure = rare && mark.unsure;
  return (
    <span className={cn("flex min-w-0 items-center gap-x-2 [@container_(max-width:24rem)]:flex-wrap [@container_(max-width:24rem)]:gap-x-1", className)}>
      <span aria-hidden className="h-1 min-w-2 flex-1 overflow-hidden rounded-full bg-line-strong/70 [@container_(max-width:24rem)]:hidden">
        <span className={cn("block h-full rounded-full", low ? "bg-amber-400" : unsure ? "bg-faint" : "bg-brand-400")} style={{ width: percent(mark.rate) }} />
      </span>
      <span className={cn("w-8 shrink-0 text-right tabular-nums", low ? "text-amber-300" : unsure ? "text-muted" : "text-neutral-200")}>{percent(mark.rate)}</span>
      <span className="min-w-8 shrink-0 text-right tabular-nums text-faint">of {mark.n.toLocaleString("en")}<span className="sr-only"> images{mark.unsure && ", the tagger rarely sees it on any checkpoint"}</span></span>
    </span>
  );
}

/** The user's mean Score, "★ 4.1". */
export function MeanScore({ scores }: { scores: Scores }) {
  if (scores.mean == null) return null;
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span aria-hidden className="text-amber-300">★</span><span className="sr-only">Mean Score</span> {meanText(scores.mean)}
    </span>
  );
}
