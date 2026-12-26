import type { QueryClient } from "@tanstack/react-query";
import { putRecipe, recipeKey, type Recipe, type RecipePatch } from "./generate";

/** How long a stepped LoRA strength waits for the next click. */
export const STRENGTH_SAVE_MS = 400;

/** One character's saves: in order, one at a time, the last one's answer kept. */
type Saves = {
  last: number;
  tail: Promise<unknown>;
  /** A strength shown but not saved yet. */
  strength?: { value: number; stem?: string; timer: number };
};
const saves = new Map<string, Saves>();
const savesOf = (tag: string): Saves => {
  let s = saves.get(tag);
  if (!s) saves.set(tag, (s = { last: 0, tail: Promise.resolve() }));
  return s;
};

/** `stem`: the one of its LoRAs meant; the first, without. */
const withStrength = (r: Recipe, strength: number, stem = r.lora?.stem): Recipe => ({
  ...r,
  ...(r.lora && r.lora.stem === stem ? { lora: { ...r.lora, strength }, strength_edited: true } : {}),
  loras: r.loras.map((l) => (l.stem === stem ? { ...l, strength } : l)),
});

/** Saves a change to a character's recipe and caches the answer, unless a
 * later change is on its way (its answer has this one too). A new LoRA or
 * strength replaces a stepped strength still waiting; any other change
 * leaves it showing. */
export async function saveRecipe(qc: QueryClient, tag: string, patch: RecipePatch): Promise<Recipe> {
  const s = savesOf(tag);
  if (s.strength && ("lora" in patch || "strength" in patch)) {
    window.clearTimeout(s.strength.timer);
    s.strength = undefined;
  }
  const n = ++s.last;
  const put = s.tail.then(() => putRecipe(tag, patch));
  s.tail = put.catch(() => {});
  try {
    const r = await put;
    if (n === s.last) qc.setQueryData(recipeKey(r.tag), s.strength ? withStrength(r, s.strength.value, s.strength.stem) : r);
    return r;
  } catch (e) {
    if (n === s.last) void qc.invalidateQueries({ queryKey: recipeKey(tag) });
    throw e;
  }
}

/** Shows a LoRA strength at once (the prompt and a batch queued right after
 * read it) and saves a run of steps once. */
export function stepStrength(qc: QueryClient, tag: string, strength: number, stem?: string): void {
  // Another LoRA's strength still waiting is saved first.
  if (saves.get(tag)?.strength && saves.get(tag)!.strength!.stem !== stem) flushStrength(qc, tag);
  const key = recipeKey(tag);
  // A read under way would put the old strength back.
  void qc.cancelQueries({ queryKey: key });
  qc.setQueryData<Recipe>(key, (r) => r && withStrength(r, strength, stem));
  const s = savesOf(tag);
  window.clearTimeout(s.strength?.timer);
  s.strength = { value: strength, stem, timer: window.setTimeout(() => flushStrength(qc, tag), STRENGTH_SAVE_MS) };
}

/** Saves a stepped strength now, if one waits. */
export function flushStrength(qc: QueryClient, tag: string): void {
  const waiting = saves.get(tag)?.strength;
  // A failure reads the recipe again (saveRecipe), so the old strength shows.
  if (!waiting) return;
  const first = qc.getQueryData<Recipe>(recipeKey(tag))?.lora?.stem;
  // Another than the first: named, so the strength is its own.
  const lora = waiting.stem && waiting.stem !== first ? { lora: waiting.stem } : {};
  void saveRecipe(qc, tag, { ...lora, strength: waiting.value }).catch(() => {});
}
