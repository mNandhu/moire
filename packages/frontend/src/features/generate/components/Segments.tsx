import { Fragment, type ComponentType, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";

export type Icon = ComponentType<{ size?: number | string; className?: string }>;

/** Under a finger (or on a phone's width): targets at least 40px. */
export const TOUCH = "(pointer: coarse), (max-width: 767px)";
export const PHONE = "(max-width: 767px)";
const PICKED = "bg-brand-500/20 text-brand-100";

type SegmentOption<T extends string> = {
  value: T; text?: ReactNode; name: string; icon?: Icon; tone?: string; hover?: string;
  /** It opens something (which way the chevron points, if it has one). */
  expanded?: boolean;
};

/** One row of choices, joined like the verdict buttons: the picked one
 * tinted. Each segment says its own name (icon-only ones in a bubble,
 * above: never over the row below). */
export function Segments<T extends string>({ label, lead, value, options, pick, fill, className }: {
  label: string; value?: T; pick: (v: T) => void; fill?: boolean; className?: string;
  /** What the choices are about, joined at their left. */
  lead?: ReactNode;
  options: SegmentOption<T>[];
}) {
  const touch = useMediaQuery(TOUCH);
  return (
    <div role="group" aria-label={label}
      className={cn("flex max-w-full items-stretch overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs", touch ? "h-11" : "h-7", fill ? "w-full" : "w-fit", className)}>
      {lead}
      {options.map((o, i) => {
        const on = value === o.value;
        const Icon = o.icon;
        const button = (
          <button type="button" aria-label={o.name} aria-pressed={on} aria-expanded={o.expanded} onClick={() => pick(o.value)}
            className={cn("flex h-full items-center justify-center gap-1 whitespace-nowrap transition-colors",
              o.text == null ? touch ? "w-10" : "w-8" : cn(fill ? "flex-auto px-1.5" : "px-2.5", touch && "min-w-10"),
              (i > 0 || lead != null) && "border-l border-line/60",
              on ? (o.tone ?? PICKED) : cn("text-muted hover:bg-line/60", o.hover ?? "hover:text-neutral-100"))}>
            {Icon && <Icon size={14} className="shrink-0" />}
            {o.text}
          </button>
        );
        return o.text != null ? <Fragment key={o.value}>{button}</Fragment>
          : <Tooltip key={o.value} bubble side="up" content={o.name} className="shrink-0">{button}</Tooltip>;
      })}
    </div>
  );
}

/** Small icon buttons at the card's corner. */
export function IconButton({ name, icon: Icon, onClick, off }: {
  name: string; icon: Icon; onClick: () => void;
  /** Nothing to do now: kept focusable. */
  off?: boolean;
}) {
  const touch = useMediaQuery(TOUCH);
  return (
    <Tooltip bubble content={name}>
      <button type="button" aria-label={name} aria-disabled={off || undefined} onClick={off ? undefined : onClick}
        className={cn("grid shrink-0 place-items-center rounded-lg transition-colors", off ? "text-faint/50" : "text-muted hover:bg-line/60 hover:text-neutral-100", touch ? "h-10 w-10" : "h-7 w-7")}>
        <Icon size={14} />
      </button>
    </Tooltip>
  );
}
