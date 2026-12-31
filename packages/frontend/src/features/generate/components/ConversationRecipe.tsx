import { FlatLayers, TagLocks } from "./LayerFrame";
import { useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronLeft, ChevronRight, Lock, LockOpen } from "lucide-react";
import { lockable, sections, tagKey, type Section } from "../lib/conversationLocks";
import type { InspectorPart } from "./PositiveLayers";
import { Button, Picker } from "@/components/ui";
import { FoldChevron } from "@/components/ui/Disclosure";
import { ImageFrame } from "./ImageFrame";
import { cn } from "@/lib/cn";
import type { GenerateForm } from "../lib/generateForm";
import type { ComfyModels, Generator } from "../lib/generate";
import { runBarOf } from "../lib/generatorRunBar";
import { promptTerms } from "../lib/prompt/promptOutline";
import { SAMPLING_KEYS } from "../lib/generatorSetup";
import { useModelBook, usePickCheckpoint } from "../hooks/useModelBook";
import { clipSkipLabel, clipSkips, samplerLabel } from "../lib/sampling";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { FieldLabel } from "@/components/ui/FieldLabel";
import { BatchName } from "./fields";
import { ConversationQuick, type ImageSeed } from "./ConversationQuick";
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
  image, imageId, thumb, imageSeed, portrait, number, index, count, select, size: imageSize, locks, toggle, layers, form, setForm, gen, models, autoName, defaultPerRequest, brief, alone,
}: RecipeProps & { /** Shown by itself, not beside the chat. */ alone: boolean; brief?: ReactNode; imageSeed?: ImageSeed; portrait?: boolean; count: number; select: (index: number) => void; size: string; number: number; index: number; image: string; imageId?: string; thumb?: string; locks: string[]; toggle: (key: string) => void }) {
  const panel = useRef<HTMLElement>(null);
  const [imageOpen, setImageOpen] = useState(true);
  const [larger, setLarger] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const locked = new Set(locks.filter(k => k.startsWith("tag:")));
  const [tab, setTab] = useState<Section>("Prompt");
  const bar = runBarOf(gen);
  const patch = (change: Partial<GenerateForm>) => setForm(f => ({ ...f, ...change }));
  const pickCheckpoint = usePickCheckpoint(gen, setForm);
  const start = useModelBook(gen, form.checkpoint).sampling;
  const sample = { ...gen?.sampling, ...form.sampling };
  const sampling = (key: keyof typeof sample, value: number | string | undefined) => {
    const next: Record<string, unknown> = { ...form.sampling, [key]: value };
    // Undefined: back to the checkpoint's default, or the workflow's own.
    if (value === undefined && start[key] !== undefined) next[key] = start[key];
    else if (value === undefined) delete next[key];
    patch({ sampling: next as GenerateForm["sampling"] });
  };
  const checkpoint = bar.checkpoint ? form.checkpoint : gen?.fixed.checkpoint;
  // Checkpoint, counts, size, steps, CFG and seed: the quick settings
  // above, always in view.
  const controls = (
    <div className="grid grid-cols-2 items-end gap-x-3 gap-y-2.5 text-xs">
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
        {gen?.sampling.clip_skip != null && (
          <div className="min-w-0">
            <FieldLabel>Clip skip</FieldLabel>
            <Picker aria-label="Clip skip" className="w-full" value={`${sample.clip_skip}`} onChange={v => sampling("clip_skip", v === "0" && !start.clip_skip ? undefined : Number(v))}
              options={clipSkips(gen.sampling.clip_skip, sample.clip_skip).map(n => ({ value: `${n}`, label: clipSkipLabel(n) }))} />
          </div>
        )}
      </> : <p className="col-span-2 text-muted">Sampling is set by this workflow.</p>}
      <div className="col-span-2 min-w-0">
        <BatchName auto={autoName} custom={form.name} onChange={name => patch({ name })} />
      </div>
    </div>
  );
  const tags = promptTerms(form.prompt).filter(t => t.kind !== "noise").map(t => tagKey(t.name));
  const extraCount = form.blocks.filter(b => b.kind === "text" || b.kind === "preset").length;
  const nameOf = useModelName();
  const styles = form.loras.filter(l => !l.off).map(l => nameOf("lora", l.name));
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
    Settings: [sample.sampler && samplerLabel(sample.sampler), sample.scheduler?.replace(/_/g, " "), sample.clip_skip && `clip skip ${sample.clip_skip}`].filter(Boolean).join(" · ") || form.name || autoName,
    Extras: extraCount ? extraCount + " added" : "",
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
  const actions = (at: Section) => <>
          {at === "Prompt" && selecting && locked.size > 0 && (
            <Button size="sm" variant="ghost" onClick={() => locked.forEach(toggle)}>Unlock all</Button>
          )}
          {at === "Prompt" && (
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
          {at === "Settings" && bar.sampling && SAMPLING_KEYS.some(k => form.sampling[k] !== start[k]) && (
            <Button size="sm" variant="ghost" onClick={() => patch({ sampling: { ...start } })}>Reset sampling</Button>
          )}
          {lockable.includes(at) && lock(at)}
  </>;
  return (
    <aside ref={panel} aria-label="Generation recipe"
      className={cn("relative min-h-0 min-w-0 shrink-0 overflow-y-auto border-line px-4 text-sm",
        alone ? "flex-1" : "w-[38%] min-w-80 scroll-pt-32 overscroll-contain border-l")}>
      <div>
        {image && <>
        <div className="flex shrink-0 items-center justify-between py-2">
          <h2 className="font-semibold">
            <button type="button" className="flex items-center gap-1.5 rounded py-1 hover:text-brand-300"
              aria-expanded={imageOpen} onClick={() => setImageOpen(open => !open)}>
              <FoldChevron open={imageOpen} size={15} className="text-muted" />
              Active image #{number}
            </button>
          </h2>
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted">{imageSize}</span>
            <Button size="iconSm" variant="ghost" aria-label="Previous image" disabled={index <= 0} onClick={() => select(index - 1)}><ChevronLeft size={16} /></Button>
            <Button size="iconSm" variant="ghost" aria-label="Next image" disabled={index >= count - 1} onClick={() => select(index + 1)}><ChevronRight size={16} /></Button>
          </div>
        </div>
        {imageOpen && <button aria-label="Enlarge active image" onClick={() => setLarger(true)}
          className={cn("block w-full cursor-zoom-in overflow-hidden rounded-xl bg-surface", !alone && "min-h-24",
            portrait ? "h-[48dvh]" : "h-[32dvh]")}>
          <img className="h-full w-full object-contain" src={image} alt="Active output" />
        </button>}
        {larger && imageId && <ImageFrame label="Active image, larger" images={[{ id: imageId, text: `#${number}`, known: thumb }]} onClose={() => setLarger(false)}
          step={{ previous: index > 0 ? () => select(index - 1) : undefined, next: index < count - 1 ? () => select(index + 1) : undefined }} />}
        </>}
      </div>
      {brief && <div className="mt-3">{brief}</div>}
      <div className={cn("my-3 divide-y divide-line/60 rounded-xl border border-line/70 bg-surface", !alone && "sticky top-0 z-10")}>
        <ConversationQuick
          checkpoint={{ value: checkpoint ?? null, options: bar.checkpoint ? models?.checkpoints ?? [] : undefined,
            onChange: pickCheckpoint, bases: gen?.bases, prompt: form.prompt, workflow: form.workflow }}
          count={{ label: bar.batchSize ? "Images" : "Runs", value: form.count, onChange: count => patch({ count }) }}
          perRequest={bar.batchSize ? { value: form.perRequest ?? defaultPerRequest, onChange: perRequest => patch({ perRequest }) } : undefined}
          size={bar.size ? { value: { width: form.width, height: form.height }, onChange: ({ width, height }) => patch({ width, height }) }
            : { fixed: gen?.fixed.size }}
          steps={bar.sampling && gen?.sampling.steps != null && sample.steps != null ? { value: sample.steps, workflow: start.steps ?? gen.sampling.steps } : undefined}
          cfg={bar.sampling && gen?.sampling.cfg != null && sample.cfg != null ? { value: sample.cfg, workflow: start.cfg ?? gen.sampling.cfg } : undefined}
          onSampling={sampling}
          seed={form.seed} onSeed={seed => patch({ seed })} imageSeed={imageSeed} />
        <div className="grid grid-cols-3">
          {sections.map((s, i) => (
            <button key={s} aria-pressed={tab === s} onClick={() => {
              if (tab === s) return;
              const el = panel.current;
              // Keep the preview where it is unless the editor has scrolled past its start.
              if (el) el.scrollTop = Math.min(el.scrollTop, el.firstElementChild?.clientHeight ?? 0);
              setSelecting(false);
              setTab(s);
            }}
                className={cn("min-w-0 px-3 py-1.5 text-left text-xs transition-colors hover:bg-raised/40", i % 3 && "border-l border-line/60", i >= 3 && "border-t border-line/60",
                  tab === s ? "bg-brand-500/10 text-brand-100 shadow-[inset_0_-2px_0_theme(colors.brand.400)]" : "text-neutral-300")}>
              <span className="flex items-center gap-1 font-medium">{s}{locks.includes(s) && <Lock size={11} />}</span>
              <span className={cn("mt-0.5 block truncate text-2xs", unset[s] ? "text-amber-300" : "text-muted")}>{summaries[s]}</span>
            </button>
          ))}
        </div>
      </div>
      <div key={tab} className="pb-6">
        <div className="mb-2 flex min-h-9 items-center justify-end border-b border-line pb-1">
          <h3 className="sr-only">{tab}</h3>
          {actions(tab)}
        </div>
        <div className="space-y-3">{contents(tab)}</div>
      </div>
    </aside>
  );
}
