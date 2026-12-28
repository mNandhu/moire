/**
 * The Generate composer's state and its request body.
 *
 * The positive prompt is an ordered list of layers: Prefix (a preset),
 * Character, Prompt (the main text), Style (the style LoRAs) and any the user
 * adds with "+" (free text, another preset, an embedding). The negative is a preset plus text.
 * A preset is referenced with a snapshot of its text, so a deleted preset
 * still sends what it said.
 */
import { stemOf } from "@/features/metadata/lib/modelNames";
import { readLocalPref } from "@/lib/localPref";
import { composeParts, embeddingWord, promptTerms } from "./compose";
import type {
  CharacterInput,
  EstimateBody,
  LoraPreset,
  Preset,
  PromptPart,
  QueueBody,
  Sampling,
  StyleLora,
} from "./generate";
import type { Outfits } from "@/features/characters/lib/outfit";

export type PresetRef = { id: string; text: string } | null;

export type Block =
  | { kind: "prefix" }
  | { kind: "character" }
  | { kind: "prompt" }
  | { kind: "style" }
  | { kind: "text"; id: string; text: string }
  | { kind: "preset"; id: string; preset: PresetRef }
  | { kind: "embedding"; id: string; name: string };

export type AddedKind = "text" | "preset" | "embedding";

export type GenerateForm = {
  /** The workflow (Generator id) this page runs. */
  workflow: string;
  prefix: PresetRef;
  blocks: Block[];
  /** The main text: scene, pose, everything that isn't boilerplate. */
  prompt: string;
  negativePreset: PresetRef;
  negative: string;
  checkpoint: string | null;
  /** Only what the user changed; the rest is the Generator's. */
  sampling: Sampling;
  /** Style LoRAs, each with its activation preset. */
  loras: StyleLora[];
  /** The picked characters' page keys, in prompt order; each one's block
   * comes from its recipe. */
  characters: string[];
  /** What each picked character wears; absent wears nothing. */
  outfits: Outfits;
  /** Per character: identity tags struck for this batch only (the recipe
   * keeps them). */
  identityOff: Record<string, string[]>;
  /** Characters whose LoRA is switched off for this batch (the recipe keeps it). */
  loraOff: string[];
  /** Characters just picked, still to start in what Settings says new
   * characters wear (an outfit chosen for one meanwhile wins). */
  fresh: string[];
  width: number;
  height: number;
  seed: { mode: "random" | "fixed"; value: number | null };
  count: number;
  /** Images per request; null keeps the Generator's. */
  perRequest: number | null;
  /** A typed batch name; null keeps the auto name. */
  name: string | null;
  /** The image this draft remixes (shown above the layers until cleared);
   * `seed` is the image's when the remix kept it; `fixes`, the LLM's prompt
   * fixes the user chose to try, as applied. */
  remix: { image: string; seed: number | null; fixes?: RemixFix[] } | null;
  /** The CivitAI image this draft was taken from (shown as a remix's is). */
  from?: FromCivitai | null;
};

/** An image on CivitAI: its page there, a small copy and who made it. */
export type FromCivitai = { page: string; thumb: string; by: string | null };

/** A prompt fix applied to a remix: kept with its batch, so each output can
 * say whether it took. */
export type RemixFix = { tag: string; op: "add" | "remove" | "weight_up" | "weight_down"; where: "positive" | "negative" };

export const DEFAULT_BLOCKS: Block[] = [{ kind: "prefix" }, { kind: "character" }, { kind: "prompt" }, { kind: "style" }];

export const DEFAULT_FORM: GenerateForm = {
  workflow: "builtin",
  prefix: null,
  blocks: DEFAULT_BLOCKS,
  prompt: "",
  negativePreset: null,
  negative: "",
  checkpoint: null,
  sampling: {},
  loras: [],
  characters: [],
  outfits: {},
  identityOff: {},
  loraOff: [],
  fresh: [],
  width: 832,
  height: 1216,
  seed: { mode: "random", value: null },
  count: 4,
  perRequest: null,
  name: null,
  remix: null,
};

/** The most Images the count takes (the Generate control's own limit). */
export const COUNT_MAX = 500;
/** Where Settings keeps the Images a new draft starts with. */
export const DEFAULT_COUNT_KEY = "moire.generate.defaultCount";

/** What Settings says a new draft's Images are; the built-in 4 when unset or unusable. */
export function defaultCount(): number {
  const n = Number(readLocalPref(DEFAULT_COUNT_KEY));
  return Number.isInteger(n) && n >= 1 && n <= COUNT_MAX ? n : DEFAULT_FORM.count;
}

/** A blank draft: the defaults, with Settings' Images. */
export function freshForm(): GenerateForm {
  return { ...DEFAULT_FORM, count: defaultCount() };
}

