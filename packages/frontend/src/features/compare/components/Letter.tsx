import { cn } from "@/lib/cn";
import { letterOf } from "../lib/compareUrl";

/** Each image's own colour, on its corner and wherever it is named: the first
 * one's, what the others are held against, is the accent. */
const COLOURS = [
  "bg-brand-600 text-white", "bg-amber-300", "bg-sky-300", "bg-rose-300",
  "bg-emerald-300", "bg-orange-300", "bg-fuchsia-300", "bg-lime-300",
];

/** An image's name in the Compare view. */
export function Letter({ at, className }: { at: number; className?: string }) {
  return (
    <span className={cn("inline-grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded px-1 text-2xs font-semibold leading-none text-neutral-900",
      COLOURS[at % COLOURS.length], className)}>
      {letterOf(at)}
    </span>
  );
}

export function Letters({ on }: { on: readonly number[] }) {
  return <span className="inline-flex shrink-0 gap-0.5">{on.map((i) => <Letter key={i} at={i} />)}</span>;
}
