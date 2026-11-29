// TEMPORARY prototype switcher for the boilerplate toggle's design. Delete
// this file (and its two uses in TagFlow.tsx) once a variant wins.
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";

const VARIANTS = ["current", "heading", "chip"] as const;
type Variant = (typeof VARIANTS)[number];
const NAMES: Record<Variant, string> = {
  current: "A: current (fold boilerplate)",
  heading: "B: opens as its own group",
  chip: "C: one chip, no verb",
};

export function useBoilerplateVariant(): Variant {
  const [params] = useSearchParams();
  const v = params.get("variant") as Variant | null;
  return v && VARIANTS.includes(v) ? v : "heading";
}

export function BoilerplateVariantChip() {
  const [params, setParams] = useSearchParams();
  const v = useBoilerplateVariant();
  const step = (d: number) => {
    const next = VARIANTS[(VARIANTS.indexOf(v) + d + VARIANTS.length) % VARIANTS.length];
    const p = new URLSearchParams(params);
    p.set("variant", next);
    setParams(p, { replace: true, preventScrollReset: true });
  };
  return createPortal(
    <div className="fixed left-1/2 top-4 z-[300] flex -translate-x-1/2 items-center gap-1 rounded-full bg-yellow-300 px-1 py-0.5 text-xs font-medium text-black shadow-lg">
      <button type="button" aria-label="Previous variant" onClick={() => step(-1)} className="rounded-full p-1 hover:bg-yellow-200">
        <ChevronLeft size={14} />
      </button>
      <span className="px-1">{NAMES[v]}</span>
      <button type="button" aria-label="Next variant" onClick={() => step(1)} className="rounded-full p-1 hover:bg-yellow-200">
        <ChevronRight size={14} />
      </button>
    </div>,
    document.body,
  );
}
