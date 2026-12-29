import { plural } from "@/lib/format";
import { useContext, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { BreakableName } from "./BreakableName";
import { AddLabel, PartHead } from "./ModelParts";
import { FlatLayers, LayerFrame } from "./LayerFrame";
import { Picker, type PickerOption } from "@/components/ui/Picker";
import { cn } from "@/lib/cn";
import {
  LORA_PRESETS_KEY,
  createLoraPreset,
  deleteLoraPreset,
  updateLoraPreset,
  useLoraWords,
  useModelProfiles,
  type LoraPreset,
  type StyleLora,
} from "@/features/generate/lib/generate";
import { basesText, fits, loraBases } from "@/features/generate/lib/baseModels";
import { loraWords, presetsOf, toggleWord, wordsOf } from "@/features/generate/lib/generateForm";
import { toPromptText } from "@/features/tags/lib/tags";
import { PresetDialogShell } from "./PresetDialogShell";
import { EditPreset, PresetPicker } from "./PresetPicker";
import { StrikeList } from "./CharacterBlock";
import { ExpandButton } from "./Layers";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { DownloadSize } from "@/features/civitai/components/parts";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { usePicked } from "@/features/civitai/hooks/usePicked";
import type { VersionInfo } from "@/features/civitai/lib/civitai";
import { Tooltip } from "@/components/ui/Tooltip";
import { NewMark } from "./NewMark";

/** The LoRAs a picked character brings, by stem: sent once, at its strength. */
export type HeldLoras = Map<string, { by: string; strength: number }>;

const DEFAULT_STRENGTH = 0.7;

/** Words already in a comma list, compared loosely. */
function hasWord(text: string, word: string): boolean {
  const w = word.trim().toLowerCase();
  return text.split(",").some((x) => x.trim().toLowerCase() === w);
}

/** Create or edit one LoRA's activation preset, with suggested words. */
export function LoraPresetDialog({
  onClose,
  lora,
  preset,
  initialText,
  onSaved,
}: {
  onClose: () => void;
  lora: string;
  preset: LoraPreset | null;
  initialText: string;
  onSaved: (p: LoraPreset | null) => void;
}) {
  const nameOf = useModelName();
  const [name, setName] = useState(preset?.name ?? "");
  const [text, setText] = useState(preset?.text ?? initialText);
  const [strength, setStrength] = useState(preset?.strength != null ? String(preset.strength) : "");
  const { data: words, isPending: wordsLoading } = useLoraWords(lora);
  const parsed = strength.trim() === "" ? null : Number(strength);
  const badStrength = parsed !== null && (!Number.isFinite(parsed) || parsed < -2 || parsed > 2);
  const offer = (words ?? []).filter((w) => !hasWord(text, toPromptText([w.word])));
  return (
    <PresetDialogShell
      title={
        <span className="flex items-baseline gap-2.5">
          {preset ? "Edit preset" : "New preset"}
          <span className="truncate font-mono text-xs font-normal text-muted">{nameOf("lora", lora)}</span>
        </span>
      }
      editing={!!preset}
      name={name}
      onName={setName}
      canSave={!badStrength}
      queryKey={LORA_PRESETS_KEY}
      save={() => {
        const body = { name, text, strength: parsed };
        return preset ? updateLoraPreset(preset._id, body) : createLoraPreset({ lora, ...body });
      }}
      remove={() => deleteLoraPreset(preset!._id)}
      onClose={onClose}
      onSaved={onSaved}
    >
        <textarea
          aria-label="Activation words"
          placeholder="Activation words"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          className="w-full resize-y rounded-lg border border-neutral-800 bg-neutral-950/70 px-3 py-2 font-mono text-xs text-neutral-100 outline-none placeholder:text-faint focus:border-brand-600/60"
        />
        <label
          className="flex items-center gap-2.5 text-xs text-muted"
        >
          Default strength
          <input
            type="number"
            step={0.05}
            min={-2}
            max={2}
            value={strength}
            placeholder="Not set"
            onChange={(e) => setStrength(e.target.value)}
            className={cn(
              "no-spin w-20 rounded-md border bg-raised px-2 py-1 text-center tabular-nums text-xs text-neutral-100 placeholder:text-faint",
              badStrength ? "border-red-700" : "border-line",
            )}
          />
        </label>
        {wordsLoading && (
          // The words are read from the LoRA file and the library: a moment.
          <div aria-busy="true" aria-label="Loading suggestions">
            <div className="mb-1.5 text-xs font-medium text-muted">Suggested</div>
            <div className="flex flex-wrap gap-1.5">
              {[64, 92, 52, 80].map((w) => (
                <span key={w} style={{ width: w }} className="h-6 animate-pulse rounded-full border border-line bg-raised" />
              ))}
            </div>
          </div>
        )}
        {offer.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted">Suggested</div>
            <div className="flex flex-wrap gap-1.5">
              {offer.map((w) => (
                <button
                  key={w.word}
                  type="button"
                  onClick={() => setText((t) => (t.trim() ? `${t.trim().replace(/,$/, "")}, ` : "") + toPromptText([w.word]))}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-raised px-2.5 py-0.5 text-sm text-neutral-200 hover:border-brand-500 hover:text-white"
                >
                  <Plus size={12} />
                  {w.word}
                  <span className="text-2xs text-faint">
                    {[w.sources.includes("civitai") ? "CivitAI" : null, w.sources.includes("file") ? "file" : null, w.prompts ? `library ${w.prompts}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
    </PresetDialogShell>
  );
}

/** One style LoRA: on or off (a click on its name, as a character's), its preset, the words it adds, its strength. */
function LoraRow({
  lora,
  onChange,
  onRemove,
  presets,
  invalid,
  misfit,
  picked,
  held,
}: {
  lora: StyleLora;
  onChange: (l: StyleLora) => void;
  onRemove: () => void;
  presets: readonly LoraPreset[] | undefined;
  invalid: boolean;
  /** What it is for, when not this checkpoint's base model. */
  misfit: string | null;
  /** On CivitAI and not installed: what it is. */
  picked?: VersionInfo | null;
  /** A character brings it too, and its strength is the one sent. */
  held?: { by: string; strength: number };
}) {
  const shown = useModelName()("lora", lora.name);
  // Edit holds the preset it opened on: the list refetching without it
  // must not turn the dialog into a New one.
  const [dialog, setDialog] = useState<{ edit: LoraPreset } | "new" | null>(null);
  const mine = presetsOf(lora.name, presets);
  const current = lora.preset ? (mine.find((p) => p._id === lora.preset!.id) ?? null) : null;
  const words = loraWords(lora, presets);
  const all = wordsOf(lora, presets);
  const pick = (p: LoraPreset) =>
    onChange({ ...lora, struck: undefined, preset: { id: p._id, text: p.text }, strength: p.strength ?? lora.strength });
  const on = !lora.off;
  // Off, it stays as set but isn't sent: dimmed, still editable.
  const dim = cn("transition-opacity", !on && "opacity-40");
  const name = (
    <div className="flex w-40 min-w-20 flex-col [@container_(max-width:35.9rem)]:w-auto [@container_(max-width:35.9rem)]:flex-1">
      <Tooltip content={invalid ? "Not installed in ComfyUI" : on ? undefined : "Off for this batch"} bubble className="min-w-0">
        <button type="button" role="switch" aria-checked={on} aria-label={`Use ${shown}`} onClick={() => onChange({ ...lora, off: on ? true : undefined })}
          className={cn("-ml-1 max-w-full rounded-md px-1 py-0.5 text-left font-mono [overflow-wrap:anywhere] text-xs hover:bg-line/60 [@media(pointer:coarse)]:min-h-10",
            on ? "underline decoration-faint decoration-dotted underline-offset-4 hover:decoration-current" : "line-through", !on ? "text-faint" : invalid ? "text-red-300" : "text-neutral-100")}>
          <BreakableName name={shown} />
        </button>
      </Tooltip>
      {picked?.size && <DownloadSize bytes={picked.size} className="text-xs text-muted" />}
      {misfit && <span className="text-xs text-amber-300">{misfit}</span>}
      {held && <span className="text-xs text-amber-300">Sent once, at {held.by}'s {held.strength}</span>}
    </div>
  );
  return (
    <div className="flex items-center gap-2.5 border-t border-line py-1.5 first:border-t-0 flex-wrap gap-y-1.5">
      {picked?.thumb && <img src={picked.thumb} alt="" referrerPolicy="no-referrer" className={cn("h-11 w-8 shrink-0 rounded object-cover", dim)} />}
      {/* In a narrow place (a phone, the column) the preset and the strength go on a second line, under the name. */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 [@container_(max-width:35.9rem)]:contents">
      {name}
      {/* The preset and its Edit side by side, the words it adds after. */}
      <span aria-hidden className="order-1 basis-full [@container_(min-width:36rem)]:hidden" />
      <div className={cn("flex w-48 min-w-24 items-center gap-1 [@container_(max-width:35.9rem)]:order-1 [@container_(max-width:35.9rem)]:w-auto [@container_(max-width:35.9rem)]:min-w-0 [@container_(max-width:35.9rem)]:flex-1", dim)}>
        <div className="min-w-0">
          <PresetPicker
            plain
            aria-label={`${shown} preset`}
            presets={mine}
            loaded={!!presets}
            value={lora.preset?.id}
            onPick={(p) => (p ? pick(p) : onChange({ ...lora, struck: undefined, preset: null }))}
            onNew={() => setDialog("new")}
            placeholder={mine.length ? "No preset" : "No preset yet"}
            noneLabel="No preset"
            noneDetail="LoRA only"
            showText
            portal
          />
        </div>
        {/* New is in the picker; Edit only once one is picked. */}
        {current && <EditPreset of={`${shown} preset`} onClick={() => setDialog({ edit: current })} />}
      </div>
      <span className="min-w-0 flex-1 [@container_(max-width:35.9rem)]:hidden" />
      {!held && <input
        type="range"
        min={0}
        max={2}
        step={0.05}
        value={Math.min(Math.max(lora.strength, 0), 2)}
        onChange={(e) => onChange({ ...lora, strength: Number(e.target.value) })}
        aria-label={`${shown} strength`}
        className={cn("w-24 min-w-10 accent-brand-500 [@container_(max-width:35.9rem)]:hidden", dim)}
      />}
      {!held && <div className={cn("shrink-0 [@container_(max-width:35.9rem)]:order-1", dim)}>
        <NumberStepper
          label={`${shown} strength value`}
          value={lora.strength}
          onChange={(n) => onChange({ ...lora, strength: n })}
          step={0.05}
          min={-2}
          max={2}
          small
          hideLabel
        />
      </div>}
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${shown}`}
        className="shrink-0 rounded p-1 text-muted hover:bg-line hover:text-neutral-100 [@media(pointer:coarse)]:p-3"
      >
        <X size={14} />
      </button>
      {/* All of them, on a line of their own: which to leave out is up to the scene. */}
      {all.length > 0 && (
        <div className={cn("order-2 basis-full pb-1", dim)}>
          <StrikeList wrap tags={all} struck={(w) => !!lora.struck?.includes(w)} onToggle={(w) => onChange(toggleWord(lora, w))} />
        </div>
      )}
      {dialog && (
        <LoraPresetDialog
          onClose={() => setDialog(null)}
          lora={lora.name}
          preset={dialog === "new" ? null : dialog.edit}
          initialText={dialog === "new" ? words : ""}
          onSaved={(p) => {
            if (p) pick(p);
            else if (dialog !== "new") onChange({ ...lora, struck: undefined, preset: null });
          }}
        />
      )}
    </div>
  );
}

/**
 * The Style layer: the style LoRAs, each with an activation preset (the words
 * it wants in the prompt, added where this layer sits) and a strength. Folds
 * to one line, but in the column, which is there to show them.
 */
export function StyleLayer({
  value,
  onChange,
  installed,
  base,
  usage,
  invalid,
  presets,
  column,
  held,
}: {
  held?: HeldLoras;
  value: StyleLora[];
  onChange: (v: StyleLora[]) => void;
  installed: readonly string[];
  /** The checkpoint's base model. */
  base: string | null;
  /** Library use per stem, to rank the picker. */
  usage: ReadonlyMap<string, number>;
  /** LoRA names ComfyUI rejected. */
  invalid: ReadonlySet<string>;
  presets: readonly LoraPreset[] | undefined;
  /** In the column of its own, not a row of the sheet. */
  column?: boolean;
}) {
  const flat = useContext(FlatLayers);
  const { data: profiles } = useModelProfiles();
  const [open, setOpen] = useState(true);
  const nameOf = useModelName();
  const picked = usePicked(value.map((l) => l.name), installed);
  const news = useMemo(() => new Set(profiles?.loras?.filter((l) => l.new).map((l) => l.stem)), [profiles]);
  const opts: PickerOption[] = useMemo(() => {
    const taken = new Set(value.map((l) => l.name));
    return installed
      .filter((n) => !taken.has(n))
      .map((n) => ({
        value: n,
        label: nameOf("lora", n),
        keywords: n,
        detail: n.includes("/") ? n : undefined,
        hint: news.has(stemOf(n)) ? <NewMark /> : usage.get(stemOf(n)) ? usage.get(stemOf(n))!.toLocaleString() : undefined,
      }))
      .map((o): PickerOption => {
        const forBases = loraBases(o.value, profiles);
        const named = forBases.length ? { detail: o.detail ?? basesText(forBases), keywords: `${o.keywords} ${forBases.join(" ")}` } : {};
        return fits(forBases, base, profiles) ? { ...o, ...named } : { ...o, ...named, dim: true, group: "Other base models" };
      })
      .sort((a, b) => Number(!!a.dim) - Number(!!b.dim) || Number(news.has(stemOf(b.value))) - Number(news.has(stemOf(a.value))) || (usage.get(stemOf(b.value)) ?? 0) - (usage.get(stemOf(a.value)) ?? 0));
  }, [installed, usage, value, base, profiles, news, nameOf]);
  const misfit = (name: string) => {
    const forBases = loraBases(name, profiles);
    return fits(forBases, base, profiles) ? null : `For ${basesText(forBases)}`;
  };
  const add = (name: string) => {
    const p = presetsOf(name, presets)[0];
    onChange([
      ...value,
      { name, strength: p?.strength ?? DEFAULT_STRENGTH, preset: p ? { id: p._id, text: p.text } : null },
    ]);
    setOpen(true);
  };
  const summary = value
    .map((l) => {
      const p = l.preset ? presetsOf(l.name, presets).find((x) => x._id === l.preset!.id) : null;
      return l.off ? `${nameOf("lora", l.name)} off` : `${nameOf("lora", l.name)} ${l.strength}${p ? ` ${p.name}` : ""}`;
    })
    .join(" · ");
  const adder = (
    <Picker
      aria-label="Add LoRA"
      value=""
      options={opts}
      onChange={add}
      searchable
      align={column ? "left" : "right"}
      portal
      trigger={() => <AddLabel>LoRA</AddLabel>}
    />
  );
  return (
    <LayerFrame>
      {column ? (
        <PartHead label="LoRAs" part="loras" column count={value.length}>{adder}</PartHead>
      ) : (
        <div className="flex min-h-[2.25rem] items-center gap-3">
          {!flat && <span className="w-[4.5rem] shrink-0 text-xs font-medium text-muted">LoRAs</span>}
          <span className="min-w-0 flex-1 truncate text-sm text-neutral-200">
            {open || !value.length ? (
              <span className="text-xs text-muted">{value.length ? plural(value.length, "LoRA") : "None"}</span>
            ) : (
              summary
            )}
          </span>
          {adder}
          {!flat && value.length > 0 && <ExpandButton open={open} onToggle={() => setOpen((v) => !v)} />}
        </div>
      )}
      {(open || column) && value.length > 0 && (
        <div className={cn("[container-type:inline-size]", !column && "mt-1.5 border-t border-line pt-0.5")}>
          {value.map((l, i) => (
            <LoraRow
              key={l.name}
              lora={l}
              presets={presets}
              invalid={invalid.has(l.name)}
              misfit={misfit(l.name)}
              picked={picked.get(l.name)}
              held={held?.get(stemOf(l.name))}
              onChange={(next) => onChange(value.map((x, j) => (j === i ? next : x)))}
              onRemove={() => onChange(value.filter((_, j) => j !== i))}
            />
          ))}
        </div>
      )}
    </LayerFrame>
  );
}
