// The gallery search box's terms: tags, plus the other things it can find
// (characters, loras, embeddings, outfits, file names, a library, a
// checkpoint, a workflow) typed as `kind:name`, and tag patterns (`sakura*`), mapped to
// and from the Image filter. Pure.

import type { Filters } from "@/features/images/lib/imageFilter";
import { canonicalName } from "./tags";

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

/** Whether prompt text is something to search for: not only spaces and
 * underscores (each a space), which the server refuses. Pure. */
export function hasPromptText(text: string): boolean {
  return text.replace(/_/g, " ").trim().length > 0;
}

/** A saved outfit as the search box knows it. */
export type KnownOutfit = { id: string; name: string };

/** Everything the search box shows as chips: tags, tag patterns, then
 * characters, loras, embeddings, outfits (by name; `outfits` gives the names
 * for the ids), file names and prompt text, each as its search term. Pure. */
export function searchTerms(f: Filters, outfits: readonly KnownOutfit[] = []): string[] {
  return [
    ...f.tags,
    ...f.tagMatch.map((p) => (p.includes("*") ? p : containsPattern(p))),
    ...f.character.map((n) => RESOURCE_PREFIXES.character + n),
    ...f.lora.map((n) => RESOURCE_PREFIXES.lora + n),
    ...f.embedding.map((n) => RESOURCE_PREFIXES.embedding + n),
    ...f.outfit.map((id) => RESOURCE_PREFIXES.outfit + outfitName(id, outfits)),
    ...f.name.map((n) => RESOURCE_PREFIXES.file + n),
    ...f.promptText.map((p) => RESOURCE_PREFIXES.promptText + p),
  ];
}

/** `terms` in the order `shown` had them, the new ones after: the chips
 * stay in the order they were added, though the filter keeps each kind in
 * its own list. Pure. */
export function keepOrder(shown: readonly string[], terms: readonly string[]): string[] {
  const now = new Set(terms);
  const kept = shown.filter((t) => now.has(t));
  const had = new Set(kept);
  return [...kept, ...terms.filter((t) => !had.has(t))];
}

/** An outfit's name for its chip; one the list doesn't name reads as its
 * id, a character's Default as "Default, <character>". Pure. */
function outfitName(id: string, outfits: readonly KnownOutfit[]): string {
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

/**
 * `f` with the search box's chips put back where they belong: typed kinds
 * into their lists (never into tags, whose names the backend respells),
 * patterns into `tagMatch`, the rest as tags. A `library:`, `model:` or
 * `workflow:` term sets that single field instead and leaves no chip. Pure.
 */
export function withSearchTerms(f: Filters, terms: readonly string[], ctx: SearchContext = {}): Filters {
  const next = {
    tags: [] as string[],
    tagMatch: [] as string[],
    character: [] as string[],
    lora: [] as string[],
    embedding: [] as string[],
    outfit: [] as string[],
    name: [] as string[],
    promptText: [] as string[],
  };
  let { libraryId, model, workflow, workflowSig } = f;
  const add = (list: string[], v: string) => {
    if (!list.includes(v)) list.push(v);
  };
  const outfits = ctx.outfits ?? [];
  const outfitNamed = (name: string) => {
    const lower = name.toLowerCase();
    return outfits.find((o) => o.name.toLowerCase() === lower);
  };
  const spelled = (list: readonly string[] | undefined, name: string) => {
    const lower = name.toLowerCase();
    return list?.find((k) => k.toLowerCase() === lower) ?? name;
  };
  // An outfit chip already in the filter keeps its id (a Default has no name
  // in the list): the term it shows maps back to it.
  const shown = new Map(f.outfit.map((id) => [RESOURCE_PREFIXES.outfit + outfitName(id, outfits), id]));
  for (const term of terms) {
    const typed = typedKind(term);
    // A bare `lora:` with no name yet is nothing to search for.
    if (typed && !typed.rest) continue;
    if (!typed) {
      if (isTagPattern(term)) {
        add(next.tagMatch, term.trim());
        continue;
      }
      // A plain name that is an outfit, and not a tag the library has.
      const o = outfitNamed(term.trim());
      if (o && !ctx.tags?.has(canonicalName(term))) add(next.outfit, o.id);
      else next.tags.push(term);
      continue;
    }
    const name = typed.rest;
    switch (typed.kind) {
      case "outfit": {
        const id = shown.get(term) ?? outfitNamed(name)?.id;
        if (id) add(next.outfit, id);
        break;
      }
      case "lora":
      case "embedding":
        add(next[typed.kind], spelled(ctx[typed.kind], name));
        break;
      case "character": {
        const key = canonicalName(name).toLowerCase();
        const c = ctx.characters?.find(
          (x) => x.tag.toLowerCase() === key || x.names.some((n) => canonicalName(n).toLowerCase() === key),
        );
        // Character tags are lower case; the server resolves an alias.
        add(next.character, c?.tag ?? key);
        break;
      }
      case "file":
        add(next.name, name);
        break;
      case "promptText":
        if (hasPromptText(name)) add(next.promptText, name);
        break;
      case "library": {
        const lower = name.toLowerCase();
        const lib = ctx.libraries?.find((l) => l.id === name || l.name.toLowerCase() === lower);
        if (lib) libraryId = lib.id;
        break;
      }
      case "model":
        model = spelled(ctx.model, name);
        break;
      case "workflow": {
        // By id (a picked row), else by a typed name.
        const lower = name.toLowerCase();
        const wf = ctx.workflows?.find((w) => w.id === name) ?? ctx.workflows?.find((w) => w.name.toLowerCase() === lower);
        if (wf) {
          workflow = wf.id;
          workflowSig = undefined;
        }
        break;
      }
    }
  }
  return { ...f, ...next, libraryId, model, workflow, workflowSig };
}
