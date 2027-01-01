/**
 * Styles in Generate's draft: putting one on, what has changed of it since,
 * and the style a draft or an image would be saved as. Its words go where the
 * prefix does, as a preset of its own.
 */
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import { formatWeight, toPromptText } from "@/features/tags/lib/tags";
import { baseOf, defaultsOf, fits, followDefaults, samplingDefaults, switchCheckpoint, type Book } from "./baseModels";
import { displayWord } from "./compose";
import { onWorkflow } from "./composerEdits";
import type { ComfyModels, Generator, LoraPreset, Preset, Sampling, Style, StyleBody, StyleWords } from "./generate";
import { fullNegative, loraWords, onLoras, presetText, splitWords, type GenerateForm } from "./generateForm";
import { runBarOf } from "./generatorRunBar";
import { SAMPLING_KEYS } from "./generatorSetup";
import { promptTerms } from "./prompt/promptOutline";

// -- As a prefix -----------------------------------------------------------------

const PREFIX = "style:";
const stylePrefix = (id: string) => PREFIX + id;
export const isStylePrefix = (id: string | undefined) => !!id?.startsWith(PREFIX);

/** The styles' words as prefix presets: found by a draft's prefix like any
 * other, offered by no picker. */
export const stylePresets = (styles: readonly Style[] | undefined): Preset[] =>
  (styles ?? []).map((s) => ({ _id: stylePrefix(s._id), name: s.name, kind: "positive", text: s.words, updated_at: 0 }));

// -- The draft in one --------------------------------------------------------------

type Lora = { name: string; strength: number | null };
/** The server keeps two decimals, rounded its own way. */
const sameLora = (a: Lora, b: Lora) => stemOf(a.name) === stemOf(b.name) && Math.abs((a.strength ?? 1) - (b.strength ?? 1)) < 0.0051;
/** The same LoRAs at the same strengths; the order they load in says nothing. */
const sameLoras = (a: readonly Lora[], b: readonly Lora[]): boolean => a.length === b.length && a.every((l) => b.some((x) => sameLora(l, x)));

type Installed = Pick<ComfyModels, "checkpoints" | "loras" | "matching"> | undefined;
const checkpointFile = (name: string, have: Installed) =>
  have?.checkpoints.includes(name) ? name : have?.checkpoints.find((c) => ckptKey(c) === ckptKey(name));
const loraFile = (name: string, have: Installed) =>
  have?.loras.includes(name) ? name : (have?.matching.find((m) => m.stem === stemOf(name))?.name ?? have?.loras.find((l) => stemOf(l) === stemOf(name)));

/** What ComfyUI lacks of a style; none while it hasn't said what it has. */
export function missingOf(s: Pick<Style, "checkpoint" | "loras">, have: Installed): { checkpoint: boolean; loras: string[] } {
  const told = !!have && have.checkpoints.length + have.loras.length > 0;
  return {
    checkpoint: told && !checkpointFile(s.checkpoint, have),
    loras: told ? s.loras.filter((l) => !loraFile(l.name, have)).map((l) => l.name) : [],
  };
}

/** The draft out of style `s`: what is still as it set it gives way to the
 * checkpoint's defaults. The checkpoint stays, as there is always one. */
export function leaveStyle(f: GenerateForm, s: Style | undefined, book: Book): GenerateForm {
  if (!s) return { ...f, style: null };
  const back = followDefaults({ ...f, prefix: null, negativePreset: null, sampling: {} }, {}, defaultsOf(f.checkpoint, book.profiles), book);
  const sampling: Record<string, unknown> = { ...f.sampling };
  for (const k of SAMPLING_KEYS) {
    if (s.sampling?.[k] === undefined || (f.sampling[k] ?? book.own?.[k]) !== s.sampling[k]) continue;
    if (back.sampling[k] === undefined) delete sampling[k];
    else sampling[k] = back.sampling[k];
  }
  const negative = s.negative != null && !f.negativePreset && f.negative === s.negative;
  return {
    ...f,
    style: null,
    loras: f.loras.filter((l) => !s.loras.some((x) => sameLora(l, x))),
    // One without words left it empty.
    ...((f.prefix ? f.prefix.id === stylePrefix(s._id) : !s.words) && { prefix: back.prefix }),
    ...(negative && { negative: "", negativePreset: back.negativePreset }),
    sampling: sampling as Sampling,
  };
}

/** The draft in style `s`, on a workflow that runs it (`to`: the one it moved
 * to): all of the style as it was saved, in place of `last`'s. The prompt and
 * the characters stay. `kept`: the style is the draft's, just saved, so the
 * LoRAs it has switched off stay too. */
