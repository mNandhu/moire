import { useRef, useState } from "react";
import { useDismiss } from "@/hooks/useDismiss";
import { ChevronDown, RotateCcw } from "lucide-react";
import { cn } from "@/lib/cn";
import { Picker, type PickerOption } from "@/components/ui";
import type { Sampling } from "@/features/generate/lib/generate";
import { CFG_RANGE, STEPS_RANGE } from "@/features/generate/lib/generationLimits";
import { SAMPLING_KEYS } from "@/features/generate/lib/generatorSetup";
import { clipSkipLabel, clipSkips, samplerLabel, samplingLabel } from "@/features/generate/lib/sampling";
import { FieldLabel } from "@/components/ui/FieldLabel";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * Sampler, scheduler, steps, CFG and clip skip behind one field that shows them in a
 * line. `value` holds only what the user changed; `defaults` is the
 * Generator's graph, shown for the rest.
 */
export function SamplingControl({
  value,
  defaults,
  start,
  samplers,
  schedulers,
  onChange,
  invalid,
  side = "up",
}: {
  value: Sampling;
  defaults: Sampling;
  /** What the checkpoint starts on where that differs: Reset goes back to it. */
  start?: Sampling;
  samplers: readonly string[];
  schedulers: readonly string[];
  onChange: (s: Sampling) => void;
  invalid?: string | null;
  side?: "up" | "down";
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const shown = { ...defaults, ...value };
  const changed = SAMPLING_KEYS.some((k) => value[k] !== start?.[k]);
  const patch = (p: Sampling) => {
    const next = { ...value, ...p };
    // Back at the Generator's own value: no longer a change.
    for (const k of Object.keys(p) as (keyof Sampling)[]) if (next[k] === defaults[k]) delete next[k];
    onChange(next);
  };
  const dismiss = useDismiss(wrapRef, () => setOpen(false), open);
  const options = (names: readonly string[], current: string | undefined, label: (n: string) => string): PickerOption[] => {
    const list = current && !names.includes(current) ? [current, ...names] : names;
    return list.map((n) => ({ value: n, label: label(n), detail: label(n) !== n ? n : undefined }));
  };
  return (
    <div
      ref={wrapRef}
      className="relative"
      onKeyDown={dismiss.onKeyDown}
    >
      <FieldLabel>Sampling</FieldLabel>
      <Tooltip content={invalid} className="flex w-full">
        <button
          type="button"
          aria-label="Sampling"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "sampling-field flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-3 text-left text-sm hover:border-line-strong",
            invalid && "ring-1 ring-red-700",
          )}
        >
          {/* The sampler gives way when space is short; steps and CFG never
              truncate, and drop their words when the field is narrow. */}
          <span className={cn("min-w-0 flex-1 truncate", changed ? "text-neutral-100" : "text-muted")}>
            {shown.sampler ? samplerLabel(shown.sampler) : samplingLabel({ scheduler: shown.scheduler }) || "Default"}
          </span>
          {(shown.steps != null || shown.cfg != null) && (
            <span className="shrink-0 whitespace-nowrap tabular-nums text-muted">
              {shown.steps != null && (
                <>
                  {shown.steps}
                  <span className="sampling-unit"> steps</span>
                </>
              )}
              {shown.steps != null && shown.cfg != null && <span className="text-faint"> · </span>}
              {shown.cfg != null && (
                <>
                  <span className="sampling-unit">CFG </span>
                  {shown.cfg}
                </>
              )}
            </span>
          )}
          <ChevronDown size={16} className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />
        </button>
      </Tooltip>
      {open && (
        <div className={cn("absolute left-0 z-50 w-80 max-w-[90vw] space-y-3 rounded-lg border border-line-strong bg-raised p-3 shadow-panel", side === "up" ? "bottom-full mb-1" : "top-full mt-1")}>
          {"sampler" in defaults && (
            <div>
              <FieldLabel>Sampler</FieldLabel>
              <Picker
                aria-label="Sampler"
                value={shown.sampler ?? ""}
                options={options(samplers, shown.sampler, (n) => samplerLabel(n))}
                onChange={(v) => patch({ sampler: v })}
                searchable
                className="w-full"
                side={side}
              />
            </div>
          )}
          {"scheduler" in defaults && (
            <div>
              <FieldLabel>Scheduler</FieldLabel>
              <Picker
                aria-label="Scheduler"
                value={shown.scheduler ?? ""}
                options={options(schedulers, shown.scheduler, (n) => n.replace(/_/g, " "))}
                onChange={(v) => patch({ scheduler: v })}
                className="w-full"
                side={side}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {"steps" in defaults && (
              <NumberStepper label="Steps" value={shown.steps} onChange={(n) => patch({ steps: n })} step={1} min={STEPS_RANGE[0]} max={STEPS_RANGE[1]} />
            )}
            {"cfg" in defaults && (
              <NumberStepper label="CFG" value={shown.cfg} onChange={(n) => patch({ cfg: n })} step={0.5} min={CFG_RANGE[0]} max={CFG_RANGE[1]} />
            )}
          </div>
          {defaults.clip_skip != null && (
            <div>
              <FieldLabel>Clip skip</FieldLabel>
              <Picker
                aria-label="Clip skip"
                value={`${shown.clip_skip}`}
                options={clipSkips(defaults.clip_skip, shown.clip_skip).map((n) => ({ value: `${n}`, label: clipSkipLabel(n) }))}
                onChange={(v) => patch({ clip_skip: Number(v) })}
                className="w-full"
                side={side}
              />
            </div>
          )}
          {changed && (
            <button
              type="button"
              onClick={() => onChange({ ...start })}
              className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-neutral-100"
            >
              <RotateCcw size={12} />
              {start && Object.keys(start).length > 0 ? "Checkpoint's defaults" : "Workflow's settings"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
