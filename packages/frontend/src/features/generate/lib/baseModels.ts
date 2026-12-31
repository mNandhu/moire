/**
 * Base models: what fits what, and the defaults a checkpoint starts Generate
 * on. The names and which is built on which come from the server
 * (services/metadata/base_models.py), whose `fits` this mirrors: both read
 * `tests/fixtures/mirrored/base_fits.json`.
 */
import type { Generator, LoraPreset, ModelDefaults, ModelKind, ModelProfiles, Preset, ProfilePatch, Recipe, Sampling, StyleLora } from "./generate";
import { presetsOf, type GenerateForm, type PresetRef } from "./generateForm";
import { ownCheckpoint } from "./generatorRunBar";
import { SAMPLING_KEYS } from "./generatorSetup";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";

/** `base` and those it is built on, itself first. */
function lineage(base: string, profiles: ModelProfiles | undefined): string[] {
  const out = [base];
  for (;;) {
    const parent = profiles?.bases.find((b) => b.name === out[out.length - 1])?.parent;
    if (!parent || out.includes(parent)) return out;
    out.push(parent);
  }
}

/** Whether what supports these takes `base`: that one, or one built on it.
 * Not known on either side: nothing says it doesn't. */
export function fits(supported: readonly string[] | undefined, base: string | null | undefined, profiles: ModelProfiles | undefined): boolean {
  return !supported?.length || !base || lineage(base, profiles).some((b) => supported.includes(b));
}

const profileOf = (name: string | null, profiles: ModelProfiles | undefined) => {
  if (!name) return undefined;
  const key = ckptKey(name);
  return profiles?.checkpoints.find((c) => c.name === name) ?? profiles?.checkpoints.find((c) => ckptKey(c.name) === key);
};

/** A checkpoint's base model; null when nothing says. */
export const baseOf = (name: string | null, profiles: ModelProfiles | undefined): string | null => profileOf(name, profiles)?.base ?? null;

/** The base models a LoRA (file or stem) works with; none when nothing says. */
export const loraBases = (name: string, profiles: ModelProfiles | undefined): string[] =>
  profiles?.loras.find((l) => l.stem === stemOf(name))?.bases ?? [];

/** Of the installed models, those that say they run with one on `bases`:
 * checkpoints on it, LoRAs made for it. What says nothing is left out. */
export function goingWith(bases: readonly string[], checkpoints: readonly string[], loras: readonly string[], profiles: ModelProfiles | undefined) {
  if (!bases.length) return { checkpoints: [], loras: [] };
  return {
    checkpoints: checkpoints.filter((c) => { const b = baseOf(c, profiles); return !!b && fits(bases, b, profiles); }),
    loras: loras.filter((l) => { const own = loraBases(l, profiles); return own.length > 0 && bases.some((b) => fits(own, b, profiles)); }),
  };
}

/** A base model's defaults, those it is built on not counted: a prefix made
 * for SDXL says nothing of Pony. */
export const baseDefaults = (base: string | null, profiles: ModelProfiles | undefined): ModelDefaults =>
  (base && profiles?.bases.find((b) => b.name === base)?.defaults) || {};

/** What Generate starts `name` on: its own defaults over its base model's. */
export function defaultsOf(name: string | null, profiles: ModelProfiles | undefined): ModelDefaults {
  const p = profileOf(name, profiles);
  return p ? { ...baseDefaults(p.base, profiles), ...p.defaults } : {};
}

/** The sampling a checkpoint's defaults come to in a workflow whose own is
 * `own`: only what it lets Moiré set, and only what differs. */
export function samplingDefaults(d: ModelDefaults, own: Sampling | undefined): Sampling {
  const out: Record<string, unknown> = {};
  // The model's own clip skip can't be had where the workflow sets one.
  for (const k of SAMPLING_KEYS) if (!(k === "clip_skip" && d[k] === 0) && d[k] != null && own && k in own && d[k] !== own[k]) out[k] = d[k];
  return out as Sampling;
}

const presetRef = (id: string | undefined, presets: readonly Preset[] | undefined): PresetRef => {
  const p = id ? presets?.find((x) => x._id === id) : undefined;
  return p ? { id: p._id, text: p.text } : null;
};

/** What is known of the models and the workflow, for the changes below. */
export type Book = { profiles?: ModelProfiles; presets?: readonly Preset[]; own?: Sampling; loraPresets?: readonly LoraPreset[] };

/** The form moved from one set of defaults to another. What still stands as
 * `before` set it follows; what the user changed stays. A default the new
 * set lacks goes with the old one. */
export function followDefaults(f: GenerateForm, before: ModelDefaults, after: ModelDefaults, { presets, own }: Book): GenerateForm {
  const out = { ...f };
  if ((f.prefix?.id ?? "") === (presetRef(before.prefix, presets)?.id ?? "")) out.prefix = presetRef(after.prefix, presets);
  if ((f.negativePreset?.id ?? "") === (presetRef(before.negative, presets)?.id ?? "")) out.negativePreset = presetRef(after.negative, presets);
  const was = samplingDefaults(before, own), now = samplingDefaults(after, own);
  const sampling: Record<string, unknown> = { ...f.sampling };
  for (const k of SAMPLING_KEYS) {
    if (f.sampling[k] !== was[k]) continue;
    if (now[k] === undefined) delete sampling[k];
    else sampling[k] = now[k];
  }
  out.sampling = sampling as Sampling;
  return out;
}

/** The style LoRAs for a checkpoint of `base`: one that doesn't work with it
 * is switched off, and one switched off for that comes back when it does. */