export function inStyle(
  f: GenerateForm,
  s: Style,
  { generators, models, book, last, kept }: { generators: readonly Generator[]; models: Installed; book: Book; last?: Style; kept?: boolean },
): { form: GenerateForm; to?: Generator } {
  const { profiles } = book;
  const file = checkpointFile(s.checkpoint, models) ?? s.checkpoint;
  const runs = (g: Generator) => {
    const bar = runBarOf(g);
    return bar.checkpoint && (!s.loras.length || bar.loras) && fits(g.bases, baseOf(file, profiles), profiles);
  };
  const on = onWorkflow(leaveStyle(f, last, book), generators, runs, models?.checkpoints ?? [], book, s.workflow);
  const form = switchCheckpoint(on.form, file, on.book);
  const { own } = on.book;
  let { sampling } = form;
  if (s.sampling) {
    const set: Record<string, unknown> = samplingDefaults(defaultsOf(file, profiles), own);
    for (const k of SAMPLING_KEYS) {
      const v = s.sampling[k];
      if (v === undefined || !own || !(k in own)) continue;
      if (v === own[k]) delete set[k];
      else set[k] = v;
    }
    sampling = set as Sampling;
  }
  return {
    to: on.to,
    form: {
      ...form,
      style: s._id,
      loras: [
        ...s.loras.map((l) => ({ name: loraFile(l.name, models) ?? l.name, strength: l.strength, preset: null })),
        ...(kept ? f.loras.filter((l) => l.off && !s.loras.some((x) => stemOf(x.name) === stemOf(l.name))) : []),
      ],
      prefix: s.words ? { id: stylePrefix(s._id), text: s.words } : null,
      ...(s.negative != null && { negative: s.negative, negativePreset: null }),
      sampling,
    },
  };
}

/** What a draft is read with. `presets`: with the styles' own. */
export type Reading = { gen: Generator | undefined; presets: readonly Preset[] | undefined; loraPresets: readonly LoraPreset[] | undefined };

/** The checkpoint a draft runs: its own, or the one the workflow loads. */
const checkpointOf = (f: GenerateForm, gen: Generator | undefined) => (runBarOf(gen).checkpoint ? f.checkpoint : (gen?.fixed.checkpoint ?? null));
const lorasOf = (f: GenerateForm, gen: Generator | undefined) => (runBarOf(gen).loras ? onLoras(f).map(({ name, strength }) => ({ name, strength })) : []);
/** The words the draft's style is in: its prefix's, and its LoRAs' own. */
const styleWords = (f: GenerateForm, { gen, presets, loraPresets }: Reading): string[] => splitWords([
  presetText(f.prefix, presets), ...(runBarOf(gen).loras ? onLoras(f).map((l) => loraWords(l, loraPresets)) : []),
].join(", "));

/** The parts of style `s` the draft no longer has as saved. */
export function changesOf(f: GenerateForm, s: Style, reading: Reading): string[] {
  const { gen } = reading;
  // Nothing says what it runs on yet.
  if (!gen) return [];
  const own = gen.sampling ?? {};
  return [
    ckptKey(checkpointOf(f, gen)) !== ckptKey(s.checkpoint) && "Checkpoint",
    !sameLoras(lorasOf(f, gen), s.loras) && "LoRAs",
    styleWords(f, reading).join() !== splitWords(s.words).join() && "Words",
    s.negative != null && fullNegative(f).trim() !== s.negative && "Negative",
    SAMPLING_KEYS.some((k) => s.sampling?.[k] !== undefined && k in own && (f.sampling[k] ?? own[k]) !== s.sampling[k]) && "Sampling",
  ].filter((x) => x !== false);
}

