import { AppliedEditContext, type AppliedEdit } from "../lib/appliedEdit";
import { useEffect, useMemo, useState } from "react";
import { DescribeBox } from "@/features/generate/components/DescribeBox";
import { Link } from "react-router-dom";
import { BookA, Eraser } from "lucide-react";
import { Badge, Button, Card, Tooltip } from "@/components/ui";
import { CharacterLayer } from "./CharacterBlock";
import { CharacterGuesses } from "./CharacterGuesses";
import { StyleLayer } from "./StyleLayer";
import { PromptRepeats } from "./PromptRepeats";
import { promptTerms } from "../lib/prompt/promptOutline";
import { PromptInput, type PromptFlash } from "./PromptInput";
import { AddLayer, EmbeddingLayer, LayerRow, NegativeLayer, PresetControl, TextLayer } from "./Layers";
import { PromptBoard, type BoardLayer } from "./PromptBoard";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import { insertBlock, presetText, removeBlock, toggleLoraOff, updateBlock, type GenerateForm } from "@/features/generate/lib/generateForm";
import { setCharacters, setOutfitPick, takeGuess, toggleIdentityOff } from "@/features/generate/lib/composerEdits";
import { prefixRepeats } from "@/features/generate/lib/prompt/promptRepeats";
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

/** The positive prompt's layers in order, "+" between them, then the
 * Negative. */
