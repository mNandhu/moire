/**
 * The three tag kinds as the frontend sees them. One `tags` array holds all
 * three: AI tags unprefixed (`1girl`), manual tags `manual:`-prefixed, prompt
 * tags `prompt:`-prefixed. Mirror of the backend's image_tags prefix helpers:
 * see CONTEXT.md › Tag.
 *
 * The prefixes were hardcoded in five places (this module, TagSearchInput,
 * TagsPage, ImageView and OverviewPage), each re-deriving the same three
 * predicates. They live here once.
 */

import type { TagSuggestion } from "./tagSuggest";

export const MANUAL_PREFIX = "manual:";
export const PROMPT_PREFIX = "prompt:";
/** The merged cross-source entry the gallery search emits (backend ANY_PREFIX). */
export const ANY_PREFIX = "any:";

export function isManual(raw: string): boolean {
  return raw.startsWith(MANUAL_PREFIX);
}

export function isPrompt(raw: string): boolean {
  return raw.startsWith(PROMPT_PREFIX);
}

/** AI tags are the unprefixed kind: neither manual nor prompt. */
export function isAiTag(raw: string): boolean {
  return !isManual(raw) && !isPrompt(raw);
}

/**
 * WD tagger entries whose underscore is part of the face, not a word gap.
 * Mirror of the backend's services/tags/names.py KAOMOJIS.
 */
export const KAOMOJIS = new Set([
  "0_0", "(o)_(o)", "+_+", "+-", "._.", "<o>_<o>", "<|>_<|>", "=_=", ">_<",
  "3_3", "6_9", ">_o", "@_@", "^_^", "o_o", "u_u", "x_x", "|_|", "||_||",
]);

/**
 * A stored tag's name without its kind prefix, in stored spelling. Tags are
 * stored Danbooru-style with underscores (`blue_eyes`); see
 * services/tags/names.py.
 */
export function tagName(raw: string): string {
  if (isManual(raw)) return raw.slice(MANUAL_PREFIX.length);
  if (isPrompt(raw)) return raw.slice(PROMPT_PREFIX.length);
  return raw;
}

/**
 * Library tags as composer suggestions: one row per bare name (an AI tag and
 * its prompt twin are one word in a prompt), counts summed.
 */
export function bareTagPool(tags: readonly TagSuggestion[]): TagSuggestion[] {
  const counts = new Map<string, number>();
  for (const t of tags) {
    const name = tagName(t._id);
    counts.set(name, (counts.get(name) ?? 0) + t.count);
  }
  return [...counts].map(([_id, count]) => ({ _id, count }));
}

/** Display form: no kind prefix, underscores read as spaces (kaomoji kept). */
export function formatTag(raw: string): string {
  const name = tagName(raw);
  return KAOMOJIS.has(name) ? name : name.replace(/_/g, " ");
}

/** Tags whose own spelling has prompt syntax in it: never a weight or a group. */
export const EMOTICONS = new Set([
  ...KAOMOJIS,
  ":d", ":o", ":3", ";d", ":<", ":p", ":q", ":t", ";)", ":>", ">:)", ":/",
  ";o", "d:", ":|", "3:", ";p", ">:(", ":>=", ";q", ":i", ";3", ":x", ";(",
  ">o<", "^^^", "+++", "\\m/", "\\o/", "\\n/", "\\||/", "...", "...?",
  "?", "!", "!?", "!!", "??",
]);

/** A stored term's tag and its weight: `fog:1.1` is fog at 1.1, `:3` a tag. */
export function splitWeight(term: string): { name: string; weight: number } {
  const m = EMOTICONS.has(term) ? null : /^(.+):(-?\d+(?:\.\d+)?)$/s.exec(term);
  return m ? { name: m[1], weight: Number(m[2]) } : { name: term, weight: 1 };
}

/** A prompt's word at a weight, `(fog:1.1)`; as it is at 1. The word is
 * already in prompt spelling (`escapeParens`). */
export function weighted(word: string, weight = 1): string {
  return weight === 1 ? word : `(${word}:${formatWeight(weight)})`;
}

/** A prompt weight as written and shown: two places at most (`1.1`, `1.05`). */
export function formatWeight(w: number): string {
  return String(Number(w.toFixed(2)));
}

