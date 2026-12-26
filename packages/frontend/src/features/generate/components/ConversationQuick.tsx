import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Box, Copy, Dices, Gauge, Images, Layers, Pin, RotateCcw, SquareStack } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useDismiss } from "@/hooks/useDismiss";
import { ShapeIcon } from "@/features/images/components/SizeFilter";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { CheckpointList, FixedCheckpoint } from "./CheckpointList";
import { CheckpointName } from "./CheckpointMarks";
import { useCalibration } from "./Calibration";
import { Popover } from "./Popover";
import { CFG_RANGE, PER_REQUEST_MAX, STEPS_RANGE } from "../lib/generationLimits";
import { NumberStepper, SeedControl, SizePicker, type SeedValue, type Size } from "./fields";

/** An output's seed, offered in the seed's control. */
export type ImageSeed = { number: number; seed: number };

/** The seed's control, dropped down from its cell: under the cell, moved
 * left only as far as keeps it inside the quick settings. */
function SeedDrop({ seed, onSeed, image, close, bounds }: {
  seed: SeedValue;
  onSeed: (s: SeedValue) => void;
  /** The active output's seed: one click fixes it. */
  image?: ImageSeed;
  close: () => void;
  bounds: RefObject<HTMLElement | null>;
}) {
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
  const taken = image && seed.mode === "fixed" && seed.value === image.seed;
  return (
    <div ref={ref} role="dialog" aria-label="Seed" style={{ transform: `translateX(${shift}px)` }}
      className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] space-y-1 rounded-lg border border-line-strong bg-raised p-1.5 shadow-panel">
      <SeedControl value={seed} onChange={onSeed} last={image?.seed} hideLabel />
      {image && (
        <button type="button" disabled={taken} onClick={() => { onSeed({ mode: "fixed", value: image.seed }); close(); }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-neutral-200 hover:bg-canvas disabled:cursor-default disabled:text-muted disabled:hover:bg-transparent">
          <Copy size={13} className="shrink-0 text-faint" />
          <span className="mr-auto">{taken ? `#${image.number}'s seed in use` : `Use #${image.number}'s seed`}</span>
          <span className="truncate tabular-nums text-faint">{image.seed}</span>
        </button>
      )}
    </div>
  );
}

const CELL = "px-3 py-1.5 text-neutral-100 transition-colors hover:bg-raised/40 focus-within:bg-raised/40";
const HALF = "max-md:col-span-6 [@container_(max-width:21.9rem)]:col-span-6";
/** The line above a cell that starts or continues a wrapped row. */
const WRAPPED = "max-md:border-t [@container_(max-width:21.9rem)]:border-t";
const VALUE = "mt-0.5 block truncate text-sm leading-6 tabular-nums";

/** A cell's label; `reset`: the value differs from the one it started
 * on, and the dot puts that one back. */
function Label({ icon, children, reset }: { icon: ReactNode; children: string; reset?: { to: number; run: () => void } }) {
  return (
    <span className={"flex items-center gap-1 whitespace-nowrap text-2xs text-faint [&>svg]:shrink-0"}>
      {icon}{children}
      {reset && (
        <Tooltip content={`Back to ${reset.to}`} bubble>
          <button type="button" aria-label={`Reset ${children}`} onClick={reset.run}
            className="group -my-1 ml-0.5 flex h-6 w-6 items-center justify-center rounded-full hover:bg-brand-500/20 focus-visible:bg-brand-500/20">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-400 group-hover:hidden group-focus-visible:hidden" />
            <RotateCcw size={12} className="hidden text-brand-200 group-hover:block group-focus-visible:block" />
          </button>
        </Tooltip>
      )}
    </span>
  );
}

function StepperCell({ label, icon, value, onChange, step, range, reset, className }: {
  label: string; icon: ReactNode; value: number; onChange: (n: number) => void;
  step: number; range: readonly [number, number]; reset?: { to: number; run: () => void }; className?: string;
}) {
  return (
    <div className={cn(CELL, className)}>
      <Label icon={icon} reset={reset}>{label}</Label>
      <div className="mt-0.5 flex items-center justify-center text-sm">
        <NumberStepper label={label} bare value={value} onChange={onChange} step={step} min={range[0]} max={range[1]} />
      </div>
    </div>
  );
}

/** The checkpoint a workflow loads itself, its profile dropped down from
 * the cell: where it can be calibrated. */