export function PositiveLayers({
  part,
  form,
  setForm,
  gen,
  bar,
  presets,
  loraPresets,
  models,
  base,
  usage,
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
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  gen: Generator | undefined;
  bar: RunBar;
  presets: Preset[] | undefined;
  loraPresets: LoraPreset[] | undefined;
  models: ComfyModels | undefined;
  /** The checkpoint's base model, for the LoRAs that work with it. */
  base: string | null;
  usage: Map<string, number>;
  pool: readonly TagSuggestion[];
  rejected: NodeError[] | null;
  rejectedLoras: Set<string>;
  promptEditor: React.ReactNode;
  onFlash: (flash: PromptFlash) => void;
  boardLayers: BoardLayer[];
  boardGlow: number | null;
  setupLink: { text: string; to: string } | undefined;
  /** The "+" between layers asked for another character: the Character
   * layer shows a row with its picker open. */
  addingCharacter: boolean;
  setAddingCharacter: (adding: boolean) => void;
}) {
  const [applied, setApplied] = useState<AppliedEdit | null>(null);
  useEffect(() => {
    if (!applied) return;
    const timer = setTimeout(() => setApplied(null), 2400);
    return () => clearTimeout(timer);
  }, [applied]);
  const set = <K extends keyof GenerateForm>(k: K, v: GenerateForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const addCharacter = form.characters.length < MAX_CHARACTERS ? () => setAddingCharacter(true) : undefined;
  // Repeated tags and stray commas, taken out in one click (Ctrl+Z brings them back).
  const cleanup = useMemo(() => cleanPrompt(form.prompt), [form.prompt]);
  const cleanupTitle = cleanupWords(cleanup, cleanup.text !== form.prompt);
  // Danbooru aliases written in the Prompt, each swapped for its tag (the
  // board's read of the tags: one request for both).
  const [places, setPlaces] = useState<TagPlaces["names"]>();
  const aliases = useMemo(() => swapAliases(form.prompt, places), [form.prompt, places]);
  const aliasTitle = aliasSwapWords(aliases);
  const noLoras = (
    <div className="space-y-1.5">
      <p>This workflow has no place for Moiré's LoRAs, so the Style layer and character LoRAs are off.</p>
      {setupLink && (
        <Link to={setupLink.to} className="text-brand-300 hover:text-brand-200">
          Map a LoRA insertion point in its setup
        </Link>
      )}
    </div>
  );
  const sections: Record<GenerateForm["blocks"][number]["kind"], InspectorPart> = {
    character: "Characters", prompt: "Prompt", style: "Style", prefix: "Style",
    embedding: "Extras", preset: "Extras", text: "Extras",
  };
  return (
    <AppliedEditContext.Provider value={applied}>
    <div className="flex flex-col" aria-label="Positive prompt">
      {form.blocks.map((blk, i) => part && sections[blk.kind] !== part ? null : (
        <div key={"id" in blk ? blk.id : blk.kind}>
          {!part && i > 0 && (
            <AddLayer onAdd={(k) => set("blocks", insertBlock(form.blocks, i, k))} onCharacter={addCharacter} />
          )}
          {blk.kind === "prefix" ? (
            <LayerRow
              label="Prefix"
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
                loraBlocked={bar.loras ? undefined : noLoras}
                onLoraOff={(character) => setForm((f) => toggleLoraOff(f, character))}
                prompt={form.prompt}
                onPrompt={(v) => set("prompt", v)}
                adding={addingCharacter}
                onAdded={() => setAddingCharacter(false)}
                installedLoras={models?.loras ?? NO_STRINGS}
                rejectedLoras={rejectedLoras}
              />
              <CharacterGuesses prompt={form.prompt} picked={form.characters} onTake={(g) => setForm((f) => takeGuess(f, g))} />
            </>
          ) : blk.kind === "prompt" && part ? (
            <>
              <div className="mt-3 [&_textarea]:block [&_textarea]:min-h-[2lh] [&_textarea]:max-h-[10lh] [&_textarea]:[field-sizing:content]">
                {promptEditor}
              </div>
              <PromptBoard prompt={form.prompt} onPrompt={v => set("prompt", v)} layers={boardLayers} pool={pool} />
            </>
          ) : blk.kind === "prompt" ? (
            <Card
              className={cn(
                "px-4 pb-3 pt-3.5 ring-1 ring-brand-700/70 shadow-[0_0_0_3px_rgb(110_82_214/0.15)]",
                rejected?.some((e) => e.field === "positive") && "ring-red-700",
              )}
            >
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-sm font-semibold text-neutral-50">Prompt</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                  {aliasTitle && (
                    <Tooltip content={aliasTitle} bubble>
                      <Button size="sm" variant="ghost" onClick={() => set("prompt", aliases.text)}>
                        <BookA size={13} /> Use canonical tags
                      </Button>
                    </Tooltip>
                  )}
                  {cleanupTitle && (
                    <Tooltip content={cleanupTitle} bubble>
                      <Button size="sm" variant="ghost" onClick={() => set("prompt", cleanup.text)}>
                        <Eraser size={13} /> Clean up
                      </Button>
                    </Tooltip>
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
              {promptEditor}
              <PromptBoard
                prompt={form.prompt}
                onPrompt={(v) => set("prompt", v)}
                layers={boardLayers}
                pool={pool}
                glow={boardGlow != null ? { key: boardGlow, box: "subject" } : null}
                onPlaces={setPlaces}
              />
            </Card>
          ) : blk.kind === "style" && !bar.loras ? (
            <LayerRow label="Style" className="opacity-60">
              <Tooltip
                content={noLoras}
              >
                <Button size="sm" aria-disabled="true" className="cursor-default" tabIndex={0}>
                  Add LoRA
                </Button>
              </Tooltip>
              <Badge>Off for this workflow</Badge>
            </LayerRow>
          ) : blk.kind === "style" ? (
            <StyleLayer
              value={form.loras}
              onChange={(v) => set("loras", v)}
              installed={models?.loras ?? NO_STRINGS}
              base={base}
              usage={usage}
              invalid={rejectedLoras}
              presets={loraPresets}
            />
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
          ) : (
            <EmbeddingLayer
              value={blk.name}
              onChange={(name) => set("blocks", updateBlock(form.blocks, blk.id, { name }))}
              onRemove={() => set("blocks", removeBlock(form.blocks, blk.id))}
              embeddings={models?.embeddings ?? NO_STRINGS}
            />
          )}
        </div>
      ))}
      {!part && <AddLayer
        onAdd={(k) => set("blocks", insertBlock(form.blocks, form.blocks.length, k))}
        onCharacter={addCharacter}
      />}
      {(!part || part === "Negative") && <NegativeLayer
        preset={form.negativePreset}
        onPreset={(v) => set("negativePreset", v)}
        presets={presets}
        text={form.negative}
      >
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
      </NegativeLayer>}
    </div>
    </AppliedEditContext.Provider>
  );
}