/** The characters with row `i` changed to `tag` (null removes it); a tag
 * already picked elsewhere moves here instead of showing twice. Pure. */
export function replaceCharacter(tags: readonly string[], i: number, tag: string | null): string[] {
  if (tag === null) return tags.filter((_, j) => j !== i);
  return tags.map((x, j) => (j === i ? tag : x)).filter((x, j) => x !== tag || j === i);
}

let nextId = 0;
const newId = () => `b${Date.now().toString(36)}${(nextId++).toString(36)}`;

/** A new layer of `kind` inserted before position `at`. */
export function insertBlock(blocks: readonly Block[], at: number, kind: AddedKind): Block[] {
  const b: Block =
    kind === "text"
      ? { kind, id: newId(), text: "" }
      : kind === "preset"
        ? { kind, id: newId(), preset: null }
        : { kind, id: newId(), name: "" };
  return [...blocks.slice(0, at), b, ...blocks.slice(at)];
}

export function updateBlock(blocks: readonly Block[], id: string, patch: Partial<Block>): Block[] {
  return blocks.map((b) => ("id" in b && b.id === id ? ({ ...b, ...patch } as Block) : b));
}

export function removeBlock(blocks: readonly Block[], id: string): Block[] {
  return blocks.filter((b) => !("id" in b && b.id === id));
}

/** A preset's current text, else the snapshot taken when it was picked. */
export function presetText(ref: PresetRef, presets: readonly { _id: string; text: string }[] | undefined): string {
  if (!ref) return "";
  return presets?.find((p) => p._id === ref.id)?.text ?? ref.text;
}

/** The negative prompt as sent: the preset's text (as picked), then the
 * extra text. */
export const fullNegative = (f: Pick<GenerateForm, "negativePreset" | "negative">): string =>
  [f.negativePreset?.text, f.negative].filter(Boolean).join(", ");

/** A LoRA's presets, the most recently edited first. */
export function presetsOf(name: string, all: readonly LoraPreset[] | undefined): LoraPreset[] {
  const stem = stemOf(name);
  return (all ?? []).filter((p) => p.stem === stem).sort((a, b) => b.updated_at - a.updated_at);
}

/** The style LoRAs switched on: the ones sent. */
export const onLoras = (f: Pick<GenerateForm, "loras">): StyleLora[] => f.loras.filter((l) => !l.off);

/** A character's LoRA switched off for this batch, or back on. Pure. */
export function toggleLoraOff(f: GenerateForm, character: string): GenerateForm {
  const off = f.loraOff.includes(character);
  return { ...f, loraOff: off ? f.loraOff.filter((c) => c !== character) : [...f.loraOff, character] };
}

/** The words of a style LoRA's preset (its current text, else the snapshot
 * taken when it was picked), struck ones included: split at the commas
 * between them, not at one inside brackets. */
export function wordsOf(l: StyleLora, loraPresets: readonly LoraPreset[] | undefined): string[] {
  const out: string[] = [];
  let depth = 0, word = "", escaped = false;
  for (const c of presetText(l.preset ?? null, loraPresets)) {
    if (!escaped && (c === "(" || c === "[")) depth++;
    else if (!escaped && (c === ")" || c === "]")) depth = Math.max(0, depth - 1);
    escaped = c === "\\" && !escaped;
    if ((c === "," && !depth) || c === "\n") {
      out.push(word);
      word = "";
    } else word += c;
  }
  return [...new Set([...out, word].map((w) => w.trim()).filter(Boolean))];
}

/** The words it adds: its preset as written, or without those struck. */
export function loraWords(l: StyleLora, loraPresets: readonly LoraPreset[] | undefined): string {
  const words = wordsOf(l, loraPresets), kept = words.filter((w) => !l.struck?.includes(w));
  return kept.length === words.length ? presetText(l.preset ?? null, loraPresets) : kept.join(", ");
}

/** A LoRA with one of its words struck, or brought back. */
export function toggleWord(l: StyleLora, word: string): StyleLora {
  const struck = l.struck?.includes(word) ? l.struck.filter((w) => w !== word) : [...(l.struck ?? []), word];
  return { ...l, struck: struck.length ? struck : undefined };
}

