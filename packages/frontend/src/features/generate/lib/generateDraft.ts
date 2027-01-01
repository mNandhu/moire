import { MODEL_EXT, modelKey, type ModelKind } from "@/features/metadata/lib/modelNames";
import type { ModelNames } from "@/features/metadata/lib/modelNamesApi";
import { unescapeParens } from "@/features/tags/lib/tags";
/**
 * Reading the Generate draft (kept in localStorage so a half-written prompt
 * survives navigation) and the composer state a batch stored. Both are stored
 * data: every field is checked, falling back field by field.
 */
import { compose } from "./compose";
import type { StyleLora } from "./generate";
import { DEFAULT_BLOCKS, freshForm, type Block, type COMPOSER_KEYS, type GenerateForm, type PresetRef, type RemixFix, type StartImage } from "./generateForm";
import { MAX_CHARACTERS, PER_REQUEST_MAX } from "./generationLimits";
import { keepPicked, validOutfits } from "@/features/characters/lib/outfit";
import { isStr, samplingOf } from "./sampling";

// -- Validation (drafts and batches are stored data: never trust their shape) --


export function presetRef(v: unknown): PresetRef | undefined {
  if (v === null) return null;
  if (v && typeof v === "object" && isStr((v as { id: unknown }).id) && isStr((v as { text: unknown }).text)) {
    const r = v as { id: string; text: string };
    return { id: r.id, text: r.text };
  }
  return undefined;
}

function block(v: unknown): Block | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  if (b.kind === "prefix" || b.kind === "character" || b.kind === "prompt" || b.kind === "style") return { kind: b.kind };
  if (!isStr(b.id)) return null;
  if (b.kind === "text" && isStr(b.text)) return { kind: "text", id: b.id, text: b.text };
  if (b.kind === "embedding" && isStr(b.name)) return { kind: "embedding", id: b.id, name: b.name };
  if (b.kind === "preset") {
    const p = presetRef(b.preset);
    return p === undefined ? null : { kind: "preset", id: b.id, preset: p };
  }
  return null;
}

/** Stored layers, or the defaults when they're malformed: every layer valid
 * and Prefix, Character, Prompt and Style each there once. Layers saved
 * before Style existed get it after the Prompt. */
export function validBlocks(v: unknown): Block[] {
  if (!Array.isArray(v)) return DEFAULT_BLOCKS;
  const out = v.map(block);
  if (out.some((b) => b === null)) return DEFAULT_BLOCKS;
  let blocks = out as Block[];
  if (!blocks.some((b) => b.kind === "style")) {
    const at = blocks.findIndex((b) => b.kind === "prompt") + 1;
    blocks = [...blocks.slice(0, at), { kind: "style" }, ...blocks.slice(at)];
  }
  for (const k of ["prefix", "character", "prompt", "style"] as const) {
    if (blocks.filter((b) => b.kind === k).length !== 1) return DEFAULT_BLOCKS;
  }
  return blocks;
}

/** The composer fields from a stored record, falling back field by field. */
export function composerFrom(d: Record<string, unknown>): Pick<GenerateForm, (typeof COMPOSER_KEYS)[number]> {
  const prefix = presetRef(d.prefix);
  const negativePreset = presetRef(d.negativePreset);
  return {
    prefix: prefix === undefined ? null : prefix,
    blocks: validBlocks(d.blocks),
    prompt: isStr(d.prompt) ? d.prompt : "",
    negativePreset: negativePreset === undefined ? null : negativePreset,
    negative: isStr(d.negative) ? d.negative : "",
  };
}

/** The old Base + Extra composer's text: it held the user's whole prompt, so
 * it becomes the Prompt (not the Prefix). */
function migrated(d: Record<string, unknown>): Partial<GenerateForm> {
  const tags = (v: unknown) => (Array.isArray(v) ? v.filter(isStr) : []);
  return {
    prompt: compose(isStr(d.base) ? d.base : "", tags(d.extra)),
    negative: compose(isStr(d.negativeBase) ? d.negativeBase : "", tags(d.negativeExtra)),
  };
}

/** Struck identity tags of characters still in the prompt; malformed or
 * empty entries dropped (a draft is stored data). Pure. */
export function keepOff(v: unknown, characters: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const c of characters) {
    const tags = (v as Record<string, unknown>)[c];
    const list = Array.isArray(tags) ? [...new Set(tags.filter(isStr))] : [];
    if (list.length) out[c] = list;
  }
  return out;
}

/** A LoRA's struck words from storage. */
export function struckOf(v: unknown): Pick<StyleLora, "struck"> {
  const struck = Array.isArray(v) ? v.filter(isStr) : [];
  return struck.length ? { struck } : {};
}

/** Style LoRAs from storage: the well-formed ones, their preset and off
 * switch kept. */
export function validLoras(v: unknown): StyleLora[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (l: unknown): l is StyleLora =>
        !!l && typeof l === "object" && isStr((l as StyleLora).name) && typeof (l as StyleLora).strength === "number",
    )
    .map((l) => ({ name: l.name, strength: l.strength, preset: presetRef(l.preset) ?? null, ...struckOf(l.struck), ...(l.off === true || l.off === "base" ? { off: l.off } : {}) }));
}