function FixedCheckpointCell({ name, prompt, workflow, className }: { name: string | null; prompt: string; workflow: string; className: string }) {
  const [open, setOpen] = useState(false);
  const cell = useRef<HTMLButtonElement>(null);
  const list = { close: () => { setOpen(false); cell.current?.focus(); }, focus: () => cell.current?.focus() };
  return (
    <div className={className}>
      <button ref={cell} type="button" aria-label="Checkpoint" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(v => !v)}
        className={cn(CELL, "block h-full w-full text-left", open && "bg-raised/70")}>
        <Label icon={<Box size={12} />}>Checkpoint</Label>
        <span className={cn(VALUE, "text-muted")}>{name ? <CheckpointName name={name} /> : "In the workflow"}</span>
      </button>
      <Popover anchor={cell} open={open} onClose={list.close} label="Checkpoint" takeFocus className="p-3">
        <FixedCheckpoint name={name} prompt={prompt} workflow={workflow} list={list} />
      </Popover>
    </div>
  );
}

/** A value the workflow sets itself: shown, not changed here. */
function FixedCell({ label, icon, value, grow, className, tip }: { label: string; icon: ReactNode; value: ReactNode; grow?: boolean; className?: string; tip?: ReactNode }) {
  return (
    <Tooltip content={tip ?? "Set by this workflow"} className={className ?? (grow ? "flex min-w-[11rem] flex-1" : "flex")}>
      <div {...(tip ? { tabIndex: 0, role: "group", "aria-label": label } : {})} className={cn(CELL, "w-full", "hover:bg-transparent")}>
        <Label icon={icon}>{label}</Label>
        <span className={cn(VALUE, "text-muted")}>{value}</span>
      </div>
    </Tooltip>
  );
}

type Sampled = { value: number; workflow?: number };

/**
 * The settings a quick tweak reaches for, always in view above the recipe's
 * sections as labelled cells, each changed where it shows. Above, what runs
 * and how much: the checkpoint, the image count and images per request.
 * Below, the image itself: size (its list), steps and CFG (- / +, a dot
 * when off the checkpoint's or the workflow's own, which puts it back) and the seed (its
 * control dropped down, with the active output's seed a click away). The
 * Settings section keeps sampler, scheduler and the batch name.
 */