/** "Checkpoint and LoRAs changed". */
export const changesText = (parts: readonly string[]): string =>
  `${parts.length < 2 ? parts.join() : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`} changed`;

// -- Saving one --------------------------------------------------------------------

/** A word offered for a style: `text` as a prompt has it. `seen`: in how many
 * of the prompts with the same models. */
export type Word = { text: string; label: string; weight: number | null; on: boolean; seen?: number;
  /** The sensitivity filter hides it. */
  hidden?: boolean };

/** What the save dialog starts from. */
export type StyleDraft = {
  name: string;
  checkpoint: string;
  loras: { name: string; strength: number }[];
  words: Word[];
  negative: string;
  /** Whether it is the style's to set. */
  negativeOn: boolean;
  /** It holds words the sensitivity filter hides. */
  negativeHidden?: boolean;
  sampling: Sampling;
  samplingOn: boolean;
  cover: string | null;
  workflow: string | null;
};

export function wordOf(text: string, on: boolean): Word {
  const terms = promptTerms(text), [t] = terms;
  if (terms.length !== 1 || t.kind === "prose" || t.kind === "lora") return { text, label: text, weight: null, on };
  const label = displayWord(t.kind === "embedding" ? t.name : t.written.replace(/\\([()])/g, "$1"));
  return { text, label, weight: t.weight != null && t.weight !== 1 ? t.weight : null, on };
}

/** Each word once, on if it is anywhere. */
function once(words: readonly Word[]): Word[] {
  const out = new Map<string, Word>();
  for (const w of words) {
    const has = out.get(w.label.toLowerCase());
    if (!has) out.set(w.label.toLowerCase(), w);
    else if (w.on && !has.on) out.set(w.label.toLowerCase(), { ...w });
  }
  return [...out.values()];
}

/** An image's prompt words, its style's on. An embedding is how a picture is
 * drawn more often than what it is of. */
export function wordsOfImage(prompt: string | null | undefined, found: StyleWords): Word[] {
  const terms = promptTerms(prompt ?? "");
  // As the prompt spells it, spaces or not.
  const written = new Map(terms.map((t) => [t.name, t.written]));
  const embeddings = terms.filter((t) => t.kind === "embedding")
    .map((t) => wordOf(t.weight != null && t.weight !== 1 ? `(${t.name}:${formatWeight(t.weight)})` : t.name, true));
  return once([...embeddings, ...found.words.map(({ term, weight, style, seen }) => {
    const text = written.get(term) ?? toPromptText([term]);
    return { text: weight === 1 ? text : `(${text}:${formatWeight(weight)})`, label: displayWord(term), weight: weight === 1 ? null : weight, on: style, seen };
  })]);
}

/** The draft as a style: its prefix and its LoRAs' words, its prompt's there
 * to add. */
export function draftOfForm(f: GenerateForm, reading: Reading): StyleDraft {
  const { gen } = reading;
  const own = gen?.sampling ?? {};
  return {
    name: "",
    checkpoint: checkpointOf(f, gen) ?? "",
    loras: lorasOf(f, gen),
    words: once([...styleWords(f, reading).map((w) => wordOf(w, true)), ...splitWords(f.prompt).map((w) => wordOf(w, false))]),
    negative: fullNegative(f).trim(),
    negativeOn: !!fullNegative(f).trim(),
    sampling: Object.fromEntries(SAMPLING_KEYS.filter((k) => k in own).map((k) => [k, f.sampling[k] ?? own[k]])) as Sampling,
    samplingOn: Object.keys(own).length > 0,
    cover: null,
    workflow: gen?._id ?? null,
  };
}

/** A saved style, to edit. */
export function draftOfStyle(s: Style): StyleDraft {
  let from = 0;
  const words = splitWords(s.words).map((text) => {
    const at = s.words.indexOf(text, from);
    from = at + text.length;
    const hidden = s.hidden_spans.words.some(([a, b]) => a < from && b > at);
    return { ...wordOf(text, true), ...(hidden && { hidden }) };
  });
  return {
    ...s,
    words,
    negative: s.negative ?? "",
    negativeOn: s.negative != null,
    negativeHidden: s.hidden_spans.negative.length > 0,
    sampling: s.sampling ?? {},
    samplingOn: s.sampling != null,
  };
}

/** What of the draft goes into style `s` to bring it up to date: what it
 * leaves alone it goes on leaving, as it does its name and cover. */
export function updateFrom(f: GenerateForm, s: Style, reading: Reading): Partial<StyleBody> {
  const d = draftOfForm(f, reading);
  return {
    checkpoint: d.checkpoint,
    loras: d.loras,
    words: d.words.filter((w) => w.on).map((w) => w.text).join(", "),
    ...(s.negative != null && { negative: d.negative }),
    ...(s.sampling != null && { sampling: { ...s.sampling, ...d.sampling } }),
    workflow: d.workflow,
  };
}

/** The saved style an image was made in. One without LoRAs says too little to tell. */
export const styleOfImage = (gen: { model?: string | null; loras?: Lora[] }, styles: readonly Style[] | undefined): Style | undefined =>
  gen.model && gen.loras?.length
    ? styles?.find((s) => ckptKey(s.checkpoint) === ckptKey(gen.model) && sameLoras(gen.loras!, s.loras))
    : undefined;