/** The key a tag's description is filed under: bare, underscored, lowercase. */
export function descriptionKey(raw: string): string {
  return canonicalName(tagName(raw)).toLowerCase();
}

/** Whether Danbooru likely has a wiki page for the tag: the tagger's own tags
 * come from its vocabulary, and a described tag is one of its tags. A prompt
 * word or a name you made up isn't. */
export function onDanbooru(aiImages: number, description: string | undefined): boolean {
  return aiImages > 0 || !!description;
}

/** The tag's page on Danbooru's wiki. */
export function danbooruWikiUrl(raw: string): string {
  return `https://danbooru.donmai.us/wiki_pages/${encodeURIComponent(descriptionKey(raw))}`;
}

/**
 * Text to match a typed query against a tag's display form: `blue_eyes` and
 * `blue eyes` are the same tag, so either spelling finds it.
 */
export function tagQueryText(q: string): string {
  return q.replace(/_/g, " ").toLowerCase();
}

/** An image's prompt weights (`gen.prompt_weights`), keyed by term. */
export type PromptWeights = Readonly<Record<string, number>>;

/** A tag's prompt weight on an image, if it was prompted at one other than 1. */
function weightOf(raw: string, weights?: PromptWeights | null): number | undefined {
  return weights?.[tagName(raw).toLowerCase()];
}

// What ends a weighted group's inside: `:1.4` in `(x:1.4)`.
const GROUP_WEIGHT_END = /:\s*-?[0-9]*\.?[0-9]+\s*$/;

function isWeighted(inside: string): boolean {
  const m = GROUP_WEIGHT_END.exec(inside);
  return !!m && inside.slice(0, m.index).trim() !== "";
}

/** `text` with its parens escaped for ComfyUI, one already escaped left as
 * it is. A weighted group (`(x:1.4)`, `(a_(b):1.2)`) is prompt syntax, not
 * part of a name: its own pair is kept and only the parens inside it are
 * escaped. The backend's `services/tags/names.py` `escape_parens` is its
 * twin; both read `tests/fixtures/mirrored/escape_parens.json`. */
export function escapeParens(text: string): string {
  const bare: number[] = [];
  const keep = new Set<number>();
  const opens: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch !== "(" && ch !== ")") continue;
    bare.push(i);
    if (ch === "(") opens.push(i);
    else if (opens.length) {
      const start = opens.pop()!;
      if (isWeighted(text.slice(start + 1, i))) {
        keep.add(start);
        keep.add(i);
      }
    }
  }
  let out = "";
  let from = 0;
  for (const j of bare) {
    if (keep.has(j)) continue;
    out += `${text.slice(from, j)}\\`;
    from = j;
  }
  return out + text.slice(from);
}

/**
 * Tags as prompt text for pasting into ComfyUI / A1111: stored (underscore)
 * names, comma separated, each once, with `(` and `)` escaped, since bare parentheses
 * are emphasis syntax there (`hu_tao_\(genshin_impact\)`). A name the image
 * was prompted with at a weight goes out at it (`(smile:1.2)`).
 */
export function toPromptText(tags: readonly string[], weights?: PromptWeights | null): string {
  // An AI tag and its prompt twin (`blue_eyes`, `prompt:blue_eyes`) are one
  // word in a prompt: first occurrence wins.
  const names = [...new Set(tags.map(tagName))];
  // Only a name the prompt still names carries its weight, as in tagFlow.
  const prompted = new Set(tags.filter(isPrompt).map((t) => tagName(t).toLowerCase()));
  return names
    .map((n) => {
      const w = prompted.has(n.toLowerCase()) ? weightOf(n, weights) : undefined;
      return weighted(escapeParens(n), w);
    })
    .join(", ");
}

/**
 * Display form for a tag that may also be a merged `any:` search entry. Only
 * the gallery search deals in `any:`; everywhere else uses formatTag.
 */
export function formatSearchTag(raw: string): string {
  return formatTag(raw.startsWith(ANY_PREFIX) ? raw.slice(ANY_PREFIX.length) : raw);
}

