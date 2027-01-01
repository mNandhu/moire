import { AppliedEditContext, type AppliedEdit } from "../lib/appliedEdit";
import { useEffect, useMemo, useRef, useState } from "react";
import { DescribeBox } from "@/features/generate/components/DescribeBox";
import { Link } from "react-router-dom";
import { BookA, Eraser, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { Badge, Button, Tooltip } from "@/components/ui";
import { CharacterLayer } from "./CharacterBlock";
import { CharacterGuesses } from "./CharacterGuesses";
import { AroundStrip } from "./AroundStrip";
import { StyleLayer, type HeldLoras } from "./StyleLayer";
import { PromptChangeButton } from "./PromptChanges";
import { PromptRepeats } from "./PromptRepeats";
import { promptTerms } from "../lib/prompt/promptOutline";
import { PromptInput, type PromptFlash } from "./PromptInput";
import { LayerRow, PresetControl, TextLayer } from "./Layers";
import { LayerFrame, NarrowLayers } from "./LayerFrame";
import { AddLabel, EmbeddingsPart, PartHead } from "./ModelParts";
import { NegativePrompt, WELL } from "./NegativePrompt";
import { PromptBoard, type BoardLayer } from "./PromptBoard";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import { presetText, removeBlock, toggleLoraOff, updateBlock, type GenerateForm } from "@/features/generate/lib/generateForm";
import { setCharacters, setOutfitPick, takeGuess, toggleIdentityOff } from "@/features/generate/lib/composerEdits";
import { prefixRepeats } from "@/features/generate/lib/prompt/promptRepeats";
import { sentTags } from "@/features/generate/lib/promptBoard";
import { cleanPrompt, cleanupWords } from "@/features/generate/lib/prompt/promptCleanup";
import { aliasSwapWords, swapAliases } from "@/features/generate/lib/prompt/promptAliases";
import type { TagPlaces } from "@/features/generate/lib/queries";
import { cn } from "@/lib/cn";
import type { ComfyModels, Generator, LoraPreset, NodeError, Preset } from "@/features/generate/lib/generate";
import type { RunBar } from "@/features/generate/lib/generatorRunBar";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import type { Section } from "../lib/conversationLocks";

const NO_STRINGS: string[] = [];
/** A part of the prompt shown on its own: a Conversation recipe tab but
 * Settings. */
export type InspectorPart = Exclude<Section, "Settings">;

/** The models a prompt is made with: its style LoRAs and its embeddings, in
 * the column of their own or as rows of the sheet. */
export function ModelLayers({ form, setForm, bar, models, base, usage, rejectedLoras, loraPresets, presets, setupLink, column, held }: {
  held?: HeldLoras;
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  bar: RunBar;
  models: ComfyModels | undefined;
  /** The checkpoint's base model, for the LoRAs that work with it. */
  base: string | null;
  usage: Map<string, number>;
  rejectedLoras: Set<string>;
  loraPresets: LoraPreset[] | undefined;
  presets: Preset[] | undefined;
  setupLink: { text: string; to: string } | undefined;
  column?: boolean;
}) {
  return (
    <>
      {bar.loras ? (
        <StyleLayer
          held={held}
          column={column}
          value={form.loras}
          onChange={(loras) => setForm((f) => ({ ...f, loras }))}
          installed={models?.loras ?? NO_STRINGS}
          base={base}
          usage={usage}
          invalid={rejectedLoras}
          presets={loraPresets}
        />
      ) : (
        <LayerRow label="LoRAs" part="loras">
          <Tooltip content={<NoLoras setupLink={setupLink} />}>
            <span tabIndex={0} className="rounded-md"><Badge>Off for this workflow</Badge></span>
          </Tooltip>
        </LayerRow>
      )}
      <EmbeddingsPart form={form} setForm={setForm} presets={presets} installed={models?.embeddings ?? NO_STRINGS} column={column} />
    </>
  );
}

function NoLoras({ setupLink }: { setupLink: { text: string; to: string } | undefined }) {
  return (
    <div className="space-y-1.5">
      <p>This workflow has no place for Moiré's LoRAs, so style and character LoRAs are off.</p>
      {setupLink && (
        <Link to={setupLink.to} className="text-brand-300 hover:text-brand-200">
          Map a LoRA insertion point in its setup
        </Link>
      )}
    </div>
  );
}

/** The prompt's layers in order, then the Negative: rows of Manual's sheet,
 * or one `part` of them in Conversation. */
export function PositiveLayers({
  part,
  columns,
  styleRow,
  modelLayers,
  form,
  setForm,
  gen,
  bar,
  presets,
  models,
  base,
  pool,
  rejected,
  rejectedLoras,
  promptEditor,
  onFlash,
  boardLayers,
  boardGlow,
  setupLink,
  addingCharacter,
  setAddingCharacter,
}: {
  part?: InspectorPart;
  /** The prompt in a column of its own, all that goes with it in one before
   * it: what ends each. With `settings`, those have one after it and the
   * board runs under both. */
  columns?: { around: React.ReactNode; prompt: React.ReactNode; settings: React.ReactNode; folded: boolean; onFold: (folded: boolean) => void };
  /** What the draft's style is, over the layers it sets. */
  styleRow: React.ReactNode;
  /** The LoRAs and embeddings; null where they have a column of their own. */
  modelLayers: React.ReactNode;
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  gen: Generator | undefined;
  bar: RunBar;
  presets: Preset[] | undefined;
  models: ComfyModels | undefined;
  base: string | null;
  pool: readonly TagSuggestion[];
  rejected: NodeError[] | null;
  rejectedLoras: Set<string>;
  promptEditor: React.ReactNode;
  onFlash: (flash: PromptFlash) => void;
  boardLayers: BoardLayer[];
  boardGlow: number | null;
  setupLink: { text: string; to: string } | undefined;
  /** Another character was asked for: the Character
   * layer shows a row with its picker open. */
  addingCharacter: boolean;
  setAddingCharacter: (adding: boolean) => void;
}) {
  const foldButton = useRef<HTMLButtonElement>(null);
  const [applied, setApplied] = useState<AppliedEdit | null>(null);
  useEffect(() => {
    if (!applied) return;
    const timer = setTimeout(() => setApplied(null), 2400);
    return () => clearTimeout(timer);
  }, [applied]);
  const set = <K extends keyof GenerateForm>(k: K, v: GenerateForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  // The board's read of the tags, for both below: one request.
  const [places, setPlaces] = useState<TagPlaces["names"]>();
  // Repeated tags (an alias beside its tag is one, and so is what another layer
  // sends) and stray commas, taken out in one click (Ctrl+Z brings them back).
  // The layers are new every render: read again when what they send changes.
  const sent = sentTags(boardLayers, places);
  const sentKey = JSON.stringify([...sent]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cleanup = useMemo(() => cleanPrompt(form.prompt, places, sent), [form.prompt, places, sentKey]);
  const cleanupTitle = cleanupWords(cleanup, cleanup.text !== form.prompt);
  // Danbooru aliases written in the Prompt, each swapped for its tag.
  const aliases = useMemo(() => swapAliases(form.prompt, places), [form.prompt, places]);
  const aliasTitle = aliasSwapWords(aliases);
  const sections: Record<GenerateForm["blocks"][number]["kind"], InspectorPart> = {
    character: "Characters", prompt: "Prompt", style: "Style", prefix: "Style",
    embedding: "Extras", preset: "Extras", text: "Extras",
  };
  const blocks = (only?: "prompt" | "around") => (
    <div className={cn("flex flex-col", only === "around" ? "part-sections contents [&>*:first-child]:rounded-tl-2xl [&>*:first-child]:border-t-0" : !part && "divide-y divide-line", only === "prompt" && "grow [&>div]:flex [&>div]:grow [&>div]:flex-col")} aria-label={only === "around" ? "Around the prompt" : "Positive prompt"}>
      {!part && only !== "prompt" && <div>{styleRow}</div>}
      {form.blocks.map((blk) => blk.kind === "embedding" || (only && (blk.kind === "prompt") !== (only === "prompt")) || (part ? sections[blk.kind] !== part : blk.kind === "style") ? null : (
        <div key={"id" in blk ? blk.id : blk.kind}>
          {blk.kind === "prefix" ? (
            <LayerRow
              label="Prefix"
              part="prefix"
              footer={
                <PromptRepeats
                  repeats={prefixRepeats(presetText(form.prefix, presets), form.prompt)}
                  prompt={form.prompt}
                  onPrompt={(v) => set("prompt", v)}
                />
              }
            >
              <PresetControl kind="positive" value={form.prefix} onChange={(v) => set("prefix", v)} presets={presets} label="Prefix preset" />
            </LayerRow>
          ) : blk.kind === "character" ? (
            <>
            {only && (
              <div className="px-4 pt-2 [&+*]:pt-0">
                <PartHead label={form.characters.length > 1 ? "Characters" : "Character"} part="character" column>
                  {form.characters.length > 0 && form.characters.length < MAX_CHARACTERS && !addingCharacter && (
                    <button type="button" aria-label="Add character" onClick={() => setAddingCharacter(true)}><AddLabel>Character</AddLabel></button>
                  )}
                </PartHead>
              </div>
            )}
            <CharacterLayer
              flat={part === "Characters"}
              value={form.characters}
              onChange={(tags) => setForm((f) => setCharacters(f, tags))}
              outfits={form.outfits}
              onOutfit={(tag, pick) => setForm((f) => setOutfitPick(f, tag, pick))}
              identityOff={form.identityOff}
              onIdentityOff={(character, tag) => setForm((f) => toggleIdentityOff(f, character, tag))}
              base={base}
              loraOff={form.loraOff}
              loraBlocked={bar.loras ? undefined : <NoLoras setupLink={setupLink} />}
              onLoraOff={(character) => setForm((f) => toggleLoraOff(f, character))}
              prompt={form.prompt}
              onPrompt={(v) => set("prompt", v)}
              adding={addingCharacter}
              onAdded={() => setAddingCharacter(false)}
              installedLoras={models?.loras ?? NO_STRINGS}
              rejectedLoras={rejectedLoras}
            />
            {!part && !only && form.characters.length > 0 && form.characters.length < MAX_CHARACTERS && !addingCharacter && (
              <button type="button" onClick={() => setAddingCharacter(true)}
                className="mb-2 ml-3 inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-line hover:text-neutral-100 sm:ml-[5.75rem]">
                <Plus size={13} /> Add character
              </button>
            )}
            <div className={cn(!part && "px-4 [&>ul]:mb-3")}>
              <CharacterGuesses prompt={form.prompt} picked={form.characters} onTake={(g) => setForm((f) => takeGuess(f, g))} />
            </div>
            </>
          ) : blk.kind === "prompt" && part ? (
            <>
              <div className="mt-3 [&_textarea]:block [&_textarea]:min-h-[2lh] [&_textarea]:max-h-[10lh] [&_textarea]:[field-sizing:content]">
                {promptEditor}
              </div>
              <PromptBoard prompt={form.prompt} onPrompt={v => set("prompt", v)} layers={boardLayers} pool={pool} />
            </>
          ) : blk.kind === "prompt" ? (
            <section className={cn("px-4 pb-3 pt-3.5", only && "flex grow flex-col")}>
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-sm font-semibold text-neutral-50">Prompt</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                  {aliasTitle && (
                    <PromptChangeButton label="Use canonical tags" icon={<BookA size={13} />} title={aliasTitle}
                      changes={aliases.changes} onApply={() => set("prompt", aliases.text)} />
                  )}
                  {cleanupTitle && (
                    <PromptChangeButton label="Clean up" icon={<Eraser size={13} />} title={cleanupTitle}
                      changes={cleanup.changes} onApply={() => set("prompt", cleanup.text)} />
                  )}
                  {gen?.defaults?.base && form.prompt.trim() !== gen.defaults.base.trim() && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="max-w-full"
                      onClick={() => setForm((f) => ({ ...f, prompt: gen.defaults!.base, negative: gen.defaults!.negative }))}
                    >
                      {/* A long workflow name is cut short, never the words around it; a phone has no room for one. */}
                      <span className="flex min-w-0 whitespace-pre">
                        Use <span className="truncate max-sm:hidden">{gen.name}</span><span className="sm:hidden">workflow</span>'s prompt
                      </span>
                    </Button>
                  )}
                </div>
              </div>
              <DescribeBox layers={boardLayers} form={form} setForm={setForm} onApply={(next, changes) => {
                const key = Date.now();
                const added = changes.map((c) => c.after).filter(Boolean);
                const removed = changes.map((c) => c.before).filter(Boolean);
                setApplied({ key, added, removed });
                const ranges = promptTerms(next).filter((t) => !t.inEdit && t.kind === "tag" && added.includes(t.name));
                onFlash({ key, ranges, added: true });
              }} />
              <div className={cn(WELL, "[&_textarea]:block", only && "flex grow flex-col [&>div]:flex [&>div]:grow [&>div]:flex-col [&_textarea]:grow", rejected?.some((e) => e.field === "positive") && "border-red-700")}>{promptEditor}</div>
            </section>
          ) : blk.kind === "style" ? (
            modelLayers
          ) : blk.kind === "text" ? (
            <TextLayer
              value={blk.text}
              onChange={(text) => set("blocks", updateBlock(form.blocks, blk.id, { text }))}
              onRemove={() => set("blocks", removeBlock(form.blocks, blk.id))}
            />
          ) : blk.kind === "preset" ? (
            <LayerRow label="Preset" onRemove={() => set("blocks", removeBlock(form.blocks, blk.id))}>
              <PresetControl
                kind="positive"
                value={blk.preset}
                onChange={(preset) => set("blocks", updateBlock(form.blocks, blk.id, { preset }))}
                presets={presets}
                label="Preset"
              />
            </LayerRow>
          ) : null}
        </div>
      ))}
    </div>
  );
  const negative = (
    <NegativePrompt
      preset={form.negativePreset}
      onPreset={(v) => set("negativePreset", v)}
      presets={presets}
      value={form.negative}
      onChange={(v) => set("negative", v)}
      pool={pool}
      embeddings={models?.embeddings ?? NO_STRINGS}
      invalid={rejected?.some((e) => e.field === "negative")}
    />
  );
  const board = (
    <div className="px-4 pb-3">
      <PromptBoard
        prompt={form.prompt}
        onPrompt={(v) => set("prompt", v)}
        layers={boardLayers}
        pool={pool}
        glow={boardGlow != null ? { key: boardGlow, box: "subject" } : null}
        onPlaces={setPlaces}
        wide={!!columns?.settings}
      />
    </div>
  );
  if (columns) {
    return (
      <AppliedEditContext.Provider value={applied}>
        <div className={cn("flex min-w-0 flex-col rounded-l-2xl border-r border-line", columns.settings && "row-span-2")}>
          {/* One button either way, so it keeps the focus. Open, it sits on the first label's line. */}
          <div className={cn(columns.folded ? "sticky top-16 flex flex-col items-center gap-1 py-2" : "relative")}>
            <button ref={foldButton} type="button" aria-expanded={!columns.folded} aria-label="Models, character and negative"
              onClick={() => columns.onFold(!columns.folded)}
              className={cn("grid place-items-center rounded-lg text-faint hover:bg-line hover:text-neutral-100", columns.folded ? "h-9 w-9" : "absolute right-3 top-3 z-[1] h-7 w-7")}>
              {columns.folded ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>
            {columns.folded && (
              <AroundStrip form={form} presets={presets} layers={boardLayers} noLoras={!bar.loras}
                refused={{ loras: rejectedLoras.size > 0, negative: !!rejected?.some((e) => e.field === "negative") }}
                onOpen={() => {
                  columns.onFold(false);
                  foldButton.current?.focus();
                }} />
            )}
          </div>
          {!columns.folded && (
            <NarrowLayers.Provider value>
              <div className={"part-sections flex flex-col"}>
                {blocks("around")}
                {modelLayers}
                {negative}
              </div>
            </NarrowLayers.Provider>
          )}
          {columns.around}
        </div>
        {columns.settings ? (
          <>
            {/* As tall as the settings, whichever it takes. */}
            <div className="flex min-w-0 flex-col">{blocks("prompt")}</div>
            <div className="min-w-0 border-l border-line">{columns.settings}</div>
            <div className="col-span-2 flex min-w-0 flex-col border-t border-line">
              {board}
              {columns.prompt}
            </div>
          </>
        ) : (
          <div className="flex min-w-0 flex-col">
            <div className="flex flex-col divide-y divide-line">
              {blocks("prompt")}
              {board}
            </div>
            {columns.prompt}
          </div>
        )}
      </AppliedEditContext.Provider>
    );
  }
  return (
    <AppliedEditContext.Provider value={applied}>
    <div className={cn("flex flex-col", !part && "divide-y divide-line")}>
      {blocks()}
      {!part ? (
        <>
        {negative}
        {modelLayers}
        {/* Last, however long it gets: the negative stays right under the prompt. */}
        {board}
        </>
      ) : part === "Negative" && (
        <LayerFrame>
          <div className="flex min-h-[2.25rem] items-center gap-2.5">
            <PresetControl kind="negative" value={form.negativePreset} onChange={(v) => set("negativePreset", v)} presets={presets} label="Negative preset" />
          </div>
          <div className="mt-2 border-t border-line pt-2">
            <PromptInput
              label="Negative prompt"
              value={form.negative}
              onChange={(v) => set("negative", v)}
              suggestions={pool}
              embeddings={models?.embeddings ?? NO_STRINGS}
              rows={2}
              placeholder="More to avoid"
              invalid={rejected?.some((e) => e.field === "negative")}
              className="text-sm"
            />
          </div>
        </LayerFrame>
      )}
    </div>
    </AppliedEditContext.Provider>
  );
}