/** The characters whose LoRA is off, among those picked. */
export function keepLoraOff(v: unknown, characters: readonly string[]): string[] {
  return Array.isArray(v) ? characters.filter((c) => v.includes(c)) : [];
}

/** `f` with each picked character renamed by `rename`, taking along what it
 * wears, its struck tags, LoRA switch and fresh mark. Two that become one
 * take the first one's place and the state of the one already under that
 * name (picked as it is now, so likely the later pick). Pure. */
export function rekeyCast(f: GenerateForm, rename: (tag: string) => string): GenerateForm {
  const from = new Map<string, string>();
  for (const c of f.characters) {
    const to = rename(c);
    const had = from.get(to);
    // Set again keeps the Map's order: the first one's place.
    if (had === undefined || (c === to && had !== to)) from.set(to, c);
  }
  if ([...from].every(([to, c]) => to === c) && from.size === f.characters.length) return f;
  const characters = [...from.keys()];
  const outfits: GenerateForm["outfits"] = {};
  const identityOff: GenerateForm["identityOff"] = {};
  for (const [to, c] of from) {
    if (f.outfits[c]) outfits[to] = f.outfits[c];
    if (f.identityOff[c]) identityOff[to] = f.identityOff[c];
  }
  const kept = (list: readonly string[]) => characters.filter((to) => list.includes(from.get(to)!));
  return { ...f, characters, outfits, identityOff, loraOff: kept(f.loraOff), fresh: kept(f.fresh) };
}

/** A character picked under a prompt-escaped name (`a_\\(b\\)`, saved that
 * way before making one unescaped it) under the name it has now, `a_(b)`. */
export const unescapeCast = (f: GenerateForm) => rekeyCast(f, unescapeParens);

/** A LoRA or an embedding as a prompt names it: `<lora:styles/a:0.8>`,
 * `embedding:neg/b.pt`. */
const NAMED = /(<lora:|embedding:)((?:[^\s,:()<>]*[\\/])?)([^\s,:()<>\\/]+)/gi;

/** `f` with the model files renamed since by the names they have now, in its
 * prompts too; the same `f` when it uses none of them. Pure. */
export function rekeyModels(f: GenerateForm, renamed: ModelNames["renamed"]): GenerateForm {
  const now = new Map(renamed.map((r) => [`${r.kind}:${r.key}`, r.stem]));
  const file = <T extends string | null>(kind: ModelKind, name: T): T => {
    const to = name && now.get(`${kind}:${modelKey(kind, name)}`);
    return to ? (name.replace(/[^\\/]*$/, (last) => to + (MODEL_EXT.exec(last)?.[0] ?? "")) as T) : name;
  };
  const text = (v: string) =>
    v.replace(NAMED, (whole, how: string, folder: string, name: string) => {
      const now = file(how.toLowerCase() === "embedding:" ? "embedding" : "lora", name);
      return now === name ? whole : how + folder + now;
    });
  const ref = (p: PresetRef): PresetRef => p && { ...p, text: text(p.text) };
  const next: GenerateForm = {
    ...f,
    checkpoint: file("checkpoint", f.checkpoint),
    loras: f.loras.map((l) => ({ ...l, name: file("lora", l.name) })),
    blocks: f.blocks.map((b) =>
      b.kind === "embedding" ? { ...b, name: file("embedding", b.name) }
      : b.kind === "text" ? { ...b, text: text(b.text) }
      : b.kind === "preset" ? { ...b, preset: ref(b.preset) } : b),
    prefix: ref(f.prefix),
    prompt: text(f.prompt),
    negativePreset: ref(f.negativePreset),
    negative: text(f.negative),
  };
  // Spread, so its keys are in the same order.
  return JSON.stringify(next) === JSON.stringify(f) ? f : next;
}

/** `f` with only its first `n` characters, and the state of those. Pure. */
function firstCast(f: GenerateForm, n: number): GenerateForm {
  if (f.characters.length <= n) return f;
  const characters = f.characters.slice(0, n);
  const keep = (list: readonly string[]) => list.filter((t) => characters.includes(t));
  return {
    ...f,
    characters,
    outfits: keepPicked(f.outfits, characters),
    identityOff: keepOff(f.identityOff, characters),
    loraOff: keep(f.loraOff),
    fresh: keep(f.fresh),
  };
}

const isWeb = (v: unknown): v is string => isStr(v) && /^https?:\/\//i.test(v);

/** A starting image from storage: a draft's, or a batch's `of`. */
export function startOf(v: unknown): StartImage | null {
  const s = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const image = s.image ?? s.of;
  return isStr(image) && typeof s.denoise === "number" && s.denoise > 0 && s.denoise <= 1 ? { image, denoise: s.denoise } : null;
}

const DRAFT_KEY = "moire.generate.draft";

/** The saved draft merged over defaults; defaults when storage is empty,
 * blocked or holds something else. A draft from the old composer has its
 * Base + Extra moved into the Prompt. */
