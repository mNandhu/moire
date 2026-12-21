import { FlatLayers, TagLocks } from "./LayerFrame";
import { useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Lock, LockOpen } from "lucide-react";
import { lockable, sections, tagKey, type Section } from "./conversationLocks";
import type { InspectorPart } from "./PositiveLayers";
import { Button, Picker } from "@/components/ui";
import { cn } from "@/lib/cn";
import { AddLayer } from "./Layers";
import { insertBlock, type GenerateForm } from "../lib/generateForm";
import type { ComfyModels, Generator } from "../lib/generate";
import { runBarOf } from "../lib/generatorRunBar";
import { MAX_CHARACTERS, PER_REQUEST_MAX } from "../lib/generationLimits";
import { promptTerms } from "../lib/prompt/promptOutline";
import { samplerLabel } from "../lib/sampling";
import { BatchName, CheckpointPicker, FieldLabel, NumberStepper } from "./fields";
import { ConversationQuick } from "./ConversationQuick";
import { Tooltip } from "@/components/ui/Tooltip";
import { useUsualLayers } from "../lib/generate";

export type RecipeProps = {
  layers: (part: InspectorPart) => ReactNode;
  form: GenerateForm;
  setForm: Dispatch<SetStateAction<GenerateForm>>;
  gen?: Generator;
  models?: ComfyModels;
  autoName: string;
  defaultPerRequest: number;
};