/** The ordered parts the backend composes (and the batch records). */
export function toParts(
  f: GenerateForm,
  presets: readonly Preset[] | undefined,
  loraPresets?: readonly LoraPreset[],
): { positive: PromptPart[]; negative: PromptPart[] } {
  const name = (ref: PresetRef) => presets?.find((p) => p._id === ref?.id)?.name ?? "";
  const positive: PromptPart[] = [];
  for (const b of f.blocks) {
    if (b.kind === "prefix") positive.push({ kind: "text", role: "prefix", label: name(f.prefix), text: presetText(f.prefix, presets) });
    else if (b.kind === "character") positive.push({ kind: "character" });
    else if (b.kind === "prompt") positive.push({ kind: "text", role: "prompt", text: f.prompt });
    else if (b.kind === "style") {
      const words = onLoras(f).map((l) => loraWords(l, loraPresets).trim()).filter(Boolean);
      if (words.length) positive.push({ kind: "text", role: "style", text: words.join(", ") });
    }
    else if (b.kind === "text") positive.push({ kind: "text", role: "text", text: b.text });
    else if (b.kind === "preset") positive.push({ kind: "text", role: "preset", label: name(b.preset), text: presetText(b.preset, presets) });
    else if (b.name) positive.push({ kind: "embedding", name: b.name });
  }
  return {
    positive,
    negative: [
      { kind: "text", role: "prefix", label: name(f.negativePreset), text: presetText(f.negativePreset, presets) },
      { kind: "text", role: "prompt", text: f.negative },
    ],
  };
}

/** What the backend will send, for the "Prompt as sent" preview: each
 * character's tags are their own block (what they wear another, right after). */
export function previewText(parts: readonly PromptPart[], characterTags: readonly (readonly string[])[]): string {
  return composeParts(
    parts.flatMap((p) =>
      p.kind === "text"
        ? [p.text ?? ""]
        : p.kind === "character"
          ? characterTags
          : [p.name ? embeddingWord(p.name) : ""],
    ),
  );
}

/** Words for the auto batch name when no character is picked. */
export function nameWords(f: Pick<GenerateForm, "prompt">): string[] {
  return promptTerms(f.prompt);
}

export function toQueueBody(
  f: GenerateForm,
  generatorId: string,
  characters: CharacterInput[],
  presets: readonly Preset[] | undefined,
  loraPresets?: readonly LoraPreset[],
): QueueBody {
  const { positive, negative } = toParts(f, presets, loraPresets);
  return {
    generator_id: generatorId,
    checkpoint: f.checkpoint,
    sampling: f.sampling,
    loras: onLoras(f).map(({ name, strength }) => ({ name, strength })),
    characters,
    positive,
    negative,
    composer: composerState(f),
    width: f.width,
    height: f.height,
    seed: f.seed.mode === "fixed" && f.seed.value != null ? f.seed : { mode: "random", value: null },
    count: f.count,
    per_request: f.perRequest,
    name: f.name,
  };
}

/** The part of the queue body that decides how long a batch takes, for the
 * run-time estimate: prompts, LoRAs and seeds don't, so editing them doesn't
 * ask again. */
export function toEstimateBody(f: GenerateForm, generatorId: string): EstimateBody {
  return {
    generator_id: generatorId,
    checkpoint: f.checkpoint,
    sampling: f.sampling,
    width: f.width,
    height: f.height,
    count: f.count,
    per_request: f.perRequest,
  };
}

export const COMPOSER_KEYS = ["prefix", "blocks", "prompt", "negativePreset", "negative"] as const;

function composerState(f: GenerateForm): Record<string, unknown> {
  return {
    v: 2,
    ...Object.fromEntries(COMPOSER_KEYS.map((k) => [k, f[k]])),
    // The LoRAs themselves are in the batch's inputs; their presets are not.
    loraPresets: Object.fromEntries(f.loras.filter((l) => l.preset).map((l) => [l.name, l.preset])),
    ...(f.loras.some((l) => l.struck) ? { loraStruck: Object.fromEntries(f.loras.filter((l) => l.struck).map((l) => [l.name, l.struck])) } : {}),
    // Batch-only strikes, so Edit and queue strikes the same tags again.
    identityOff: f.identityOff,
    // Switched-off LoRAs aren't in the batch's inputs: kept here, with
    // their place among the rest, so Edit and queue brings them back off.
    lorasOff: f.loras.flatMap(({ name, strength, off }, at) => (off ? [{ name, strength, at, off }] : [])),
    loraOff: f.loraOff,
    // The image remixed and the fixes tried on it: what the outputs' checks
    // are held against.
    ...(f.remix?.fixes?.length ? { remix: { image: f.remix.image, fixes: f.remix.fixes } } : {}),
  };
}

/** The form with an installed embedding in one of its prompts, once. */
export function withEmbedding(f: GenerateForm, name: string, negative: boolean): GenerateForm {
  const word = embeddingWord(name);
  if (negative) {
    if (f.negative.split(",").some((w) => w.trim() === word)) return f;
    return { ...f, negative: [f.negative.replace(/[\s,]+$/, ""), word].filter(Boolean).join(", ") };
  }
  if (f.blocks.some((b) => b.kind === "embedding" && b.name === name)) return f;
  return { ...f, blocks: [...f.blocks, { kind: "embedding", id: newId(), name }] };
}
