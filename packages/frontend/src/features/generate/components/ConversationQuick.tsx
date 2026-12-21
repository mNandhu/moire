import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Dices, Gauge, Layers, Pin } from "lucide-react";
import { cn } from "@/lib/cn";
import { useDismiss } from "@/hooks/useDismiss";
import { ShapeIcon } from "@/features/images/components/SizeFilter";
import { CFG_RANGE, STEPS_RANGE } from "../lib/generationLimits";
import { NumberStepper, SeedControl, SizePicker, type SeedValue, type Size } from "./fields";

/** The seed's control, dropped down from its cell: under the cell, moved
 * left only as far as keeps it inside the quick row. */
function SeedDrop({ seed, onSeed, bounds }: { seed: SeedValue; onSeed: (s: SeedValue) => void; bounds: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  // Every layout, as the row's width can change while it's open. Settles at
  // once: the shift is set only when it differs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = el?.parentElement?.getBoundingClientRect();
    const box = bounds.current?.getBoundingClientRect();
    if (!el || !anchor || !box) return;
    const left = Math.max(box.left, Math.min(anchor.left, box.right - el.offsetWidth));
    const next = Math.round(left - anchor.left);
    if (next !== shift) setShift(next);
  });
  return (
    <div ref={ref} role="dialog" aria-label="Seed" style={{ transform: `translateX(${shift}px)` }}
      className="absolute left-0 top-full z-30 mt-1 w-72 rounded-lg border border-line-strong bg-raised p-1.5 shadow-panel">
      <SeedControl value={seed} onChange={onSeed} hideLabel />
    </div>
  );
}

const CELL = "rounded-lg bg-canvas/50 px-2.5 py-1.5 text-neutral-100 transition-colors hover:bg-raised/70 focus-within:bg-raised/70";
const VALUE = "mt-0.5 block truncate text-sm leading-6 tabular-nums";

function Label({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <span className="flex items-center gap-1 text-2xs uppercase tracking-wide text-faint">{icon}{children}</span>;
}

/**
 * The settings a quick tweak reaches for, always in view above the recipe's
 * sections as a row of labelled cells, each changed where it shows: steps
 * and CFG step with - / +, size opens the size list, the seed its control
 * (random, or a fixed one typed or rolled). The Settings section keeps the
 * rest.
 */
export function ConversationQuick({ size, onSize, steps, cfg, onSampling, seed, onSeed }: {
  /** Absent: the workflow fixes it. */
  size?: Size;
  onSize: (s: Size) => void;
  steps?: number;
  cfg?: number;
  onSampling: (key: "steps" | "cfg", n: number) => void;
  seed: SeedValue;
  onSeed: (s: SeedValue) => void;
}) {
  const fixed = seed.mode === "fixed" && seed.value != null;
  const [seedOpen, setSeedOpen] = useState(false);
  const seedRef = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const seedDismiss = useDismiss(seedRef, () => setSeedOpen(false), seedOpen);
  const stepper = (key: "steps" | "cfg", label: string, icon: ReactNode, value: number, step: number, range: readonly [number, number]) => (
    <div className="flex-none" key={key}>
      <div className={CELL}>
        <Label icon={icon}>{label}</Label>
        <div className="mt-0.5 flex items-center text-sm">
          <NumberStepper label={label} bare value={value} onChange={(n) => onSampling(key, n)} step={step} min={range[0]} max={range[1]} />
        </div>
      </div>
    </div>
  );
  return (
    <div ref={row} aria-label="Quick settings" role="group" className="flex gap-1 px-0.5 pb-1.5 pt-0.5">
      {size && (
        <SizePicker value={size} onChange={onSize} className="flex-none"
          trigger={(on) => (
            <span className={cn(CELL, "block w-full text-left", on && "bg-raised/70")}>
              <Label icon={<ShapeIcon width={size.width} height={size.height} size={12} />}>Size</Label>
              <span className={VALUE}>{size.width}×{size.height}</span>
            </span>
          )} />
      )}
      {steps != null && stepper("steps", "Steps", <Layers size={12} />, steps, 1, STEPS_RANGE)}
      {cfg != null && stepper("cfg", "CFG", <Gauge size={12} />, cfg, 0.5, CFG_RANGE)}
      <div ref={seedRef} onKeyDown={seedDismiss.onKeyDown} className="relative min-w-0 flex-1">
        <button type="button" aria-label="Seed" aria-haspopup="dialog" aria-expanded={seedOpen} onClick={() => setSeedOpen((o) => !o)}
          className={cn(CELL, "block w-full text-left", seedOpen && "bg-raised/70")}>
          <Label icon={fixed ? <Pin size={12} /> : <Dices size={12} />}>Seed</Label>
          <span className={VALUE}>{fixed ? seed.value : "Random"}</span>
        </button>
        {seedOpen && <SeedDrop seed={seed} onSeed={onSeed} bounds={row} />}
      </div>
    </div>
  );
}
