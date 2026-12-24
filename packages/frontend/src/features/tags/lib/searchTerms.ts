// The gallery search box's terms: tags, plus the other things it can find
// (characters, loras, embeddings, outfits, file names, a library, a
// checkpoint, a workflow) typed as `kind:name`, and tag patterns (`sakura*`):
// what a suggestion row or typed text becomes in the search query
// (features/images/lib/query.ts). Pure.

import type { Filters } from "@/features/images/lib/imageFilter";
import { term, type Term } from "@/features/images/lib/query";
import { ANY_PREFIX, MANUAL_PREFIX, PROMPT_PREFIX, canonicalName } from "./tags";

/**
 * Every kind a search term can name, the one table the prefixes are read
 * from: its prefix, the short spellings also accepted (`emb:` for
 * `embedding:`), and its label on chips and suggestions. Library,
 * checkpoint and workflow set the gallery's single one of each; their chip
 * is the filter's own (the library tabs, the Model and Workflow chips), not
 * the search box's.
 */
export const TERM_KINDS = {
  character: { prefix: "character:", short: ["char"], label: "Character" },
  lora: { prefix: "lora:", short: [], label: "LoRA" },
  embedding: { prefix: "embedding:", short: ["emb"], label: "Embedding" },
  outfit: { prefix: "outfit:", short: [], label: "Outfit" },
  file: { prefix: "file:", short: [], label: "File" },
  // Not `prompt:`, a prompt tag's own prefix.
  promptText: { prefix: "in-prompt:", short: ["in-prompt", "inprompt"], label: "Prompt" },
  library: { prefix: "library:", short: ["lib"], label: "Library" },
  model: { prefix: "model:", short: ["checkpoint", "ckpt"], label: "Checkpoint" },
  // A workflow family by its id; its row shows the name.
  workflow: { prefix: "workflow:", short: ["wf"], label: "Workflow" },
  // The image's sensitivity level (or `unknown`).
  level: { prefix: "level:", short: [], label: "Level" },
} as const;
export type TermKind = keyof typeof TERM_KINDS;

/** Each kind's prefix: `lora:` and so on (ComfyUI's own spelling for loras
 * and embeddings). */
export const RESOURCE_PREFIXES = Object.fromEntries(
  Object.entries(TERM_KINDS).map(([k, v]) => [k, v.prefix]),
) as { [K in TermKind]: (typeof TERM_KINDS)[K]["prefix"] };

const KIND_BY_WORD = new Map<string, TermKind>(
  // Lower case: the typed word is looked up lower-cased (`promptText:`).
  (Object.keys(TERM_KINDS) as TermKind[]).flatMap((k) =>
    [k, ...TERM_KINDS[k].short].map((w) => [w.toLowerCase(), k] as const),
  ),
);
const TYPED = new RegExp(`^(${[...KIND_BY_WORD.keys()].join("|")}):\\s*(.*)$`, "i");

/** Text typed as `kind:` with whatever follows (maybe nothing yet), or null
 * when it names no kind. Pure. */
export function typedKind(text: string): { kind: TermKind; rest: string } | null {
  const m = TYPED.exec(text.trim());
  if (!m) return null;
  return { kind: KIND_BY_WORD.get(m[1].toLowerCase())!, rest: m[2].trim() };
}

/** A typed search term's kind and name, if it names one. Pure. */
export function resourceOf(term: string): { kind: TermKind; name: string } | null {
  const t = typedKind(term);
  return t && t.rest ? { kind: t.kind, name: t.rest } : null;
}

/** Whether a term is a tag pattern (`sakura*`, `*sakura*`): every tag whose
 * name it matches, `*` standing for any run of letters. Pure. */
export function isTagPattern(term: string): boolean {
  return !typedKind(term) && term.includes("*") && term.replace(/\*/g, "").trim().length >= 2;
}

/** The pattern for "tags containing `text`". Pure. */
export function containsPattern(text: string): string {
  return `*${text.trim()}*`;
}

