import { FieldLabel } from "@/components/ui/FieldLabel";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { useRef } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Dices, Download } from "lucide-react";
import { cn } from "@/lib/cn";
import { countHint, countLabel, randomSeed, type CountMode } from "@/features/generate/lib/requests";
import { ShapeIcon, SIZE_GROUP } from "@/features/images/components/SizeFilter";
import { InlineRename } from "@/components/ui/InlineRename";
import { useSizePresets } from "@/features/images/hooks/useSizePresets";
import { Picker, Tooltip, type PickerOption } from "@/components/ui";
import { CheckpointList } from "./CheckpointList";
import { PER_REQUEST_MAX } from "@/features/generate/lib/generationLimits";
import { formatBytes } from "@/lib/format";
import { usePicked } from "@/features/civitai/hooks/usePicked";
import { COUNT_MAX } from "@/features/generate/lib/generateForm";

const NONE: string[] = [];

export function CheckpointPicker({
  value,
  options,
  onChange,
  invalid,
  disabled,
  side = "up",
  prompt,
  workflow,
  bases,
  before,
}: {
  value: string | null;
  /** Undefined: not known yet. */
  options: readonly string[] | undefined;
  onChange: (v: string) => void;
  invalid?: string | null;
  disabled?: boolean;
  side?: "up" | "down";
  /** What the list is to say of each checkpoint: how it does with this
   * prompt, in this workflow. Without a workflow, it is a plain list. */
  prompt?: string;
  workflow?: string;
  /** The base models the workflow runs: others are listed apart. */
  bases?: readonly string[];
  /** On the label's line, before it: the workflow that loads it. */
  before?: React.ReactNode;
}) {
  const picked = usePicked(value ? [value] : [], options).get(value ?? "");
  return (
    <div>
      <div className="flex justify-between gap-2"><Under of={before}><FieldLabel>Checkpoint</FieldLabel></Under>{picked?.size && (
        <Tooltip content={`${formatBytes(picked.size)} to download`} bubble><span className="text-muted"><Download size={13} aria-hidden /><span className="sr-only">Not installed, {formatBytes(picked.size)}</span></span></Tooltip>
      )}</div>
      <Tooltip content={invalid} className="flex w-full">
        <div className={cn("w-full", invalid && "rounded-lg ring-1 ring-red-700")}>
          <CheckpointList
            value={value}
            options={options ?? NONE}
            onChange={onChange}
            prompt={prompt}
            workflow={workflow}
            bases={bases}
            disabled={disabled}
            className="w-full"
            side={side}
          />
        </div>
      </Tooltip>
    </div>
  );
}

