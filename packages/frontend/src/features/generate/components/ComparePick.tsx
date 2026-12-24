import { useRef, useState } from "react";
import { Columns2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { Gone, Tag, useThumb } from "./CompareImage";
import { Popover } from "./Popover";
import { TOUCH } from "./Segments";

/** An output another one can be compared with. */
export type CompareOption = { id: string; n: number; thumb?: string; baseline?: boolean };

function Option({ o, pick }: { o: CompareOption; pick: () => void }) {
  const { src, gone } = useThumb(o.id, o.thumb);
  return (
    <button type="button" aria-label={`Compare with #${o.n}`} onClick={pick}
      className={cn("relative aspect-square overflow-hidden rounded-lg bg-canvas outline-none ring-brand-400 transition-shadow hover:ring-2 focus-visible:ring-2",
        o.baseline && "ring-1 ring-brand-500/60")}>
      {gone ? <Gone /> : src && <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />}
      <Tag text={`#${o.n}`} baseline={o.baseline} className="absolute bottom-1 left-1" />
    </button>
  );
}

/** Compare, on an output: the thread's other outputs to put beside it,
 * the branch's baseline first; with only one, straight to it. */
export function ComparePick({ number, options, pick, caption = "Compare", tall }: { caption?: string; /** A finger's height under a finger: in the larger view. */ tall?: boolean; number: number; options: CompareOption[]; pick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const touch = useMediaQuery(TOUCH);
  const size = cn("px-0", tall && touch && "h-11");
  if (!options.length) return null;
  if (options.length === 1) return (
    <Tooltip bubble content={`Compare with #${options[0].n}`}>
      <Button size="sm" variant="ghost" className={size} onClick={() => pick(options[0].id)}>
        <Columns2 size={13} />{caption}
      </Button>
    </Tooltip>
  );
  return (
    <>
      <Button ref={anchor} size="sm" variant="ghost" className={size} aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <Columns2 size={13} />{caption}
      </Button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label={`Compare #${number} with`}
        className="max-h-[min(22rem,70dvh)] overflow-y-auto">
        <p className="px-1 pb-1.5 pt-0.5 text-muted">Compare #{number} with</p>
        <div className="grid gap-1.5 p-0.5" style={{ gridTemplateColumns: `repeat(${Math.min(4, options.length)}, 3.75rem)` }}>
          {options.map(o => <Option key={o.id} o={o} pick={() => { setOpen(false); pick(o.id); }} />)}
        </div>
      </Popover>
    </>
  );
}