export type PartitionedTags = {
  /** Unprefixed AI tags. */
  ai: string[];
  /** Raw `manual:`-prefixed tags (still prefixed; format for display). */
  manual: string[];
  /** Raw `prompt:`-prefixed tags. */
  prompt: string[];
};

/**
 * Split one `tags` array into its three kinds, preserving order within each.
 * AI and prompt tags may overlap (`1girl` and `prompt:1girl` coexist); they
 * are distinct kinds and are never deduped against each other.
 */
export function partitionTags(tags: readonly string[] = []): PartitionedTags {
  const out: PartitionedTags = { ai: [], manual: [], prompt: [] };
  for (const t of tags) {
    if (isManual(t)) out.manual.push(t);
    else if (isPrompt(t)) out.prompt.push(t);
    else out.ai.push(t);
  }
  return out;
}

/** What the tagger stored alongside an image's AI tags: [tag, confidence]. */
export type AiTagMeta = {
  general_tags?: [string, number][];
  character_tags?: [string, number][];
};

export type TagKind = "character" | "ai" | "manual" | "prompt";

export type FlowTag = {
  /** The stored tag, as used for filtering. */
  raw: string;
  label: string;
  kind: TagKind;
  /** Tagger confidence (0-1), for AI and character tags when known. */
  confidence?: number;
  /** The image's other stored kinds of this same name (yours, prompt),
   * which are not listed again. */
  also?: ("manual" | "prompt")[];
  /** Its prompt weight, when prompted at one other than 1: on the prompt
   * tag, or on the entry its prompt twin is folded into. */
  weight?: number;
  /** A prompt tag the tagger's word list doesn't have: it can never see it. */
  blind?: boolean;
};

/**
 * One image's tags in reading order for the image view: characters, then AI
 * tags most confident first, then the user's own, then prompt tags. Each name
 * is listed once, where it first appears in that order (an AI tag keeps its
 * confidence); the later kinds it also has go in `also`. Reading, it is one
 * word whichever kinds stored it. A prompted name carries its prompt weight
 * wherever it is listed.
 */
export function tagFlow(
  tags: readonly string[] = [],
  ai?: AiTagMeta | null,
  weights?: PromptWeights | null,
  blind?: readonly string[] | null,
): FlowTag[] {
  const conf = new Map<string, number>();
  for (const [t, p] of ai?.general_tags ?? []) conf.set(t, p);
  const characters = new Set<string>();
  for (const [t, p] of ai?.character_tags ?? []) {
    conf.set(t, p);
    characters.add(t);
  }
  const { ai: aiTags, manual, prompt } = partitionTags(tags);
  // Matched case-blind: a stored name keeps its case.
  const fold = (raw: string) => tagName(raw).toLowerCase();
  const mine = new Set(manual.map(fold));
  const prompted = new Set(prompt.map(fold));
  const unseeable = new Set((blind ?? []).map((t) => t.toLowerCase()));
  const alsoOf = (raw: string, kinds: readonly ("manual" | "prompt")[]) => {
    const also = kinds.filter((k) => (k === "manual" ? mine : prompted).has(fold(raw)));
    const weight = prompted.has(fold(raw)) ? weightOf(raw, weights) : undefined;
    return { ...(also.length ? { also } : {}), ...(weight !== undefined ? { weight } : {}) };
  };
  const aiFlow = aiTags.map(
    (raw): FlowTag => ({
      raw,
      label: formatTag(raw),
      kind: characters.has(raw) ? "character" : "ai",
      confidence: conf.get(raw),
      ...alsoOf(raw, ["manual", "prompt"]),
    }),
  );
  // Stable sort: characters first, then by confidence; unknown confidence
  // keeps its stored position after the known ones.
  const rank = (t: FlowTag) => (t.kind === "character" ? 0 : 1);
  aiFlow.sort(
    (a, b) => rank(a) - rank(b) || (b.confidence ?? -1) - (a.confidence ?? -1),
  );
  const tagged = new Set(aiTags.map(fold));
  return [
    ...aiFlow,
    ...manual
      .filter((raw) => !tagged.has(fold(raw)))
      .map((raw): FlowTag => ({ raw, label: formatTag(raw), kind: "manual", ...alsoOf(raw, ["prompt"]) })),
    ...prompt
      .filter((raw) => !tagged.has(fold(raw)) && !mine.has(fold(raw)))
      .map((raw): FlowTag => ({
        raw,
        label: formatTag(raw),
        kind: "prompt",
        ...alsoOf(raw, []),
        ...(unseeable.has(fold(raw)) ? { blind: true } : {}),
      })),
  ];
}