/** A field's label after what it belongs to: `Built-in > Checkpoint`. */
function Under({ of, children }: { of: React.ReactNode; children: React.ReactNode }) {
  if (!of) return children;
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      {of}
      <ChevronRight size={12} aria-hidden className="mt-0.5 shrink-0 text-faint" />
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** A value the workflow sets itself: shown, not editable, with a tip on why
 * and where to change that. */
export function FixedValue({
  label,
  value,
  why,
  fix,
  before,
}: {
  label: string;
  /** On the label's line, before it. */
  before?: React.ReactNode;
  value: React.ReactNode;
  why: string;
  /** Where to make it Moiré's: a link to the workflow's setup. */
  fix?: { text: string; to: string };
}) {
  return (
    <div className="min-w-0">
      <Under of={before}><FieldLabel>{label}</FieldLabel></Under>
      <Tooltip
        className="w-full"
        content={
          <div className="space-y-1.5">
            <p>{why}</p>
            {fix && (
              <Link to={fix.to} className="text-brand-300 hover:text-brand-200">
                {fix.text}
              </Link>
            )}
          </div>
        }
      >
        <span
          tabIndex={0}
          className="flex h-9 w-full min-w-0 items-center truncate rounded-lg border border-dashed border-line-strong px-3 text-sm text-muted outline-none focus-visible:border-brand-500/70"
        >
          <span className="truncate">{value ?? "Set in the workflow"}</span>
        </span>
      </Tooltip>
    </div>
  );
}

export type Size = { width: number; height: number };

/** Single pick of the gallery's size presets (shape + its usual pixels). */
export function SizePicker({ value, onChange, trigger, className, side = "up" }: {
  value: Size;
  onChange: (s: Size) => void;
  /** A custom trigger (a chip) in place of the labelled field, as wide as `className` makes it. */
  trigger?: (open: boolean) => React.ReactNode;
  className?: string;
  side?: "up" | "down";
}) {
  const presets = useSizePresets();
  const key = `${value.width}x${value.height}`;
  const opts: PickerOption[] = presets.map((p) => ({
    value: `${p.width}x${p.height}`,
    label: p.shape,
    detail: `${p.width}×${p.height}`,
    hint: p.count ? p.count.toLocaleString() : undefined,
    icon: <ShapeIcon width={p.width} height={p.height} />,
    group: SIZE_GROUP[p.orientation],
    keywords: `${p.width}x${p.height} ${p.orientation}`,
  }));
  if (!opts.some((o) => o.value === key)) {
    opts.unshift({ value: key, label: `${value.width}×${value.height}`, icon: <ShapeIcon {...value} /> });
  }
  const pick = (v: string) => {
    const [w, h] = v.split("x").map(Number);
    onChange({ width: w, height: h });
  };
  if (trigger) {
    return <Picker aria-label="Image size" value={key} options={opts} onChange={pick} searchable portal fill className={className} trigger={({ open }) => trigger(open)} />;
  }
  return (
    <div>
      <FieldLabel>Size</FieldLabel>
      <Picker
        aria-label="Size"
        value={key}
        options={opts}
        onChange={pick}
        searchable
        className="w-full"
        side={side}
      />
    </div>
  );
}

export type SeedValue = { mode: "random" | "fixed"; value: number | null };

export function SeedControl({ value, onChange, last, hideLabel }: {
  value: SeedValue;
  onChange: (s: SeedValue) => void;
  /** The seed of the last image made: what Fixed starts from. */
  last?: number | null;
  hideLabel?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const fixed = value.mode === "fixed";
  // One field: Random on the left, and the fixed seed itself on the right, so
  // the number gets the whole remaining width instead of a sliver beside a
  // two-button toggle. Choosing Fixed (or clicking the number) edits it.
  // On Random the two halves split the field evenly: a fresh form has no
  // seed to show, and a lone "Fixed" at the left of a wide half read as empty.
  // The seed left for Random comes back, unless an image was made since.
  const left = useRef<{ seed: number | null; last: number | null | undefined } | null>(null);
  const next = (left.current?.last === last ? left.current?.seed : null) ?? last ?? value.value;
  const toFixed = () => {
    if (!fixed) onChange({ mode: "fixed", value: next ?? randomSeed() });
    requestAnimationFrame(() => inputRef.current?.select());
  };
  return (
    <div className="seed-field">
      {!hideLabel && <FieldLabel htmlFor="seed-value">Seed</FieldLabel>}
      <div className="flex h-9 items-stretch gap-0.5 rounded-lg border border-line bg-canvas p-0.5 focus-within:border-brand-500/70 transition-colors">
        <button
          type="button"
          aria-pressed={!fixed}
          onClick={() => {
            if (fixed) left.current = { seed: value.value, last };
            onChange({ mode: "random", value: value.value });
          }}
          className={cn(
            "rounded-md px-2 text-xs",
            fixed ? "shrink-0" : "flex-1",
            !fixed ? "bg-brand-600 text-white" : "text-muted hover:text-neutral-100",
          )}
        >
          Random
        </button>
        {fixed ? (
          <div className="flex min-w-0 flex-1 items-center rounded-md bg-brand-600/15 ring-1 ring-inset ring-brand-500/50">
            <input
              ref={inputRef}
              id="seed-value"
              type="number"
              inputMode="numeric"
              aria-label="Seed"
              value={value.value ?? ""}
              placeholder="Seed"
              onChange={(e) => onChange({ mode: "fixed", value: e.target.value ? Number(e.target.value) : null })}
              className="no-spin h-full w-full min-w-0 bg-transparent pl-2.5 text-sm tabular-nums text-neutral-100 outline-none placeholder:text-faint"
            />
            <button
              type="button"
              aria-label="New random seed"
              onClick={() => onChange({ mode: "fixed", value: randomSeed() })}
              className="shrink-0 rounded-md p-1.5 text-muted hover:text-neutral-100"
            >
              <Dices size={15} />
            </button>
          </div>
        ) : (
          <Tooltip content="Keep one seed: later runs count up from it" bubble className="flex min-w-0 flex-1">
            <button
              type="button"
              aria-pressed={false}
              // The number is hidden where it doesn't fit.
              aria-label={next != null ? `Fixed ${next}` : undefined}
              onClick={toFixed}
              className="flex w-full min-w-0 items-center justify-center gap-2 rounded-md px-2.5 text-xs text-muted hover:text-neutral-100"
            >
              Fixed
              {next != null && <span className="seed-last truncate tabular-nums text-faint">{next}</span>}
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** Images (batch size mapped), with the "2 runs of 2" split under it, or Runs. */
export function CountStepper({
  value,
  onChange,
  mode,
  batchSize,
  className,
  tight,
}: {
  value: number;
  onChange: (n: number) => void;
  mode: CountMode;
  /** Images per run, set here when the Generator takes it; null is the setting's. */
  batchSize?: { value: number | null; default: number; onChange: (n: number | null) => void } | null;
  className?: string;
  /** The runs on the steppers' own line, where they fit. */
  tight?: boolean;
}) {
  const label = mode.kind === "images" ? "Images" : "Runs";
  return (
    <div className={cn(className, tight && "flex flex-wrap items-end gap-x-2")}>
      <div className="flex items-start gap-2">
        <NumberStepper label={label} value={value} onChange={onChange} step={1} min={1} max={COUNT_MAX} compact />
        {batchSize && (
          <div className={cn("shrink-0", tight ? "w-[5.5rem]" : "w-[6.5rem]")}>
            <NumberStepper
              label="Per request"
              value={batchSize.value ?? batchSize.default}
              onChange={(n) => batchSize.onChange(n === batchSize.default ? null : n)}
              step={1}
              min={1}
              max={PER_REQUEST_MAX}
            />
          </div>
        )}
      </div>
      <Tooltip content={countHint(value, mode)} className={tight ? "mb-2.5 mt-1.5" : "mt-1"}>
        <span className="whitespace-nowrap text-xs tabular-nums text-muted">{countLabel(value, mode)}</span>
      </Tooltip>
    </div>
  );
}

/** The batch name as text with a pencil; editing stops the auto name. */
export function BatchName({
  auto,
  custom,
  onChange,
}: {
  auto: string;
  custom: string | null;
  onChange: (name: string | null) => void;
}) {
  return (
    <div>
      <FieldLabel>Batch name</FieldLabel>
      {/* As tall as the fields beside it, so the name lines up with their values. */}
      <InlineRename
        value={custom ?? auto}
        label="batch"
        onCommit={(t) => onChange(t && t !== auto ? t : null)}
        reset={custom ? { label: "Use auto name", onReset: () => onChange(null) } : null}
        className="h-9 text-sm text-neutral-100"
        textClassName="truncate"
        iconSize={13}
      />
    </div>
  );
}