export function fitLoras(loras: StyleLora[], base: string | null, profiles: ModelProfiles | undefined): StyleLora[] {
  return loras.map((l) => {
    const fit = fits(loraBases(l.name, profiles), base, profiles);
    if (!fit && !l.off) return { ...l, off: "base" };
    if (!fit || l.off !== "base") return l;
    const on = { ...l };
    delete on.off;
    return on;
  });
}

/** The form with another checkpoint picked: its defaults in place of the last
 * one's, and the LoRAs that work with it. On the same base model the LoRAs stay
 * as they are: one that is on though it is made for another (a remix brought
 * it, or the user switched it back on) works no less than before. */
export function switchCheckpoint(f: GenerateForm, name: string, book: Book): GenerateForm {
  const { profiles } = book;
  // Not read yet: the checkpoint alone.
  if (!profiles || name === f.checkpoint) return { ...f, checkpoint: name };
  const next = followDefaults(f, defaultsOf(f.checkpoint, profiles), defaultsOf(name, profiles), book);
  const base = baseOf(name, profiles);
  return { ...next, checkpoint: name, loras: base === baseOf(f.checkpoint, profiles) ? f.loras : fitLoras(f.loras, base, profiles) };
}

/** The form with a style LoRA added, or switched back on, on the first of `used` (the checkpoints
 * it was used with, most first) when it doesn't work with the current one. */
export function withLora(f: GenerateForm, file: string, strength: number, used: readonly string[], book: Book): GenerateForm {
  const has = f.loras.find((l) => l.name === file);
  // One switched off comes back on, as it was; a new one with its latest preset.
  const own = presetsOf(file, book.loraPresets)[0];
  const on = has ? { name: file, strength: has.strength, preset: has.preset ?? null, ...(has.struck ? { struck: has.struck } : {}) }
    : { name: file, strength: own?.strength ?? strength, preset: own ? { id: own._id, text: own.text } : null };
  const next = { ...f, loras: has ? f.loras.map((l) => (l === has ? on : l)) : [...f.loras, on] };
  const works = (c: string | null) => fits(loraBases(file, book.profiles), baseOf(c, book.profiles), book.profiles);
  const other = f.checkpoint && !works(f.checkpoint) ? used.find(works) : undefined;
  return other ? switchCheckpoint(next, other, book) : next;
}

/** The checkpoint `gen` runs with: the current one if it fits, else its own,
 * else the first that fits, else the current one all the same. */
export function fittingCheckpoint(current: string | null, gen: Generator | undefined, installed: readonly string[], profiles: ModelProfiles | undefined): string | null {
  const ok = (c: string | null) => !!c && fits(gen?.bases, baseOf(c, profiles), profiles);
  if (!gen || !current || ok(current)) return current;
  const own = ownCheckpoint(gen, installed);
  // One whose base model is known to fit before one nothing is known of.
  const known = installed.find((c) => baseOf(c, profiles) && ok(c));
  return own && ok(own) ? own : (known ?? current);
}

/** The LoRA a character has for a checkpoint of `base`: the row for it, else
 * for the nearest it is built on, else for any; none where that row says so.
 * An absent one gives way to an installed one further on. `misfit`: it has
 * some, for others only. */
export function loraFor(r: Pick<Recipe, "lora" | "loras">, base: string | null, profiles: ModelProfiles | undefined): { lora: Recipe["lora"]; misfit: string[] | null } {
  const real = r.loras.filter((l) => l.stem !== null);
  if (!base && r.loras.some((l) => l.stem === null && !l.bases.length)) return { lora: null, misfit: null };
  if (!base) return { lora: r.lora?.file ? r.lora : (real.find((l) => l.file) ?? r.lora), misfit: null };
  const rows = [...lineage(base, profiles).flatMap((b) => r.loras.filter((l) => l.bases.includes(b))), ...r.loras.filter((l) => !l.bases.length)];
  let absent: Recipe["lora"] = null;
  for (const l of rows) {
    if (l.stem === null) return { lora: absent, misfit: null };
    if (l.file) return { lora: l, misfit: null };
    absent ??= l;
  }
  if (absent) return { lora: absent, misfit: null };
  return { lora: r.lora, misfit: r.lora?.bases ?? null };
}

/** The LoRA a character's block sends: none where all it has are for others. */
export function sentLora(r: Pick<Recipe, "lora" | "loras">, base: string | null, profiles: ModelProfiles | undefined): Recipe["lora"] {
  const { lora, misfit } = loraFor(r, base, profiles);
  return misfit ? null : lora;
}

/** "Illustrious", "SDXL or Anima", for a sentence. */
export const basesText = (bases: readonly string[]): string => bases.join(" or ");

/** The profiles with one model's changed, as the server will answer but for a
 * base model put back to what the file says: unknown until it does. Pure. */
export function withPatch(p: ModelProfiles, kind: ModelKind, name: string, { bases, prefix_text: _p, negative_text: _n, ...defaults }: ProfilePatch): ModelProfiles {
  const merged = (d: ModelDefaults): ModelDefaults =>
    Object.fromEntries(Object.entries({ ...d, ...defaults }).filter(([, v]) => v != null && v !== ""));
  if (kind === "lora") {
    const stem = stemOf(name);
    return bases === undefined ? p : { ...p, loras: p.loras.map((l) => (l.stem === stem ? { ...l, bases: bases ?? [], set: !!bases?.length } : l)) };
  }
  if (kind === "base") return { ...p, bases: p.bases.map((b) => (b.name === name ? { ...b, defaults: merged(b.defaults) } : b)) };
  const key = ckptKey(name);
  return {
    ...p,
    checkpoints: p.checkpoints.map((c) =>
      ckptKey(c.name) === key
        ? { ...c, defaults: merged(c.defaults), ...(bases === undefined ? {} : { base: bases?.[0] ?? null, set: !!bases?.length }) }
        : c,
    ),
  };
}
