// The gallery search box's suggestions: tags, and everything else the box
// can find (characters, a library, files by name, loras, embeddings,
// outfits, checkpoints, workflows, every tag holding the text), each row saying where
// it comes from. Pure.

import { plural } from "@/lib/format";
import { fuzzyRank } from "@/lib/fuzzy";
import { sourceOf, type TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { ANY_PREFIX, formatTag, tagName } from "@/features/tags/lib/tags";
import {
  RESOURCE_PREFIXES,
  TERM_KINDS,
  containsPattern,
  isTagPattern,
  patternMatcher,
  rowTerm,
  typedKind,
} from "@/features/tags/lib/searchTerms";
import { levelLabel, type LevelTerm } from "@/features/tags/lib/sensitivity";
import { term, termText } from "./query";

export type SearchCharacter = { tag: string; names: readonly string[]; label: string; count: number };
export type SearchLibrary = { id: string; name: string; count: number };
type FileHit = { name: string; folder: string };

export type GallerySources = {
  /** The tag rows for the text, ranked (`rankSuggestions`, no resources). */
  tagRows: readonly TagSuggestion[];
  /** Every known tag, for what a partial match covers. */
  tags: readonly TagSuggestion[];
  /** Loras, embeddings, outfits and checkpoints, ids `lora:name` etc. */
  resources: readonly TagSuggestion[];
  characters: readonly SearchCharacter[];
  libraries: readonly SearchLibrary[];
  /** Images whose file name holds the text (the image search), once in. */
  files?: readonly FileHit[];
  /** Images whose prompt holds the text (the prompt search), once in. */
  prompts?: readonly { snippet: string }[];
  /** The levels a `level:` term can find (`levelChoices`). */
  levels?: readonly LevelTerm[];
  /** Terms already chosen, not offered again. */
  selected: ReadonlySet<string>;
};

export const MAX_ROWS = 12;
// Rows each kind is promised when others also match: a long tag list
// mustn't hide them. Rows a kind leaves unused go to the others.
const KIND_ROWS = 2;
// A partial match lists this many of the tags it covers.
const PARTIAL_EXAMPLES = 3;

/** Either spelling, any case: `Hu Tao` is `hu_tao`. */
const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, " ").trim();
const bare = (id: string) => tagName(id.startsWith(ANY_PREFIX) ? id.slice(ANY_PREFIX.length) : id);

// Letters typed before the server is asked: the prompt search reads every
// prompt, so it waits for a third.
const SERVER_MIN = { file: 2, promptText: 3 } as const;

/** What the box should ask the server's `kind` search (file names, or
 * prompt text) about for `text`, or null. */
export function serverQuery(text: string, kind: "file" | "promptText"): string | null {
  const q = text.trim();
  const typed = typedKind(q);
  const asked = typed ? (typed.kind === kind ? typed.rest : "") : isTagPattern(q) ? "" : q;
  return asked.length >= SERVER_MIN[kind] ? asked : null;
}

/** What finds a row: the name it shows, and a model's file name too. */
const textsOf = (r: TagSuggestion): string | string[] => {
  const id = r._id.slice(r._id.indexOf(":") + 1);
  return r.label == null ? id : r._id.startsWith(RESOURCE_PREFIXES.workflow) ? r.label : [r.label, id];
};

/**
 * The rows for typed text. A tag spelled exactly as typed leads; then
 * "every tag holding it" (a partial match, unless it only repeats a tag row),
 * characters whose name holds it, the other tags, then libraries, loras,
 * embeddings, outfits and checkpoints, and last the file-name and prompt
 * rows (the server answers after the rest, so they land where they move no
 * row).
 * A character's own names aren't repeated as tag rows. Typing a kind
 * (`char:`, `library:`, `file:`…) lists only that kind. Pure.
 */
