/**
 * The composer filled from elsewhere: a batch's inputs ("Edit and queue"),
 * an image to remix, or a character or outfit picked on another page.
 */
import { batchCast } from "./batches";
import { compose, composeParts, embeddingWord } from "./compose";
import type { BatchInputs, Generator, PromptPart, RemixDoc, Sampling, StyleLora } from "./generate";
import { DEFAULT_FORM, freshForm, type GenerateForm, type PresetRef } from "./generateForm";
import { composerFrom, keepLoraOff, keepOff, presetRef, startOf, struckOf, unescapeCast, validLoras } from "./generateDraft";
import { MAX_CHARACTERS } from "./generationLimits";
import { pickFromInput, type OutfitPick } from "@/features/characters/lib/outfit";
import { unescapeParens } from "@/features/tags/lib/tags";

function loraPresetOf(composer: Record<string, unknown> | null | undefined, name: string): PresetRef {
  const all = composer?.loraPresets;
  if (!all || typeof all !== "object") return null;
  return presetRef((all as Record<string, unknown>)[name]) ?? null;
}

/** A LoRA's preset and struck words, as the batch's composer had them. */
const asComposed = (composer: Record<string, unknown> | null | undefined, name: string) =>
  ({ preset: loraPresetOf(composer, name), ...struckOf((composer?.loraStruck as Record<string, unknown> | undefined)?.[name]) });

/** The LoRAs sent, with the switched-off ones put back in their places. */
function withLorasOff(sent: StyleLora[], off: unknown, composer: Record<string, unknown> | null | undefined): StyleLora[] {
  const out = [...sent];
  // In order of place (as recorded), so each lands where it was.
  for (const o of Array.isArray(off) ? off : []) {
    const [l] = validLoras([o]);
    if (!l) continue;
    const at = (o as { at?: unknown }).at;
    const lora = { ...l, ...asComposed(composer, l.name), off: l.off ?? true };
    out.splice(typeof at === "number" && Number.isInteger(at) ? Math.min(Math.max(at, 0), out.length) : out.length, 0, lora);
  }
  return out;
}

/** The words of the parts a batch sent, in order; its characters come back as
 * their own blocks. Null when it has none (from before the layered composer). */
const partsWords = (parts: readonly PromptPart[] | null | undefined): string | null =>
  parts?.length ? composeParts(parts.map((p) => (p.kind === "text" ? (p.text ?? "") : p.kind === "embedding" && p.name ? embeddingWord(p.name) : ""))) : null;

/** A batch's inputs back in the composer ("Edit and queue"). A typed name
 * stays; an auto name is picked again. A character queued under a
 * prompt-escaped name comes back under the one it has now. */
export function formFromBatch(i: BatchInputs, name: string | null, workflow = "builtin"): GenerateForm {
  const c = i.composer && (i.composer as { v?: unknown }).v === 2 ? composerFrom(i.composer) : null;
  const chars = batchCast(i);
  return unescapeCast({
    ...freshForm(),
    // Queued through the API, a batch has parts and no composer.
    ...(c ?? {
      prompt: partsWords(i.positive) ?? compose(i.base ?? "", i.extra ?? []),
      negative: partsWords(i.negative) ?? compose(i.negative_base ?? "", i.negative_extra ?? []),
    }),
    checkpoint: i.checkpoint,
    sampling: { ...i.sampling },
    loras: withLorasOff(
      i.loras.map((l) => ({ ...l, ...asComposed(i.composer, l.name) })),
      i.composer?.lorasOff,
      i.composer,
    ),
    characters: chars.map((c) => c.tag),
    outfits: Object.fromEntries(chars.flatMap((c) => {
      const p = pickFromInput(c.outfit);
      return p ? [[c.tag, p]] : [];
    })),
    identityOff: keepOff(i.composer?.identityOff, chars.map((c) => c.tag)),
    loraOff: keepLoraOff(i.composer?.loraOff, chars.map((c) => c.tag)),
    width: i.width ?? DEFAULT_FORM.width,
    height: i.height ?? DEFAULT_FORM.height,
    seed: i.seed.mode === "fixed" ? { ...i.seed } : { mode: "random", value: null },
    count: i.count,
    perRequest: i.per_request_asked ?? null,
    start: startOf(i.start),
    ...(typeof i.composer?.style === "string" && { style: i.composer.style }),
    name,
    workflow,
  });
}