/** A tag pattern as a test of a tag's name (either spelling, any case). Pure. */
export function patternMatcher(pattern: string): (name: string) => boolean {
  const p = canonicalName(pattern.trim()).toLowerCase();
  const glob = p.includes("*") ? p : `*${p}*`;
  const re = new RegExp(`^${glob.split("*").map(escapeRe).join(".*")}$`);
  return (name) => re.test(canonicalName(name).toLowerCase());
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A saved outfit as the search box knows it. */
export type KnownOutfit = { id: string; name: string };

/** An outfit's name for its chip; one the list doesn't name reads as its
 * id, a character's Default as "Default, <character>". Pure. */
export function outfitName(id: string, outfits: readonly KnownOutfit[]): string {
  const known = outfits.find((o) => o.id === id)?.name;
  if (known) return known;
  return id.startsWith("default:") ? `Default, ${id.slice(8).replace(/_/g, " ")}` : id;
}

/** What the search box resolves typed names against: the library's own
 * spellings (matching is exact, so `nahidaxl` must become `NahidaXL`). */
export type SearchContext = {
  lora?: readonly string[];
  embedding?: readonly string[];
  model?: readonly string[];
  /** Libraries by id, with their shown name. */
  libraries?: readonly { id: string; name: string }[];
  /** Characters by tag, with every name they go by (aliases, a display name). */
  characters?: readonly { tag: string; names: readonly string[] }[];
  outfits?: readonly KnownOutfit[];
  /** Workflow families by id, with their shown name. */
  workflows?: readonly { id: string; name: string }[];
  /** The library's tag names, so a plain name that is a tag stays one. */
  tags?: ReadonlySet<string>;
};

/** A suggestion row's id as a query term: `any:x` a tag from any source,
 * `manual:x` / `prompt:x` that source's, a bare id the AI tag, a pattern as
 * it is, and `kind:name` that kind's (`in-prompt:` prompt text). Pure. */
export function rowTerm(id: string): Term {
  if (id.startsWith(ANY_PREFIX)) return term("tag", id.slice(ANY_PREFIX.length));
  if (id.startsWith(MANUAL_PREFIX)) return term("manual", id.slice(MANUAL_PREFIX.length));
  if (id.startsWith(PROMPT_PREFIX)) return term("prompt", id.slice(PROMPT_PREFIX.length));
  if (isTagPattern(id)) return term("pattern", id.trim());
  const typed = typedKind(id);
  if (typed) return term(typed.kind === "promptText" ? "in_prompt" : typed.kind, typed.rest);
  return term("ai", id);
}

/** What a committed term does: stays a term (its typed name made the
 * library's spelling), or (`library:`, `model:`, `workflow:`) sets that
 * single gallery field instead, or (an unknown library or workflow) nothing. */
export type Resolved = { term: Term } | { scope: Partial<Filters> } | { none: true };

/**
 * `t` as the gallery searches it: a character by any of its names becomes
 * its tag, a lora or embedding takes the library's spelling, an outfit by
 * name becomes its id, and a plain name that is an outfit (and not a tag the
 * library has) the outfit. Pure.
 */
export function resolveTerm(t: Term, ctx: SearchContext = {}): Resolved {
  const name = t.value;
  const lower = name.toLowerCase();
  const spelled = (list: readonly string[] | undefined) => list?.find((k) => k.toLowerCase() === lower) ?? name;
  const outfits = ctx.outfits ?? [];
  // An outfit name typed with underscores (a space would end the term).
  const spelledAs = (n: string) => canonicalName(n).toLowerCase();
  const outfitNamed = () => outfits.find((o) => o.id === name) ?? outfits.find((o) => spelledAs(o.name) === spelledAs(name));
  switch (t.kind) {
    case "tag": {
      const o = outfits.find((x) => spelledAs(x.name) === spelledAs(name));
      if (o && !ctx.tags?.has(canonicalName(name))) return { term: term("outfit", o.id) };
      return { term: t };
    }
    case "outfit": {
      const o = outfitNamed();
      return { term: o ? term("outfit", o.id) : t };
    }
    case "lora":
    case "embedding":
      return { term: term(t.kind, spelled(ctx[t.kind])) };
    case "character": {
      const key = canonicalName(name).toLowerCase();
      const c = ctx.characters?.find(
        (x) => x.tag.toLowerCase() === key || x.names.some((n) => canonicalName(n).toLowerCase() === key),
      );
      // Character tags are lower case; the server resolves an alias.
      return { term: term("character", c?.tag ?? key) };
    }
    case "library": {
      const lib = ctx.libraries?.find((l) => l.id === name || spelledAs(l.name) === spelledAs(name));
      return lib ? { scope: { libraryId: lib.id } } : { none: true };
    }
    case "model":
      return { scope: { model: spelled(ctx.model) } };
    case "workflow": {
      // By id (a picked row), else by a typed name.
      const wf = ctx.workflows?.find((w) => w.id === name) ?? ctx.workflows?.find((w) => spelledAs(w.name) === spelledAs(name));
      return wf ? { scope: { workflow: wf.id, workflowSig: undefined, generator: undefined } } : { none: true };
    }
    case "level":
      // The server reads it in any case; one spelling, so a row for it
      // isn't offered again.
      return { term: term("level", lower) };
    default:
      return { term: t };
  }
}

/** A term as a suggestion row's id (the inverse of `rowTerm`), so rows for
 * what the query already holds aren't offered again. Pure. */
export function termRowId(t: Term): string {
  switch (t.kind) {
    case "tag":
      return ANY_PREFIX + t.value;
    case "ai":
    case "pattern":
      return t.value;
    case "manual":
      return MANUAL_PREFIX + t.value;
    case "prompt":
      return PROMPT_PREFIX + t.value;
    case "in_prompt":
      return RESOURCE_PREFIXES.promptText + t.value;
    default:
      return `${t.kind}:${t.value}`;
  }
}