export function loadDraft(storage: Pick<Storage, "getItem"> | null = safeStorage()): GenerateForm {
  try {
    const raw = storage?.getItem(DRAFT_KEY);
    if (!raw) return freshForm();
    const d = JSON.parse(raw);
    if (!d || typeof d !== "object" || Array.isArray(d)) return freshForm();
    const out: GenerateForm = { ...freshForm(), ...composerFrom(d) };
    if (!("prompt" in d) && ("base" in d || "extra" in d)) Object.assign(out, migrated(d));
    if (isStr(d.checkpoint) || d.checkpoint === null) out.checkpoint = d.checkpoint;
    out.sampling = samplingOf(d.sampling);
    // Drafts from before several characters keep their one. Cut to the
    // limit after unescaping (below), so two spellings take one place.
    if (Array.isArray(d.characters)) out.characters = [...new Set<string>(d.characters.filter(isStr))];
    else if (isStr(d.character)) out.characters = [d.character];
    out.outfits = keepPicked(validOutfits(d.outfits), out.characters);
    out.identityOff = keepOff(d.identityOff, out.characters);
    if (Array.isArray(d.fresh)) out.fresh = d.fresh.filter((t: unknown) => isStr(t) && out.characters.includes(t));
    if (isStr(d.name) || d.name === null) out.name = d.name;
    if (isStr(d.workflow) && d.workflow) out.workflow = d.workflow;
    for (const k of ["width", "height", "count"] as const) if (typeof d[k] === "number") out[k] = d[k];
    if (Number.isInteger(d.perRequest) && d.perRequest >= 1 && d.perRequest <= PER_REQUEST_MAX) out.perRequest = d.perRequest;
    if (Array.isArray(d.loras)) out.loras = validLoras(d.loras);
    out.loraOff = keepLoraOff(d.loraOff, out.characters);
    const rx = d.remix;
    if (rx && typeof rx === "object" && isStr(rx.image) && (rx.seed === null || Number.isInteger(rx.seed))) {
      const fixes = remixFixes(rx.fixes);
      out.remix = { image: rx.image, seed: rx.seed, ...(fixes.length ? { fixes } : {}) };
    }
    out.start = startOf(d.start);
    if (d.overImage === true) out.overImage = true;
    if (isStr(d.style)) out.style = d.style;
    const from = d.from;
    if (from && typeof from === "object" && isWeb(from.page) && isWeb(from.thumb)) {
      out.from = { page: from.page, thumb: from.thumb, by: isStr(from.by) ? from.by : null };
    }
    const seed = d.seed;
    if (seed && (seed.mode === "random" || seed.mode === "fixed") && (seed.value === null || typeof seed.value === "number")) {
      out.seed = { mode: seed.mode, value: seed.value };
    }
    return firstCast(unescapeCast(out), MAX_CHARACTERS);
  } catch {
    return freshForm();
  }
}

/** `form` as a saved one reads: a copy of its own, what no longer fits left out. */
export function restore(form: GenerateForm) {
  return loadDraft({ getItem: () => JSON.stringify(form) });
}

export function saveDraft(f: GenerateForm, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(DRAFT_KEY, JSON.stringify(f));
  } catch {
    /* private window or quota: the draft just isn't kept */
  }
}

/** Which checkpoint defaults the draft last followed (`useFollowDefaults`). */
export const FOLLOWED = "moire.generate.draftDefaults";

/** Puts another recipe (a remix, a batch's) in the draft's place: it stands
 * as it is, whatever defaults changed since the last one was open. */
export function replaceDraft(f: GenerateForm, secret: boolean): void {
  saveDraft(f);
  markDraftPrivate(secret);
  try {
    safeStorage()?.removeItem(FOLLOWED);
  } catch {
    /* as the draft */
  }
}

const DRAFT_PRIVATE_KEY = "moire.generate.draftPrivate";

/** Whether the saved draft came of a private turn. Kept beside the draft,
 * never in it: what is in the form goes along with a batch. */
export function draftIsPrivate(): boolean {
  try {
    return safeStorage()?.getItem(DRAFT_PRIVATE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Said when another recipe takes the draft's place (`replaceDraft`);
 * one that changes a part of it leaves it as private as it was. */
export function markDraftPrivate(on: boolean): void {
  try {
    if (on) safeStorage()?.setItem(DRAFT_PRIVATE_KEY, "true");
    else safeStorage()?.removeItem(DRAFT_PRIVATE_KEY);
  } catch {
    /* as the draft */
  }
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const FIX_OPS = new Set(["add", "remove", "weight_up", "weight_down"]);

/** A remix's applied fixes from stored data (a draft or a batch's composer);
 * malformed entries dropped. Pure. */
export function remixFixes(v: unknown): RemixFix[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((f) =>
    f && typeof f === "object" && isStr(f.tag) && FIX_OPS.has(f.op) && (f.where === "positive" || f.where === "negative")
      ? [{ tag: f.tag, op: f.op, where: f.where }]
      : [],
  );
}
