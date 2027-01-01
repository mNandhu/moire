/**
 * Edits to the Generate composer's form, each a pure `(f, ...) => f` for
 * `setForm`. Kept apart from generateForm, which generateDraft imports, as
 * these need keepOff from there.
 */
import type { CharacterGuess, Generator, Recipe, Sampling } from "./generate";
import { freshForm, type FromCivitai, type GenerateForm } from "./generateForm";
import { MAX_CHARACTERS } from "./generationLimits";
import { endRemix } from "./remixForm";
import { baseOf, defaultsOf, fitLoras, fits, fittingCheckpoint, loraBases, samplingDefaults, switchCheckpoint, withLora, type Book } from "./baseModels";
import { ownCheckpoint, runBarOf } from "./generatorRunBar";
import { keepOff } from "./generateDraft";
import { tagRepeats, withoutTerms } from "./prompt/promptRepeats";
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

/** The guessed character picked: what their block says leaves the prompt. One
 * from an image's prompt wears what that says, so isn't fresh. */
export function takeGuess(f: GenerateForm, g: CharacterGuess): GenerateForm {
  if (f.characters.includes(g.tag) || f.characters.length >= MAX_CHARACTERS) return f;
  const out = setCharacters(f, [...f.characters, g.tag]);
  return {
    ...out,
    prompt: withoutTerms(f.prompt, tagRepeats(g.words, f.prompt)).text,
    fresh: f.remix || f.from ? f.fresh : out.fresh,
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

/** The draft on the workflow it is on when that `runs`, else on `rather` or
 * the built-in, else on the first ready one that does. `to`: the one it moved to. */
export function onWorkflow(f: GenerateForm, generators: readonly Generator[], runs: (g: Generator) => boolean, installed: readonly string[], book: Book, rather?: string | null) {
  const at = generators.find((g) => g._id === f.workflow) ?? generators[0];
  const others = [...generators.filter((g) => g._id === rather && g.ready), ...generators.filter((g) => g.kind === "builtin"), ...generators.filter((g) => g.kind !== "builtin" && g.ready)];
  // One that goes on starting as the draft does, from text or an image, before any other.
  const image = !!f.start || !!f.overImage || at?.starts === "needs";
  const alike = (g: Generator) => (image ? !!g.starts : g.starts !== "needs");
  const to = at && !runs(at) ? (others.find((g) => alike(g) && runs(g)) ?? others.find(runs)) : undefined;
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

/** What the server makes of a CivitAI image. */
export type ImageRecipe = {
  prompt: string;
  negative: string;
  characters: string[];
  width: number | null;
  height: number | null;
  sampling: Sampling;
  /** Installed files, or the names they will have once downloaded. */
  checkpoint: string | null;
  loras: { name: string; strength: number }[];
  /** Models it names that aren't on CivitAI or here. */
  lost: string[];
};

/** A draft that makes an image like the one `r` is of, on a workflow that
 * takes its models. What it doesn't say is as in `f`: its checkpoint (one its
 * LoRAs work with) and size. */
export function startFromImage(r: ImageRecipe, from: FromCivitai, f: GenerateForm, generators: readonly Generator[], installed: readonly string[], book: Book) {
  const { profiles } = book;
  const works = (c: string | null) => r.loras.every((l) => fits(loraBases(l.name, profiles), baseOf(c, profiles), profiles));
  const checkpoint = r.checkpoint ?? (works(f.checkpoint) ? f.checkpoint : (installed.find((c) => baseOf(c, profiles) && works(c)) ?? f.checkpoint));
  const runs = (g: Generator) => {
    const bar = runBarOf(g);
    return (!r.loras.length || bar.loras) && (bar.checkpoint ? fits(g.bases, baseOf(checkpoint, profiles), profiles) : !r.checkpoint && works(g.fixed.checkpoint));
  };
  const on = onWorkflow({ ...freshForm(), workflow: f.workflow, checkpoint, width: r.width ?? f.width, height: r.height ?? f.height }, generators, runs, installed, book);
  const own = on.book.own;
  const form: GenerateForm = {
    ...on.form,
    checkpoint,
    // Its own text is the whole of its prompt: no preset beside it.
    prefix: null,
    negativePreset: null,
    prompt: r.prompt,
    negative: r.negative,
    characters: r.characters.slice(0, MAX_CHARACTERS),
    sampling: Object.fromEntries(Object.entries(r.sampling).filter(([k]) => own && k in own)) as Sampling,
    loras: r.loras.map((l) => ({ ...l, preset: null })),
    from,
  };
  return { form, to: on.to };
}

/** The draft with an image's prompt in place of its own. The `characters` it
 * names take the picked ones' place; naming none, it leaves them. */
export function withPromptOf(
  { prompt, negative, characters = [] }: { prompt: string | null; negative: string | null; characters?: string[] },
  from: FromCivitai,
  f: GenerateForm,
): GenerateForm {
  // A1111's `<lora:...>` is an instruction, not words.
  const plain = (s: string) => s.replace(/<(?:lora|lyco|hypernet):[^>]*>[ \t]*,?[ \t]*/gi, "").replace(/^[\s,]+|[\s,]+$/g, "");
  return {
    ...endRemix(f),
    // They wear what the prompt says: not fresh.
    ...(characters.length > 0 && { ...setCharacters(endRemix(f), characters.slice(0, MAX_CHARACTERS)), fresh: [] }),
    // Empty when it was their name alone.
    ...((prompt || characters.length > 0) && { prompt: plain(prompt ?? ""), prefix: null }),
    ...(negative && { negative: plain(negative), negativePreset: null }),
    from,
  };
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