export function ConversationQuick({ checkpoint, count, perRequest, size, steps, cfg, onSampling, seed, onSeed, imageSeed }: {
  /** `options` absent: the workflow sets it (`value` shown, if known). */
  checkpoint: { value: string | null; options?: readonly string[]; onChange: (v: string) => void; prompt?: string; workflow?: string; bases?: readonly string[] };
  count: { label: string; value: number; onChange: (n: number) => void };
  /** Absent: the workflow makes one image a request. */
  perRequest?: { value: number; onChange: (n: number) => void };
  /** `onChange` absent: the workflow sets it. */
  size: { value?: Size; fixed?: string | null; onChange?: (s: Size) => void };
  steps?: Sampled;
  cfg?: Sampled;
  /** `value` undefined: back to the workflow's. */
  onSampling: (key: "steps" | "cfg", n: number | undefined) => void;
  seed: SeedValue;
  onSeed: (s: SeedValue) => void;
  imageSeed?: ImageSeed;
}) {
  const host = useCalibration();
  const calibrates = !!host && host.workflow === checkpoint.workflow;
  const fixed = seed.mode === "fixed" && seed.value != null;
  const [seedOpen, setSeedOpen] = useState(false);
  const seedRef = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const seedDismiss = useDismiss(seedRef, () => setSeedOpen(false), seedOpen);
  const reset = (key: "steps" | "cfg", s: Sampled) =>
    s.workflow != null && s.value !== s.workflow ? { to: s.workflow, run: () => onSampling(key, undefined) } : undefined;
  const ckpt = checkpoint.value ? stemOf(checkpoint.value) : null;
  // The sheet's 12 columns: what runs above, the image below, each row's
  // cells sharing the column lines.
  const sized = !!((size.value && size.onChange) || size.fixed);
  const lower = 1 + (steps ? 1 : 0) + (cfg ? 1 : 0) + (sized ? 1 : 0);
  // A phone, or a panel too narrow for "Per request" in a quarter of it: the
  // checkpoint has a row of its own and the rest go two by two.
  const ckptSpan = "col-span-6 min-w-0 max-md:col-span-12 [@container_(max-width:21.9rem)]:col-span-12";
  const countSpan = perRequest ? `col-span-3 ${HALF} ${WRAPPED}` : `col-span-6 ${WRAPPED}`;
  const low = (at: number) => cn(
    ({ 1: "col-span-12", 2: "col-span-6", 3: `col-span-4 ${HALF}`, 4: `col-span-3 ${HALF}` } as Record<number, string>)[lower],
    at > 1 && WRAPPED);
  const row = "grid grid-cols-12 divide-x divide-line/60";
  return (
    <div ref={group} aria-label="Quick settings" role="group" className="divide-y divide-line/60 [container-type:inline-size]">
      <div className={row}>
        {checkpoint.options ? (
          <CheckpointList value={checkpoint.value} options={checkpoint.options} onChange={checkpoint.onChange}
            prompt={checkpoint.prompt} workflow={checkpoint.workflow} bases={checkpoint.bases} className={ckptSpan}
            trigger={open => (
              <span className={cn(CELL, "block w-full text-left", open && "bg-raised/70")}>
                <Label icon={<Box size={12} />}>Checkpoint</Label>
                <span className={cn(VALUE, !ckpt && "text-faint")}>{ckpt ? <CheckpointName name={ckpt} /> : "Choose a checkpoint"}</span>
              </span>
            )} />
        ) : calibrates ? <FixedCheckpointCell name={ckpt} prompt={checkpoint.prompt ?? ""} workflow={checkpoint.workflow!} className={ckptSpan} />
          : <FixedCell label="Checkpoint" icon={<Box size={12} />} value={ckpt ? <CheckpointName name={ckpt} /> : "In the workflow"} grow className={ckptSpan}
          tip={checkpoint.workflow && <FixedCheckpoint name={ckpt} prompt={checkpoint.prompt ?? ""} workflow={checkpoint.workflow} />} />}
        <StepperCell label={count.label} icon={<Images size={12} />} value={count.value} onChange={count.onChange} step={1} range={[1, 500]} className={countSpan} />
        {perRequest && (
          <StepperCell label="Per request" icon={<SquareStack size={12} />} value={perRequest.value} onChange={perRequest.onChange} step={1} range={[1, PER_REQUEST_MAX]} className={countSpan} />
        )}
      </div>
      <div className={row}>
        {size.value && size.onChange ? (
          <SizePicker value={size.value} onChange={size.onChange} className={low(0)}
            trigger={(on) => (
              <span className={cn(CELL, "block w-full text-left", on && "bg-raised/70")}>
                <Label icon={<ShapeIcon width={size.value!.width} height={size.value!.height} size={12} />}>Size</Label>
                <span className={VALUE}>{size.value!.width}×{size.value!.height}</span>
              </span>
            )} />
        ) : size.fixed ? <FixedCell label="Size" icon={<ShapeIcon width={1} height={1} size={12} />} value={size.fixed.replace(/\s/g, "")} className={low(0)} /> : null}
        {steps && (
          <StepperCell label="Steps" icon={<Layers size={12} />} value={steps.value} onChange={(n) => onSampling("steps", n)}
            step={1} range={STEPS_RANGE} reset={reset("steps", steps)} className={low(sized ? 1 : 0)} />
        )}
        {cfg && (
          <StepperCell label="CFG" icon={<Gauge size={12} />} value={cfg.value} onChange={(n) => onSampling("cfg", n)}
            step={0.5} range={CFG_RANGE} reset={reset("cfg", cfg)} className={low(lower - 2)} />
        )}
        <div ref={seedRef} onKeyDown={seedDismiss.onKeyDown} className={cn("relative", low(lower - 1))}>
          <button type="button" aria-label="Seed" aria-haspopup="dialog" aria-expanded={seedOpen} onClick={() => setSeedOpen((o) => !o)}
            className={cn(CELL, "block w-full text-left", seedOpen && "bg-raised/70")}>
            <Label icon={fixed ? <Pin size={12} /> : <Dices size={12} />}>Seed</Label>
            <span className={VALUE}>{fixed ? seed.value : "Random"}</span>
          </button>
          {seedOpen && <SeedDrop seed={seed} onSeed={onSeed} image={imageSeed} close={() => setSeedOpen(false)} bounds={group} />}
        </div>
      </div>
    </div>
  );
}