export function gallerySuggestions(text: string, src: GallerySources): TagSuggestion[] {
  const q = text.trim();
  if (!q) return [];
  const fresh = <T extends TagSuggestion>(rows: T[]) => rows.filter((r) => !src.selected.has(r._id));
  const typed = typedKind(q);
  if (typed) {
    const { kind, rest } = typed;
    if (kind === "character") return fresh(characterRows(rest, src.characters)).slice(0, MAX_ROWS);
    if (kind === "library") return fresh(libraryRows(rest, src.libraries)).slice(0, MAX_ROWS);
    if (kind === "file") return fresh(fileRow(rest, src.files));
    if (kind === "promptText") return fresh(promptRow(rest, src.prompts));
    if (kind === "level") return fresh(levelRows(rest, src.levels));
    const prefix = TERM_KINDS[kind].prefix;
    const ofKind = src.resources.filter((r) => r._id.startsWith(prefix));
    const rows = rest
      ? fuzzyRank(rest, ofKind, textsOf, MAX_ROWS)
      : [...ofKind].sort((a, b) => b.count - a.count).slice(0, MAX_ROWS);
    return fresh(rows.map((r) => withSource(r)));
  }
  if (isTagPattern(q)) {
    const typed = partialMatch(q, src.tags);
    return typed ? fresh([typed.row]) : [];
  }

  const chars = fresh(characterRows(q, src.characters)).slice(0, MAX_ROWS);
  const charNames = new Set(chars.flatMap((c) => src.characters.find((x) => c._id === RESOURCE_PREFIXES.character + x.tag)?.names.map(norm) ?? []));
  const tags = src.tagRows.filter((t) => !charNames.has(norm(bare(t._id)))).map((t) => ({ ...t, source: "Tag" }));
  const exact = tags.length && norm(bare(tags[0]._id)) === norm(q) ? tags.slice(0, 1) : [];
  const libs = fresh(libraryRows(q, src.libraries)).slice(0, MAX_ROWS);
  const res = fresh([
    ...fuzzyRank(q, src.resources, textsOf, MAX_ROWS).map((r) => withSource(r)),
    // A level only once its name is plain: `gen` is more likely a tag.
    ...(norm(q).length >= LEVEL_MIN ? levelRows(q, src.levels) : []),
  ]);
  const server = fresh([...fileRow(q, src.files), ...promptRow(q, src.prompts)]);
  const lay = (partial: TagSuggestion[]) => {
    const [shownChars, rest, shownLibs, shownRes] = shareRows(
      // Tags first, so a common word still lists its tags before more libraries.
      [chars, tags.slice(exact.length), libs, res],
      [1, 0, 2, 3],
      MAX_ROWS - exact.length - partial.length - server.length,
    );
    return [...exact, ...partial, ...shownChars, ...rest, ...shownLibs, ...shownRes, ...server];
  };
  // The partial match, unless the one tag it covers is listed anyway: then
  // it would only repeat that row.
  const partial = partialMatch(q, src.tags, charNames);
  // `level` (or `lev`) typed bare: every level, ahead of rows that only
  // match it loosely (`sleeveless`), unless something holds the text.
  if (namesLevelKind(q)) {
    const needle = norm(q);
    const holds = (r: TagSuggestion) => norm(r.label ?? r._id.slice(r._id.indexOf(":") + 1)).includes(needle);
    if (!partial && !chars.length && !libs.length && !res.some(holds) && !server.length) {
      return [...fresh(levelRows("", src.levels)), ...lay([])].slice(0, MAX_ROWS);
    }
  }
  if (!partial || src.selected.has(partial.row._id)) return lay([]);
  if (partial.names.length === 1) {
    const without = lay([]);
    const only = norm(partial.names[0]);
    if (without.some((r) => r.source === "Tag" && norm(bare(r._id)) === only)) return without;
  }
  return lay([partial.row]);
}

/** `lists` cut to share `budget` rows: each gets up to KIND_ROWS, then the
 * rows left over go to the lists in `order` (indexes), each taking all it
 * can. Pure. */
function shareRows<T>(lists: readonly (readonly T[])[], order: readonly number[], budget: number): T[][] {
  const take = lists.map((l) => Math.min(l.length, KIND_ROWS));
  let left = budget - take.reduce((a, b) => a + b, 0);
  for (const i of order) {
    const more = Math.max(0, Math.min(lists[i].length - take[i], left));
    take[i] += more;
    left -= more;
  }
  return lists.map((l, i) => l.slice(0, take[i]));
}

/** A resource row with its kind said on it. */
function withSource(r: TagSuggestion): TagSuggestion {
  const kind = typedKind(r._id)?.kind;
  return kind ? { ...r, source: TERM_KINDS[kind].label } : r;
}