export function ConversationRecipe({
  image, portrait, number, count, select, size: imageSize, locks, toggle, layers, form, setForm, gen, models, autoName, defaultPerRequest,
}: RecipeProps & { portrait?: boolean; count: number; select: (index: number) => void; size: string; number: number; image: string; locks: string[]; toggle: (key: string) => void }) {
  const panel = useRef<HTMLElement>(null);
  const [imageOpen, setImageOpen] = useState(true);
  const preview = useRef<HTMLDialogElement>(null);
  const [selecting, setSelecting] = useState(false);
  const locked = new Set(locks.filter(k => k.startsWith("tag:")));
  const [tab, setTab] = useState<Section>("Prompt");
  const bar = runBarOf(gen);
  const patch = (change: Partial<GenerateForm>) => setForm(f => ({ ...f, ...change }));
  const sample = { ...gen?.sampling, ...form.sampling };
  const sampling = (key: keyof typeof sample, value: number | string) =>
    patch({ sampling: { ...form.sampling, [key]: value } });
  const size = bar.size ? `${form.width} × ${form.height}` : gen?.fixed.size;
  const checkpoint = bar.checkpoint ? form.checkpoint : gen?.fixed.checkpoint;
  const controls = (
    <div className="grid grid-cols-2 items-end gap-x-3 gap-y-2.5 text-xs">
      <div className={cn("min-w-0", bar.size && "col-span-2")}>
        {bar.checkpoint ? (
          <CheckpointPicker value={form.checkpoint} options={models?.checkpoints ?? []}
            side="down" onChange={checkpoint => patch({ checkpoint })} />
        ) : <p className="break-words text-muted">Workflow checkpoint · {checkpoint}</p>}
      </div>
      {/* Size, steps, CFG and seed: the quick row above, always in view. */}
      {!bar.size && <p className="min-w-0 text-muted">Workflow size · {size}</p>}
      {bar.sampling ? <>
        {(["sampler", "scheduler"] as const).map(k => gen?.sampling[k] != null && (
          <div key={k} className="min-w-0">
            <FieldLabel>{k === "sampler" ? "Sampler" : "Scheduler"}</FieldLabel>
            <Picker aria-label={k === "sampler" ? "Sampler" : "Scheduler"} className="w-full" searchable={k === "sampler"}
              value={sample[k] ?? ""} onChange={v => sampling(k, v)}
              options={[...new Set([sample[k], ...(models?.[k === "sampler" ? "samplers" : "schedulers"] ?? [])])]
                .filter((v): v is string => !!v)
                .map(v => ({ value: v, label: k === "sampler" ? samplerLabel(v) : v.replace(/_/g, " ") }))} />
          </div>
        ))}
      </> : <p className="col-span-2 text-muted">Sampling is set by this workflow.</p>}
      <NumberStepper label={bar.batchSize ? "Images" : "Runs"} value={form.count} min={1} max={500} step={1} onChange={count => patch({ count })} />
      {bar.batchSize && <NumberStepper label="Per request" value={form.perRequest ?? defaultPerRequest} min={1} max={PER_REQUEST_MAX} step={1} onChange={perRequest => patch({ perRequest })} />}
      <div className={cn("min-w-0", bar.batchSize && "col-span-2")}>
        <BatchName auto={autoName} custom={form.name} onChange={name => patch({ name })} />
      </div>
    </div>
  );
  const tags = promptTerms(form.prompt).filter(t => t.kind !== "noise").map(t => tagKey(t.name));
  const extraCount = form.blocks.filter(b => "id" in b).length;
  const styles = form.loras.filter(l => !l.off).map(l => l.name.split("/").pop()?.replace(/\.safetensors$/, ""));
  const noNegative = !form.negativePreset && !form.negative.trim();
  // Asked for only while a layer it fills is empty.
  const usual = useUsualLayers(checkpoint ?? null, noNegative || !form.prefix).data;
  const fill = tab === "Negative" && noNegative && usual?.negative
    ? { text: [usual.negative.preset?.text, usual.negative.text].filter(Boolean).join(", "),
        run: () => usual.negative && patch({ negativePreset: usual.negative.preset, negative: usual.negative.text }) }
    : tab === "Style" && !form.prefix && usual?.prefix
      ? { text: usual.prefix.text, run: () => patch({ prefix: usual.prefix }) }
      : null;
  // An empty prefix or negative costs quality: said, never filled unasked.
  const unset: Partial<Record<Section, boolean>> = { Style: !form.prefix, Negative: noNegative };
  const summaries = {
    Prompt: tags.length ? tags.length + " · " + tags.join(", ") : "No tags",
    Characters: form.characters.map(tagKey).join(", ") || "Add character",
    Style: [form.prefix ? "Prefix" : "No prefix", ...styles].join(" · "),
    Negative: [form.negativePreset?.text, form.negative].filter(Boolean).join(", ") || "Not set",
    // Size, steps, CFG and seed are in the quick row: not said twice.
    Settings: [checkpoint?.split(/[\\/]/).pop()?.replace(/\.safetensors$/, ""), sample.sampler && samplerLabel(sample.sampler)].filter(Boolean).join(" · ") || "Checkpoint & sampler",
    Extras: extraCount ? extraCount + " added · Preview" : "Layers & preview",
  };
  const lock = (key: string) => {
    const held = locks.includes(key);
    const Icon = held ? Lock : LockOpen;
    const label = (held ? "Unlock " : "Lock ") + key.replace(/^tag:/, "");
    return <button className={cn("rounded-md p-2 hover:bg-raised", held ? "text-brand-300" : "text-muted")}
      aria-label={label} aria-pressed={held} onClick={() => toggle(key)}><Icon size={14} /></button>;
  };
  const contents = (section: Section) => section === "Settings" ? controls : (
    <FlatLayers.Provider value>
      <TagLocks.Provider value={section === "Prompt" ? { selecting, locked, toggle } : null}>
        {layers(section)}
      </TagLocks.Provider>
    </FlatLayers.Provider>
  );
  return (
    <aside ref={panel} aria-label="Generation recipe"
      className="relative min-h-0 min-w-0 shrink-0 scroll-pt-32 overflow-y-auto border-line px-4 text-sm max-md:max-h-[80dvh] md:w-[38%] md:min-w-80 md:overscroll-contain md:border-l">
      <div>
        {image && <>
        <div className="flex shrink-0 items-center justify-between py-2">
          <h2 className="font-semibold">
            <button type="button" className="flex items-center gap-1.5 rounded py-1 hover:text-brand-300"
              aria-expanded={imageOpen} onClick={() => setImageOpen(open => !open)}>
              <ChevronDown size={15} className={cn("text-muted", !imageOpen && "-rotate-90")} />
              Active image #{number}
            </button>
          </h2>
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted">{imageSize}</span>
            <Button size="iconSm" variant="ghost" aria-label="Previous image" disabled={number === 1} onClick={() => select(number - 2)}><ChevronLeft size={16} /></Button>
            <Button size="iconSm" variant="ghost" aria-label="Next image" disabled={number === count} onClick={() => select(number)}><ChevronRight size={16} /></Button>
          </div>
        </div>
        {imageOpen && <button aria-label="Enlarge active image" onClick={() => preview.current?.showModal()}
          className={cn("block w-full cursor-zoom-in overflow-hidden rounded-xl bg-surface md:min-h-24",
            portrait ? "h-[48dvh]" : "h-[32dvh]")}>
          <img className="h-full w-full object-contain" src={image} alt="Active output" />
        </button>}
        <dialog ref={preview} className="m-auto cursor-zoom-out bg-transparent backdrop:bg-black/85"
          onClick={() => preview.current?.close()} aria-label="Full image">
          <img className="max-h-[92dvh] w-[90vw] object-contain" src={image} alt="Active output enlarged" />
        </dialog>
        </>}
      </div>
      <div className="sticky top-0 z-10 my-3 rounded-xl bg-surface p-1">
        <ConversationQuick
          size={bar.size ? { width: form.width, height: form.height } : undefined}
          onSize={({ width, height }) => patch({ width, height })}
          steps={bar.sampling && gen?.sampling.steps != null ? sample.steps : undefined}
          cfg={bar.sampling && gen?.sampling.cfg != null ? sample.cfg : undefined}
          onSampling={sampling}
          seed={form.seed} onSeed={seed => patch({ seed })} />
        <div className="grid grid-cols-3 gap-1">
          {sections.map(s => (
            <button key={s} aria-pressed={tab === s} onClick={() => {
              if (tab === s) return;
              const el = panel.current;
              // Keep the preview where it is unless the editor has scrolled past its start.
              if (el) el.scrollTop = Math.min(el.scrollTop, el.firstElementChild?.clientHeight ?? 0);
              setSelecting(false);
            setTab(s);
            }}
              className={cn("min-w-0 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-raised",
                tab === s && "bg-brand-500/15 text-brand-100 ring-1 ring-inset ring-brand-500/50")}>
              <span className="flex items-center gap-1 font-medium">{s}{locks.includes(s) && <Lock size={11} />}</span>
              <span className={cn("mt-0.5 block truncate text-2xs", unset[s] ? "text-amber-300" : "text-muted")}>{summaries[s]}</span>
            </button>
          ))}
        </div>
      </div>
      <div key={tab} className="pb-6">
        <div className="mb-2 flex items-center justify-between border-b border-line pb-1">
          <h3 className="mr-auto font-medium">{tab}</h3>
          {tab === "Prompt" && selecting && locked.size > 0 && (
            <Button size="sm" variant="ghost" onClick={() => locked.forEach(toggle)}>Unlock all</Button>
          )}
          {tab === "Prompt" && (
            <Button size="sm" variant="ghost" active={selecting} aria-pressed={selecting}
              onClick={() => setSelecting(!selecting)}>
              {selecting ? "Done" : "Lock tags"}{locked.size > 0 && ` (${locked.size})`}
            </Button>
          )}
          {fill && (
            <Tooltip content={<span className="line-clamp-4 font-mono text-xs">{fill.text}</span>}>
              <Button size="sm" variant="ghost" onClick={fill.run}>Use your usual</Button>
            </Tooltip>
          )}
          {tab === "Extras" && (
            <AddLayer header
              onAdd={kind => patch({ blocks: insertBlock(form.blocks, form.blocks.length, kind) })}
              onCharacter={form.characters.length < MAX_CHARACTERS ? () => setTab("Characters") : undefined}
            />
          )}
          {tab === "Settings" && bar.sampling && Object.keys(form.sampling).length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => patch({ sampling: {} })}>Reset sampling</Button>
          )}
          {lockable.includes(tab) && lock(tab)}
        </div>
        <div className="space-y-3">{contents(tab)}</div>
      </div>
    </aside>
  );
}
