/**
 * Edits to the Generate composer's form, each a pure `(f, ...) => f` for
 * `setForm`. Kept apart from generateForm, which generateDraft imports, as
 * these need keepOff from there.
 */
import type { Generator, Recipe } from "./generate";
import type { GenerateForm } from "./generateForm";
import { baseOf, defaultsOf, fitLoras, fits, fittingCheckpoint, loraBases, samplingDefaults, switchCheckpoint, withLora, type Book } from "./baseModels";
import { ownCheckpoint, runBarOf } from "./generatorRunBar";
import { keepOff } from "./generateDraft";
import { keepPicked, restoreWorn, strikeWorn, type OutfitPick } from "@/features/characters/lib/outfit";
import { restoreOff, strikeOff, toggleOff } from "./recipe";

/** `tag` wearing `pick` (null wears nothing). An outfit chosen by hand
 * settles the character: no late Default over it. */
export function setOutfitPick(f: GenerateForm, tag: string, pick: OutfitPick | null): GenerateForm {
  const outfits = { ...f.outfits };
  if (pick) outfits[tag] = pick;
  else delete outfits[tag];
  return { ...f, outfits, fresh: f.fresh.filter((t) => t !== tag) };
}

/** The picked characters set to `tags`: what the others wore and had struck
 * goes, and a newly picked one is fresh. */
export function setCharacters(f: GenerateForm, tags: string[]): GenerateForm {
  return {
    ...f,
    characters: tags,
    outfits: keepPicked(f.outfits, tags),
    identityOff: keepOff(f.identityOff, tags),
    loraOff: f.loraOff.filter((t) => tags.includes(t)),
    fresh: [...f.fresh, ...tags.filter((t) => !f.characters.includes(t))].filter((t) => tags.includes(t)),
  };
}

/** A fresh character `tag` settled, starting in `pick` unless an outfit was
 * chosen for it meanwhile. Unchanged when `tag` isn't fresh. */
export function settleFresh(f: GenerateForm, tag: string, pick: OutfitPick | null): GenerateForm {
  return f.fresh.includes(tag)
    ? {
        ...f,
        fresh: f.fresh.filter((t) => t !== tag),
        outfits: pick && f.characters.includes(tag) && !f.outfits[tag] ? { ...f.outfits, [tag]: pick } : f.outfits,
      }
    : f;
}

/** Switching workflows: settings tied to the old graph go; an empty
 * Prompt and Negative take the new one's own. One still waiting on its test
 * run starts on its own checkpoint, which the test is most likely to pass
 * with; a tested one keeps the picked checkpoint, unless it is for other base
 * models. The checkpoint's defaults come along (`book`). */
export function switchWorkflow(
  f: GenerateForm,
  id: string,
  next: Generator | undefined,
  installed: readonly string[] = [],
  book: Omit<Book, "own"> = {},
): GenerateForm {
  const { profiles } = book;
  const checkpoint = (next && !next.ready && ownCheckpoint(next, installed)) || fittingCheckpoint(f.checkpoint, next, installed, profiles);
  const own = next?.sampling;
  const moved = checkpoint ? switchCheckpoint({ ...f, sampling: {} }, checkpoint, book) : f;
  // The checkpoint it loads itself, where it isn't Moiré's to set.
  const used = next && !next.slots.checkpoint ? next.fixed.checkpoint : checkpoint;
  return {
    ...moved,
    workflow: id,
    sampling: samplingDefaults(defaultsOf(used, profiles), own),
    loras: profiles ? fitLoras(f.loras, baseOf(used, profiles), profiles) : f.loras,
    perRequest: null,
    prompt: !f.prompt.trim() && next?.defaults ? next.defaults.base : f.prompt,
    // A negative preset is one already.
    negative: !f.negative.trim() && !moved.negativePreset && next?.defaults ? next.defaults.negative : f.negative,
  };
}

/** The draft on the workflow it is on when that `runs`, else on the built-in,
 * else on the first ready one that does. `to`: the one it moved to. */
function onWorkflow(f: GenerateForm, generators: readonly Generator[], runs: (g: Generator) => boolean, installed: readonly string[], book: Book) {
  const at = generators.find((g) => g._id === f.workflow) ?? generators[0];
  const others = [...generators.filter((g) => g.kind === "builtin"), ...generators.filter((g) => g.kind !== "builtin" && g.ready)];
  const to = at && !runs(at) ? others.find(runs) : undefined;
  return { form: to ? switchWorkflow(f, to._id, to, installed, book) : f, to, book: { ...book, own: (to ?? at)?.sampling } };
}

/** The draft with checkpoint `file`, on a workflow that runs it. */
export function startOnCheckpoint(f: GenerateForm, file: string, generators: readonly Generator[], installed: readonly string[], book: Book) {
  const runs = (g: Generator) => runBarOf(g).checkpoint && fits(g.bases, baseOf(file, book.profiles), book.profiles);
  const on = onWorkflow(f, generators, runs, installed, book);
  return { form: switchCheckpoint(on.form, file, on.book), to: on.to };
}

/** The draft with style LoRA `file` (`withLora`), on a workflow that takes
 * LoRAs and runs a checkpoint this one works with. */
export function startWithLora(f: GenerateForm, file: string, strength: number, used: readonly string[], generators: readonly Generator[], installed: readonly string[], book: Book) {
  const { profiles } = book;
  const works = (c: string | null) => fits(loraBases(file, profiles), baseOf(c, profiles), profiles);
  const checkpoint = works(f.checkpoint) ? f.checkpoint : (used.find(works) ?? f.checkpoint);
  const runs = (g: Generator) => {
    const bar = runBarOf(g);
    return bar.loras && (bar.checkpoint ? fits(g.bases, baseOf(checkpoint, profiles), profiles) : works(g.fixed.checkpoint));
  };
  const on = onWorkflow(f, generators, runs, installed, book);
  return { form: withLora(on.form, file, strength, used, on.book), to: on.to };
}

/** `character`'s identity `tag` struck for this batch, or brought back. */
export function toggleIdentityOff(f: GenerateForm, character: string, tag: string): GenerateForm {
  return { ...f, identityOff: { ...f.identityOff, [character]: toggleOff(f.identityOff[character], tag) } };
}

type StrikeRecipe = Pick<Recipe, "tag" | "identity">;

/** `tags` struck from character `r` for this batch: those of its identity,
 * and those its outfit wears. */
export function strikeCharacter(f: GenerateForm, r: StrikeRecipe, tags: string[]): GenerateForm {
  const mine = tags.filter((t) => r.identity.some((c) => c.tag === t));
  const out = { ...f, identityOff: { ...f.identityOff, [r.tag]: strikeOff(f.identityOff[r.tag], mine) } };
  const cur = f.outfits[r.tag];
  if (cur) out.outfits = { ...f.outfits, [r.tag]: strikeWorn(cur, tags.filter((t) => cur.tags.includes(t))) };
  return out;
}

/** strikeCharacter undone; the outfit only when it is still `wasPick`, the
 * one worn when the tags were struck. */
export function undoStrike(f: GenerateForm, r: StrikeRecipe, tags: string[], wasPick: OutfitPick | undefined): GenerateForm {
  const mine = tags.filter((t) => r.identity.some((c) => c.tag === t));
  const out = { ...f, identityOff: { ...f.identityOff, [r.tag]: restoreOff(f.identityOff[r.tag], mine) } };
  const cur = f.outfits[r.tag];
  if (cur && wasPick && cur.id === wasPick.id) out.outfits = { ...f.outfits, [r.tag]: restoreWorn(cur, wasPick, tags) };
  return out;
}