/** Every tag `q` (a pattern, or text a tag holds) matches, as one row (its
 * detail names the commonest), with the names it covers besides those of
 * characters already offered (`shown`, in `norm` form); null when that
 * leaves none. */
function partialMatch(
  q: string,
  tags: readonly TagSuggestion[],
  shown: ReadonlySet<string> = new Set(),
): { row: TagSuggestion; names: string[] } | null {
  const pattern = q.includes("*") ? q : containsPattern(q);
  if (!isTagPattern(pattern)) return null;
  const test = patternMatcher(pattern);
  const counts = new Map<string, number>();
  for (const t of tags) {
    const name = bare(t._id);
    if (test(name)) counts.set(name, Math.max(counts.get(name) ?? 0, t.count));
  }
  const names = [...counts.keys()].filter((n) => !shown.has(norm(n)));
  if (!names.length) return null;
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, PARTIAL_EXAMPLES).map(([n]) => formatTag(n));
  const more = counts.size - top.length;
  const row = {
    _id: pattern,
    count: 0,
    source: "Partial",
    label: q.includes("*") ? q : formatTag(q),
    detail: `${plural(counts.size, "tag")}: ${top.join(", ")}${more > 0 ? ", …" : ""}`,
  };
  return { row, names };
}

/** Characters any of whose names holds `q` (all of them, most images first,
 * for an empty `q`); names starting with it first. */
