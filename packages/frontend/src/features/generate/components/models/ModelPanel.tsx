import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Pencil, Plus, RotateCcw, X } from "lucide-react";
import { Picker, Tooltip, type PickerOption } from "@/components/ui";
import { onModalKeyDown, useModalKeys } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";
import { PresetDialog } from "../Layers";
import { PresetPicker } from "../PresetPicker";
import { NumberStepper } from "../fields";
import { usePresets, type ComfyModels, type ModelDefaults, type Preset, type ProfilePatch } from "../../lib/generate";
import { CFG_RANGE, STEPS_RANGE } from "../../lib/generationLimits";
import { samplerLabel } from "../../lib/sampling";

/** Settings at the page's side. */
export function ModelPanel({ name, onClose, children }: { name: string; onClose: () => void; children?: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalKeys(true, panel, onClose);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => opener?.focus?.();
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[900] flex justify-end bg-black/40" onKeyDown={onModalKeyDown(onClose)}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}
        className="relative flex h-full w-full flex-col overflow-y-auto border-l border-line bg-surface outline-none focus-visible:outline-none focus-visible:ring-0 sm:w-96">
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-5">
          <h2 className="text-lg font-semibold leading-snug text-neutral-50 [overflow-wrap:anywhere]">{name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 text-muted hover:text-neutral-100"><X size={16} /></button>
        </div>
        {/* Room under the last field for its list to open into. */}
        <div className="space-y-4 px-5 pb-40 pt-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** A setting: its name, what puts it back or edits it, its control. */
export function Field({ label, action, dim, children }: { label: string; action?: ReactNode; dim?: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex h-5 items-center justify-between text-xs text-muted">{label}{action}</div>
      <div className={cn("transition-opacity focus-within:opacity-100 hover:opacity-100", dim && "opacity-60")}>{children}</div>
    </div>
  );
}

export function FieldAction({ label, tip, onClick, children }: { label: string; tip?: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip content={tip ?? label} bubble>
      <button type="button" aria-label={label} onClick={onClick} className="p-1 text-faint hover:text-neutral-100">{children}</button>
    </Tooltip>
  );
}

/** A preset for a layer: the model's own, or the one it gets from its base
 * model, dimmed. */
function PresetField({ label, kind, value, inherited, onChange }: {
  label: string; kind: Preset["kind"]; value?: string; inherited?: string; onChange: (id: string | null) => void;
}) {
  const { data: presets } = usePresets();
  const [dialog, setDialog] = useState<"new" | "edit" | null>(null);
  const mine = (presets ?? []).filter((p) => p.kind === kind);
  const from = mine.find((p) => p._id === inherited);
  const current = mine.find((p) => p._id === value);
  return (
    <Field label={label} dim={!value}
      action={current && <FieldAction label={`Edit ${current.name}`} tip="Edit preset" onClick={() => setDialog("edit")}><Pencil size={12} /></FieldAction>}>
      <PresetPicker aria-label={label} presets={mine} loaded={!!presets} value={value} noneLabel={from?.name ?? "None"} noneDetail={from && "from the base model"}
        onPick={(p) => onChange(p?._id ?? null)} onNew={() => setDialog("new")} />
      {dialog && (
        <PresetDialog kind={kind} preset={dialog === "edit" ? (current ?? null) : null} initialText="" onClose={() => setDialog(null)}
          onSaved={(p) => onChange(p?._id ?? null)} />
      )}
    </Field>
  );
}

const INHERIT = "\u0000inherit";

/** What Generate starts on: `value` the model's own, `inherited` its base
 * model's, shown dimmed where it has none. */
export function DefaultsFields({ value, inherited = {}, models, onPatch }: {
  value: ModelDefaults; inherited?: ModelDefaults; models: ComfyModels | undefined; onPatch: (p: ProfilePatch) => void;
}) {
  const names = (k: "sampler" | "scheduler") => {
    const all = models?.[k === "sampler" ? "samplers" : "schedulers"] ?? [];
    const label = (n: string) => (k === "sampler" ? samplerLabel(n) : n.replace(/_/g, " "));
    const from = inherited[k];
    const none: PickerOption = { value: INHERIT, label: from ? label(from) : "Workflow's own", detail: from && "from the base model" };
    return [none, ...[...new Set([...(value[k] ? [value[k]!] : []), ...all])].map((n) => ({ value: n, label: label(n) }))];
  };
  const picker = (k: "sampler" | "scheduler", label: string) => (
    <Field label={label} dim={!value[k]}>
      <Picker aria-label={label} value={value[k] ?? INHERIT} options={names(k)} searchable={k === "sampler"} className="w-full"
        onChange={(v) => onPatch({ [k]: v === INHERIT ? null : v })} />
    </Field>
  );
  const number = (k: "steps" | "cfg", label: string, step: number, [min, max]: readonly [number, number]) => (
    <Field label={label} dim={value[k] == null}
      action={value[k] != null && <FieldAction label={`Reset ${label}`} tip={inherited[k] != null ? "Back to the base model's" : "Back to the workflow's"} onClick={() => onPatch({ [k]: null })}><RotateCcw size={12} /></FieldAction>}>
      <NumberStepper label={label} hideLabel value={value[k] ?? inherited[k]} onChange={(n) => onPatch({ [k]: n })} step={step} min={min} max={max} />
    </Field>
  );
  return (
    <>
      <PresetField label="Prefix" kind="positive" value={value.prefix} inherited={inherited.prefix} onChange={(prefix) => onPatch({ prefix })} />
      <PresetField label="Negative" kind="negative" value={value.negative} inherited={inherited.negative} onChange={(negative) => onPatch({ negative })} />
      <div className="grid grid-cols-2 gap-3">
        {picker("sampler", "Sampler")}
        {picker("scheduler", "Scheduler")}
        {number("steps", "Steps", 1, STEPS_RANGE)}
        {number("cfg", "CFG", 0.5, CFG_RANGE)}
      </div>
    </>
  );
}

/** A list's last row: one more. */
export function AddRow({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-1.5 py-1.5 text-sm text-muted hover:text-neutral-100">
      <Plus size={14} /> {children}
    </button>
  );
}