export type SeedChoice = "same" | "new";

/** The composer for remixing an image with `target`. An image Moiré queued
 * replays its batch when remixed with that batch's workflow (same seed: the
 * whole request again, so the image is among its results). Otherwise the
 * image's own values, each only where the workflow takes it: the built-in
 * takes everything; a custom workflow keeps its graph's own LoRAs, and its
 * checkpoint, size and sampling unless it has a slot. A checkpoint slot
 * takes the image's checkpoint only on the image's `own` workflow; another
 * workflow starts on its own default, which fits its model family.
 * `current` gives what the image doesn't say (checkpoint, size). Pure. */
export function formFromRemix(
  doc: RemixDoc,
  target: Generator,
  seed: SeedChoice,
  current: GenerateForm,
  own = false,
): GenerateForm {
  const remix = { image: doc.image_id, seed: seed === "same" ? doc.seed : null };
  const b = doc.batch;
  if (b && !b.inputs.test && b.generator_id === target._id) {
    const f = formFromBatch(b.inputs, null, target._id);
    const same = seed === "same" && b.seed != null;
    return {
      ...f,
      seed: same ? { mode: "fixed", value: b.seed } : { mode: "random", value: null },
      count: same ? Math.max(1, b.images ?? 1) : 1,
      remix: { image: doc.image_id, seed: same ? b.seed : null },
    };
  }
  const builtin = target.kind === "builtin";
  const slots = target.slots;
  const sizeSlot = builtin || (!!slots.width && !!slots.height);
  const sampling: Sampling = {};
  const exposed = builtin ? null : Object.keys(target.sampling ?? {});
  for (const [k, v] of Object.entries(doc.sampling) as [keyof Sampling, never][]) {
    if (!exposed || exposed.includes(k)) sampling[k] = v;
  }
  return {
    ...freshForm(),
    workflow: target._id,
    prompt: doc.prompt,
    negative: doc.negative,
    // The server answers page keys; unescaped all the same, as a replay is.
    characters: [...new Set(doc.characters.map(unescapeParens))].slice(0, MAX_CHARACTERS),
    checkpoint:
      builtin || (slots.checkpoint && own)
        ? (doc.checkpoint ?? current.checkpoint)
        : slots.checkpoint
          ? target.checkpoint_default || current.checkpoint
          : current.checkpoint,
    sampling,
    loras: builtin ? doc.loras.map((l) => ({ name: l.name, strength: l.strength, preset: null })) : [],
    width: sizeSlot && doc.width ? doc.width : current.width,
    height: sizeSlot && doc.height ? doc.height : current.height,
    seed: seed === "same" && doc.seed != null ? { mode: "fixed", value: doc.seed } : { mode: "random", value: null },
    count: 1,
    remix,
  };
}

/** The draft no longer a remix: the image's seed it kept goes with it. */
export function endRemix(f: GenerateForm): GenerateForm {
  if (f.from) f = { ...f, from: null };
  if (!f.remix) return f;
  const kept = f.seed.mode === "fixed" && f.remix.seed != null && f.seed.value === f.remix.seed;
  return { ...f, remix: null, seed: kept ? { mode: "random", value: null } : f.seed };
}

/** The draft with `tag` as its one character, to start in what Settings
 * says new characters wear (a character page's Generate). A remix it was
 * is over. Pure. */
export function withCharacter(f: GenerateForm, tag: string): GenerateForm {
  return { ...endRemix(f), characters: [tag], outfits: {}, identityOff: {}, loraOff: [], fresh: [tag] };
}

/** The draft with `tag` as its one character, wearing `pick` (an outfit's
 * Use in Generate). A remix it was is over. Pure. */
export function wearingOutfit(f: GenerateForm, tag: string, pick: OutfitPick): GenerateForm {
  return { ...endRemix(f), characters: [tag], outfits: { [tag]: pick }, identityOff: {}, loraOff: [], fresh: [] };
}
