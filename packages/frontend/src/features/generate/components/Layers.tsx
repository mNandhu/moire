import { useContext, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { LayerFrame, NarrowLayers } from "./LayerFrame";
import { PartMark, type PartKey } from "./partMarks";
import {
  PRESETS_KEY,
  createPreset,
  deletePreset,
  updatePreset,
  type Preset,
} from "@/features/generate/lib/generate";
import { presetText, type PresetRef } from "@/features/generate/lib/generateForm";
import { isStylePrefix } from "@/features/generate/lib/styles";
import { PresetDialogShell } from "./PresetDialogShell";
import { EditPreset, PresetPicker } from "./PresetPicker";
import { cn } from "@/lib/cn";
import { onWeightKey } from "./weightKeys";

/** A one-line layer: label, controls, and an optional remove button. */
export function LayerRow({
  label,
  children,
  onRemove,
  className,
  footer,
  part,
}: {
  label: string;
  /** One of the column's parts: its label is a heading there. */
  part?: PartKey;
  children: React.ReactNode;
  onRemove?: () => void;
  className?: string;
  /** Under the row, inside the card. */
  footer?: React.ReactNode;
}) {
  const narrow = useContext(NarrowLayers);
  // Its heading and what is picked, on one line.
  const headed = narrow && part;
  const row = (
    <>
      {headed ? (
        <span className="flex shrink-0 items-center gap-2 text-[13px] font-semibold text-neutral-100"><PartMark part={part} />{label}</span>
      ) : (
        <span className={cn("shrink-0 text-xs font-medium text-muted", narrow ? "w-full" : "w-[4.5rem]")}>{label}</span>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-2.5">{children}</div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="rounded p-1 text-muted hover:bg-line hover:text-neutral-100"
        >
          <X size={14} />
        </button>
      )}
    </>
  );
  return (
    <LayerFrame className={className}>
      <div className={cn("flex min-h-[2.25rem] items-center gap-3", headed ? cn("gap-2 pt-0", part === "style" && "pr-8") : narrow && "flex-wrap gap-y-1.5 pt-1")}>{row}</div>
      {footer}
    </LayerFrame>
  );
}

/** The chevron that folds a layer open or shut. */
export function ExpandButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={open ? "Less" : "More"}
      className="shrink-0 rounded p-1 text-muted hover:bg-line hover:text-neutral-100"
    >
      {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
    </button>
  );
}

/** Create or edit a preset. Saving changes it for every layer that uses it. */
export function PresetDialog({
  onClose,
  kind,
  preset,
  initialText,
  onSaved,
}: {
  onClose: () => void;
  kind: Preset["kind"];
  preset: Preset | null;
  initialText: string;
  onSaved: (p: Preset | null) => void;
}) {
  const [name, setName] = useState(preset?.name ?? "");
  const [text, setText] = useState(preset?.text ?? initialText);
  return (
    <PresetDialogShell
      title={preset ? "Edit preset" : "New preset"}
      editing={!!preset}
      name={name}
      onName={setName}
      canSave
      queryKey={PRESETS_KEY}
      save={() => (preset ? updatePreset(preset._id, { name, text }) : createPreset({ name, kind, text }))}
      remove={() => deletePreset(preset!._id)}
      onClose={onClose}
      onSaved={onSaved}
    >
      <textarea
        aria-label="Preset text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => onWeightKey(e, setText)}
        rows={4}
        className="w-full resize-y rounded-lg border border-neutral-800 bg-neutral-950/70 px-3 py-2 font-mono text-xs text-neutral-100 outline-none focus:border-brand-600/60"
      />
    </PresetDialogShell>
  );
}

/** Pick a preset of `kind` (or none), see its text, edit it or make a new one. */
export function PresetControl({
  kind,
  value,
  onChange,
  presets,
  label,
}: {
  kind: Preset["kind"];
  value: PresetRef;
  onChange: (v: PresetRef) => void;
  presets: readonly Preset[] | undefined;
  label: string;
}) {
  const narrow = useContext(NarrowLayers);
  const [dialog, setDialog] = useState<"edit" | "new" | null>(null);
  const mine = (presets ?? []).filter((p) => p.kind === kind && (!isStylePrefix(p._id) || p._id === value?.id));
  const current = value ? (mine.find((p) => p._id === value.id) ?? null) : null;
  const text = presetText(value, presets);
  return (
    <>
      <div className="min-w-0 max-w-full">
        <PresetPicker
          aria-label={label}
          presets={mine}
          loaded={!!presets}
          value={value?.id}
          onPick={(p) => onChange(p ? { id: p._id, text: p.text } : null)}
          onNew={() => setDialog("new")}
          plain
        />
      </div>
      {/* A style's words are edited with the style. */}
      {current && !isStylePrefix(current._id) && <span className="-ml-2.5 shrink-0"><EditPreset of={label} onClick={() => setDialog("edit")} /></span>}
      {/* Its text, where there is room beside it. */}
      <span className={cn("room-for-words hidden min-w-0 flex-1 font-mono text-xs text-faint", !narrow && "sm:block")}>
        <span className="block truncate">{text}</span>
      </span>
      {dialog && (
        <PresetDialog
          onClose={() => setDialog(null)}
          kind={kind}
          preset={dialog === "edit" ? current : null}
          initialText={dialog === "new" ? text : ""}
          onSaved={(p) => {
            if (p) onChange({ id: p._id, text: p.text });
            else if (dialog === "edit") onChange(null);
          }}
        />
      )}
    </>
  );
}

/** A free-text layer, from an older draft or batch. */
export function TextLayer({
  value,
  onChange,
  onRemove,
}: {
  value: string;
  onChange: (v: string) => void;
  onRemove: () => void;
}) {
  return (
    <LayerRow label="Text" onRemove={onRemove}>
      <input
        aria-label="Text layer"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Text"
        className="h-8 w-full rounded-md border border-line bg-neutral-950/70 px-2.5 text-sm text-neutral-100 placeholder:text-faint outline-none focus:border-brand-600/60"
      />
    </LayerRow>
  );
}
