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

/** One tag's state. Told by shape as well as colour: full, half full, small,
 * empty. */
export function StateSquare({ state }: { state: TagState }) {
  return (
    <span aria-hidden data-state={state} className={cn(
      "flex size-[9px] shrink-0 items-center justify-center rounded-[2px]",
      state === "usually" && "bg-brand-400",
      state === "sometimes" && "border border-brand-400 bg-[linear-gradient(0deg,theme(colors.brand.400)_50%,transparent_50%)]",
      state === "unknown" && "border border-faint/50",
    )}>
      {state === "rarely" && <span className="size-[5px] rounded-[1px] bg-faint" />}
    </span>
  );
}

/** The most tags drawn one by one; more are counted by state. */
const MAX_SQUARES = 36;
const PER_LINE = 12;

/** The prompt's tags as squares, in the prompt's order: the same place is the
 * same tag on every row. */
export function TagStrip({ tags }: { tags: readonly Pick<Mark, "state">[] }) {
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
      {tags.map((t, i) => <StateSquare key={i} state={t.state} />)}
    </span>
  );
}

/** A rate as a thin bar and its percent; a low one in amber. */
export function RateBar({ mark, className }: { mark: Mark; className?: string }) {
  if (mark.rate == null) return null;
  const low = mark.state === "rarely";
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <span aria-hidden className="h-1 min-w-2 flex-1 overflow-hidden rounded-full bg-line-strong/70">
        <span className={cn("block h-full rounded-full", low ? "bg-amber-400" : "bg-brand-400")} style={{ width: percent(mark.rate) }} />
      </span>
      <span className={cn("w-8 shrink-0 text-right tabular-nums", low ? "text-amber-300" : "text-neutral-200")}>{percent(mark.rate)}</span>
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
