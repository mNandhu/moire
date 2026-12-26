import type { QueryClient } from "@tanstack/react-query";
import { putRecipe, recipeKey, type CharacterLora, type CharacterLoraPick, type Recipe, type RecipePatch } from "./generate";

/** How long a stepped LoRA strength waits for the next click. */
export const STRENGTH_SAVE_MS = 400;

/** One character's saves: in order, one at a time, the last one's answer kept. */
type Saves = {
  last: number;
  tail: Promise<unknown>;
  /** A strength shown but not saved yet. */
  strength?: { value: number; lora: CharacterLora; timer: number };
};
const saves = new Map<string, Saves>();
const savesOf = (tag: string): Saves => {
  let s = saves.get(tag);
  if (!s) saves.set(tag, (s = { last: 0, tail: Promise.resolve() }));
  return s;
};

/** The recipe edit that sets a row (its base models) to `pick`. */
export const rowPatch = (bases: readonly string[], pick: CharacterLoraPick): RecipePatch => ({
  loras: Object.fromEntries((bases.length ? bases : [""]).map((b) => [b, pick])),
});

const sameRow = (a: { stem: string | null; bases: readonly string[] }, b: typeof a) => a.stem === b.stem && a.bases.join("\n") === b.bases.join("\n");

const withStrength = (r: Recipe, strength: number, lora: CharacterLora): Recipe => {
  const set = <T extends Recipe["loras"][number]>(l: T): T => (sameRow(l, lora) ? { ...l, strength, edited: true } : l);
  return { ...r, lora: r.lora && set(r.lora), loras: r.loras.map(set) };
};

/** Saves a change to a character's recipe and caches the answer, unless a
 * later change is on its way (its answer has this one too). A new pick for
 * its base models replaces a stepped strength still waiting; any other change
 * leaves it showing. */
export async function saveRecipe(qc: QueryClient, tag: string, patch: RecipePatch): Promise<Recipe> {
  const s = savesOf(tag);
  if (s.strength && patch.loras && Object.keys(rowPatch(s.strength.lora.bases, null).loras!).some((b) => b in patch.loras!)) {
    window.clearTimeout(s.strength.timer);
    s.strength = undefined;
  }
  const n = ++s.last;
  const put = s.tail.then(() => putRecipe(tag, patch));
  s.tail = put.catch(() => {});
  try {
    const r = await put;
    if (n === s.last) qc.setQueryData(recipeKey(r.tag), s.strength ? withStrength(r, s.strength.value, s.strength.lora) : r);
    return r;
  } catch (e) {
    if (n === s.last) void qc.invalidateQueries({ queryKey: recipeKey(tag) });
    throw e;
  }
}

/** Shows a LoRA strength at once (the prompt and a batch queued right after
 * read it) and saves a run of steps once. */
export function stepStrength(qc: QueryClient, tag: string, strength: number, lora: CharacterLora): void {
  // Another LoRA's strength still waiting is saved first.
  const other = saves.get(tag)?.strength;
  if (other && !sameRow(other.lora, lora)) flushStrength(qc, tag);
  const key = recipeKey(tag);
  // A read under way would put the old strength back.
  void qc.cancelQueries({ queryKey: key });
  qc.setQueryData<Recipe>(key, (r) => r && withStrength(r, strength, lora));
  const s = savesOf(tag);
  window.clearTimeout(s.strength?.timer);
  s.strength = { value: strength, lora, timer: window.setTimeout(() => flushStrength(qc, tag), STRENGTH_SAVE_MS) };
}

/** Saves a stepped strength now, if one waits. */
export function flushStrength(qc: QueryClient, tag: string): void {
  const waiting = saves.get(tag)?.strength;
  // A failure reads the recipe again (saveRecipe), so the old strength shows.
  if (!waiting) return;
  void saveRecipe(qc, tag, rowPatch(waiting.lora.bases, { lora: waiting.lora.stem, strength: waiting.value })).catch(() => {});
}
