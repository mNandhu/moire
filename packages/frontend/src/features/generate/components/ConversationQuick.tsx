import { useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useDismiss } from "@/hooks/useDismiss";
import { CFG_RANGE, STEPS_RANGE } from "../lib/generationLimits";
import { NumberStepper, SeedControl, SizePicker, type SeedValue, type Size } from "./fields";

type Open = "steps" | "cfg" | "seed" | null;

const CHIP = "flex h-7 items-center rounded-md border px-2 text-xs tabular-nums transition-colors";
const chipTone = (on: boolean) =>
  on ? "border-brand-500/60 bg-brand-500/15 text-brand-100" : "border-line text-muted hover:border-line-strong hover:text-neutral-100";

function Chip({ label, open, onClick, children }: { label: string; open: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} aria-expanded={open} onClick={onClick} className={cn(CHIP, chipTone(open))}>
      {children}
    </button>
  );
}

/**
 * The settings a quick tweak reaches for, always in view above the recipe's
 * sections: size, steps, CFG and seed. A chip opens its control under the
 * row (in the panel's flow, so nothing is cut off at its edge); the
 * Settings section keeps the rest.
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
  const [open, setOpen] = useState<Open>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const dismiss = useDismiss(wrap, () => setOpen(null), open !== null);
  const toggle = (k: Exclude<Open, null>) => setOpen((o) => (o === k ? null : k));
  return (
    <div ref={wrap} onKeyDown={dismiss.onKeyDown} aria-label="Quick settings" role="group">
      <div className="flex flex-wrap items-center gap-1 px-0.5 pb-1">
        {size && (
          <SizePicker value={size} onChange={onSize}
            trigger={(on) => <span className={cn(CHIP, chipTone(on))}>{size.width} × {size.height}</span>} />
        )}
        {steps != null && <Chip label="Steps" open={open === "steps"} onClick={() => toggle("steps")}>{steps} steps</Chip>}
        {cfg != null && <Chip label="CFG" open={open === "cfg"} onClick={() => toggle("cfg")}>CFG {cfg}</Chip>}
        <Chip label="Seed" open={open === "seed"} onClick={() => toggle("seed")}>
          {seed.mode === "fixed" && seed.value != null ? `Seed ${seed.value}` : "Random seed"}
        </Chip>
      </div>
      {open && (
        <div className="mx-0.5 mb-1.5 rounded-lg border border-line bg-canvas/60 p-2">
          {open === "steps" && steps != null && (
            <NumberStepper label="Steps" compact value={steps} onChange={(n) => onSampling("steps", n)} step={1} min={STEPS_RANGE[0]} max={STEPS_RANGE[1]} />
          )}
          {open === "cfg" && cfg != null && (
            <NumberStepper label="CFG" compact value={cfg} onChange={(n) => onSampling("cfg", n)} step={0.5} min={CFG_RANGE[0]} max={CFG_RANGE[1]} />
          )}
          {open === "seed" && <SeedControl value={seed} onChange={onSeed} />}
        </div>
      )}
    </div>
  );
}