function characterRows(q: string, characters: readonly SearchCharacter[]): TagSuggestion[] {
  const needle = norm(q);
  const rank = (c: SearchCharacter) => {
    const names = [c.label, c.tag, ...c.names].map(norm);
    if (names.some((n) => n.startsWith(needle))) return 0;
    return names.some((n) => n.includes(needle)) ? 1 : -1;
  };
  return characters
    .map((c) => ({ c, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || b.c.count - a.c.count)
    .map(({ c }) => ({
      _id: RESOURCE_PREFIXES.character + c.tag,
      count: c.count,
      source: TERM_KINDS.character.label,
      label: c.label,
    }));
}

/** Libraries whose name holds `q` (all of them for an empty one), in
 * natural order. */
function libraryRows(q: string, libraries: readonly SearchLibrary[]): TagSuggestion[] {
  const needle = norm(q);
  const starts = (l: SearchLibrary) => (norm(l.name).startsWith(needle) ? 0 : 1);
  return libraries
    .filter((l) => norm(l.name).includes(needle))
    // Names starting with it first, then as people count: 2 before 10.
    .sort((a, b) => starts(a) - starts(b) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((l) => ({ _id: RESOURCE_PREFIXES.library + l.name, count: l.count, source: TERM_KINDS.library.label, label: l.name }));
}

// Letters of a level's name typed before it is offered among the other rows.
const LEVEL_MIN = 4;
// Letters of the word `level` typed before it lists the levels.
const LEVEL_KIND_MIN = 3;

/** Whether `q` is the start of the word `level` (`lev`, `level`). */
const namesLevelKind = (q: string) => {
  const n = norm(q);
  return n.length >= LEVEL_KIND_MIN && "level".startsWith(n);
};

/** The levels whose name starts with `q` (every one for an empty `q`), in
 * level order. */
function levelRows(q: string, levels: GallerySources["levels"]): TagSuggestion[] {
  const needle = norm(q);
  return (levels ?? [])
    .filter((l) => l.startsWith(needle))
    .map((l) => ({ _id: RESOURCE_PREFIXES.level + l, count: 0, source: TERM_KINDS.level.label, label: levelLabel(l) }));
}

/** "Prompts holding `q`", once the prompt search has found any: the
 * newest one's words around it. */
function promptRow(q: string, prompts: readonly { snippet: string }[] | undefined): TagSuggestion[] {
  if (!q || !prompts?.length) return [];
  return [
    {
      _id: RESOURCE_PREFIXES.promptText + q,
      count: 0,
      source: TERM_KINDS.promptText.label,
      label: q,
      detail: prompts[0].snippet,
    },
  ];
}

/** "File names holding `q`", once the image search has found any. */
function fileRow(q: string, files: readonly FileHit[] | undefined): TagSuggestion[] {
  if (!q || !files?.length) return [];
  const shown = files.slice(0, 2).map((f) => f.name);
  return [
    {
      _id: RESOURCE_PREFIXES.file + q,
      count: 0,
      source: TERM_KINDS.file.label,
      label: q,
      detail: `${shown.join(", ")}${files.length > shown.length ? ", …" : ""}`,
    },
  ];
}

/**
 * The row Enter starts on in `rows` (as shown, folded sections left out).
 * The first, unless it is the partial match and a tag or character row
 * spells out what was typed so far (`long hai` → long hair): mid-word, the
 * tag is what's meant. Shift+Enter still takes the partial match
 * (`typedPattern`). Pure.
 */
export function enterRow(text: string, rows: readonly TagSuggestion[]): number {
  const q = norm(text);
  if (!q || rows[0]?.source !== "Partial") return 0;
  const i = rows.findIndex(
    (r) => (r.source === "Tag" || r.source === TERM_KINDS.character.label) && norm(r.label ?? bare(r._id)).startsWith(q),
  );
  return i < 0 ? 0 : i;
}

/** What Shift+Enter searches for: the partial match among `rows`, else
 * "tags containing" the text when that is a pattern the search takes;
 * nothing for a typed kind (`lora:…`). Pure. */
export function typedPattern(text: string, rows: readonly TagSuggestion[]): string | null {
  const partial = rows.find((r) => r.source === "Partial");
  if (partial) return partial._id;
  const q = text.trim();
  if (typedKind(q)) return null;
  const pattern = q.includes("*") ? q : containsPattern(q);
  return isTagPattern(pattern) ? pattern : null;
}

// Rows a space doesn't end: a file name or prompt words run on (`filler 04`).
const PHRASE_SOURCES = new Set<string>([TERM_KINDS.file.label, TERM_KINDS.promptText.label]);

/**
 * Whether a space typed after `text` (the term being typed, its `-` / `(`
 * set aside) stays in it rather than ending it: unless a row other than a
 * file or prompt one starts with it (`blue_hair`, a character), it runs on
 * while a file or prompt row matches, or while the server is still asked
 * (`pending`). An operator, a pattern or another kind (`lora:`) always
 * ends at the space. Pure.
 */
export function keepsTyping(text: string, rows: readonly TagSuggestion[], pending: boolean): boolean {
  const q = text.trim();
  if (!q || /^(or|and|not)$/i.test(q) || /[()]$/.test(q) || isTagPattern(q)) return false;
  const typed = typedKind(q);
  if (typed && typed.kind !== "file" && typed.kind !== "promptText") return false;
  const phrase = (r: TagSuggestion) => PHRASE_SOURCES.has(r.source ?? "");
  const named = norm(q);
  if (rows.some((r) => !phrase(r) && r.source !== "Partial" && norm(r.label ?? bare(r._id)).startsWith(named))) return false;
  return rows.some(phrase) || pending;
}

/**
 * A run-on phrase (`keepsTyping`: a file name or prompt words typed past a
 * space) committed whole, as one quoted term: its typed kind (`file:`,
 * `in-prompt:`), else the first file or prompt row's. Null when `text`
 * isn't one, or no such row is left (then the words are tags). Pure.
 */
export function phraseTerm(text: string, rows: readonly TagSuggestion[]): string | null {
  const q = text.trim();
  if (q.includes('"') || !/\s/.test(q)) return null;
  const typed = typedKind(q);
  if (typed) {
    if (!typed.rest) return null;
    if (typed.kind === "file") return termText(term("file", typed.rest));
    if (typed.kind === "promptText") return termText(term("in_prompt", typed.rest));
    return null;
  }
  const row = rows.find((r) => PHRASE_SOURCES.has(r.source ?? ""));
  return row ? termText(term(rowTerm(row._id).kind, q)) : null;
}

/** The rows grouped by source, each group where its first row was (so the
 * row Enter takes leads), and every group with its row count. Pure. */
export function bySource(rows: readonly TagSuggestion[]): {
  rows: TagSuggestion[];
  sections: { source: string; count: number }[];
} {
  const groups = new Map<string, TagSuggestion[]>();
  for (const r of rows) {
    const k = sourceOf(r);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  return {
    rows: [...groups.values()].flat(),
    sections: [...groups].map(([source, g]) => ({ source, count: g.length })),
  };
}