/** How a tag sits between the prompt and what the tagger saw. */
export type TagGroup = "matched" | "unprompted" | "missed" | "mine";

/**
 * An image's flow tags split by prompt adherence: tags the prompt asked for
 * and the tagger saw, ones it saw unasked, prompt tags it didn't see, and
 * the user's own. Only meaningful when the image has both AI and prompt
 * tags; otherwise null (one kind alone has nothing to compare). Order
 * within each group is the flow's.
 */
export function adherenceGroups(tags: readonly FlowTag[]): Record<TagGroup, FlowTag[]> | null {
  const seen = (t: FlowTag) => t.kind === "ai" || t.kind === "character";
  if (!tags.some(seen) || !tags.some((t) => t.kind === "prompt" || t.also?.includes("prompt"))) return null;
  const out: Record<TagGroup, FlowTag[]> = { matched: [], unprompted: [], missed: [], mine: [] };
  for (const t of tags) {
    if (seen(t)) out[t.also?.includes("prompt") ? "matched" : "unprompted"].push(t);
    // Your tag the prompt also names is still a prompted tag not seen.
    else out[t.kind === "prompt" || t.also?.includes("prompt") ? "missed" : "mine"].push(t);
  }
  return out;
}


/**
 * Bare manual-tag names for a bulk edit, from TagSearchInput chips: a picked
 * suggestion arrives as its stored `manual:` id, a typed one as plain text.
 * The backend adds the prefix, so strip it; trim and dedupe.
 */
export function bulkTagNames(chips: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const chip of chips) {
    const name = (isManual(chip) ? chip.slice(MANUAL_PREFIX.length) : chip).trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Mirror of the backend's canonical_name: trimmed, whitespace runs as one
 * underscore. Lora tokens (`<lora:...>`) pass through. */
/** `yuzuriha_\\(jigokuraku\\)` -> `yuzuriha_(jigokuraku)`: a name copied out
 * of a prompt keeps ComfyUI's paren escapes, which no stored tag has. */
export function unescapeParens(name: string): string {
  return name.replace(/\\([()])/g, "$1");
}

export function canonicalName(name: string): string {
  const s = name.trim();
  return s.startsWith("<") ? s : s.replace(/\s+/g, "_");
}

export type RenamePlan =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** The stored tag the source becomes. */
      target: string;
      /** The target when it already exists: this is a merge. */
      existing?: { _id: string; count: number };
    };

/**
 * What renaming stored tag `raw` to the typed `to` would do, for the dialog
 * preview. Mirrors services/tags/rename.py: the kind is kept, AI tags are
 * refused, prompt names are lowercase, and the same name in another spelling
 * is no rename at all.
 */
export function planRename(
  raw: string,
  to: string,
  known: readonly { _id: string; count: number }[],
): RenamePlan {
  if (isAiTag(raw)) return { ok: false, reason: "AI tags can't be renamed" };
  const prompt = isPrompt(raw);
  const typed = tagName(to.trim());
  const name = canonicalName(prompt ? typed.toLowerCase() : typed);
  if (!name) return { ok: false, reason: "Type a new name" };
  const target = (prompt ? PROMPT_PREFIX : MANUAL_PREFIX) + name;
  if (target === raw) return { ok: false, reason: "That's the current name" };
  const existing = known.find((t) => t._id === target);
  return existing ? { ok: true, target, existing } : { ok: true, target };
}

/** Tags a rename of `raw` can merge into: the others of its own kind. None for
 * an AI tag, which planRename refuses. */
export function renameOptions<T extends { _id: string }>(raw: string, known: readonly T[]): T[] {
  if (isAiTag(raw)) return [];
  const sameKind = isPrompt(raw) ? isPrompt : isManual;
  return known.filter((t) => t._id !== raw && sameKind(t._id));
}
