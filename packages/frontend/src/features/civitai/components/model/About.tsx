import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import type { CivitaiModel, CivitaiVersion, RichNode } from "../../lib/civitai";
import { Rich } from "../parts";

/** What its maker says of the version, then of the model. */
export function About({ model, version }: { model: CivitaiModel; version: CivitaiVersion }) {
  return (
    <>
      {version.description.length > 0 && <Text title="About this version" nodes={version.description} />}
      {model.description.length > 0 && <Text title="About this model" nodes={model.description} />}
    </>
  );
}

/** What its maker wrote, folded when it is long. */
function Text({ title, nodes }: { title: string; nodes: RichNode[] }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > 340);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [nodes]);
  const folded = long && !open;
  return (
    <section aria-label={title}>
      <h2 className="mb-3 font-semibold text-neutral-100">{title}</h2>
      <div className={cn(folded && "max-h-72 overflow-hidden [mask-image:linear-gradient(black_75%,transparent)]")}
        // A link tabbed to under the fold opens it.
        onFocus={(e) => { if (folded && (e.target as HTMLElement).offsetTop > 250) setOpen(true); }}>
        <div ref={body} className="relative max-w-3xl text-sm leading-relaxed text-neutral-300 [overflow-wrap:anywhere]"><Rich nodes={nodes} /></div>
      </div>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 inline-flex min-h-8 items-center gap-1 text-sm text-muted hover:text-neutral-100">{open ? "Show less" : "Show more"}<ChevronDown size={14} className={cn(open && "rotate-180")} /></button>}
    </section>
  );
}
