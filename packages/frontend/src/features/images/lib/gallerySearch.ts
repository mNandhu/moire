// The gallery search box's suggestions: tags, and everything else the box
// can find (characters, a library, files by name, loras, embeddings,
// outfits, checkpoints, every tag holding the text), each row saying where
// it comes from. Pure.

import { fuzzyRank } from "@/lib/fuzzy";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { ANY_PREFIX, formatTag, tagName } from "@/features/tags/lib/tags";
import {
  RESOURCE_PREFIXES,
  TERM_KINDS,
  containsPattern,
  isTagPattern,
  patternMatcher,
  typedKind,
} from "@/features/tags/lib/searchTerms";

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
  /** Terms already chosen, not offered again. */
  selected: ReadonlySet<string>;
};

export const MAX_ROWS = 10;
// Rows kept for each other kind when tags also match: a long tag list
// mustn't hide them.
const KIND_ROWS = 2;
// A partial match lists this many of the tags it covers.
const PARTIAL_EXAMPLES = 3;

/** Either spelling, any case: `Hu Tao` is `hu_tao`. */
const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, " ").trim();
const bare = (id: string) => tagName(id.startsWith(ANY_PREFIX) ? id.slice(ANY_PREFIX.length) : id);

/** Whether `text` is what the box should ask the image search about. */
export function fileQuery(text: string): string | null {
  const q = text.trim();
  const typed = typedKind(q);
  const asked = typed ? (typed.kind === "file" ? typed.rest : "") : isTagPattern(q) ? "" : q;
  return asked.length >= 2 ? asked : null;
}

/**
 * The rows for typed text. A tag spelled exactly as typed leads; then
 * "every tag holding it" (a partial match, when more than one tag does),
 * characters whose name holds it, the other tags, then libraries, loras,
 * embeddings, outfits and checkpoints, and last the file-name row (the
 * image search answers after the rest, so it lands where it moves no row).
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
    const prefix = TERM_KINDS[kind].prefix;
    const ofKind = src.resources.filter((r) => r._id.startsWith(prefix));
    const rows = rest
      ? fuzzyRank(rest, ofKind, (r) => r._id.slice(prefix.length), MAX_ROWS)
      : [...ofKind].sort((a, b) => b.count - a.count).slice(0, MAX_ROWS);
    return fresh(rows.map((r) => withSource(r)));
  }
  if (isTagPattern(q)) return fresh([partialRow(q, src.tags, 1)].filter((r) => r !== null));

  const chars = fresh(characterRows(q, src.characters)).slice(0, KIND_ROWS);
  const charNames = new Set(chars.flatMap((c) => src.characters.find((x) => c._id === RESOURCE_PREFIXES.character + x.tag)?.names.map(norm) ?? []));
  const tags = src.tagRows.filter((t) => !charNames.has(norm(bare(t._id)))).map((t) => ({ ...t, source: "Tag" }));
  const exact = tags.length && norm(bare(tags[0]._id)) === norm(q) ? tags.slice(0, 1) : [];
  const partial = fresh([partialRow(q, src.tags, 2, charNames)].filter((r) => r !== null));
  const libs = fresh(libraryRows(q, src.libraries)).slice(0, KIND_ROWS);
  const res = fresh(
    fuzzyRank(q, src.resources, (r) => r._id.slice(r._id.indexOf(":") + 1), KIND_ROWS).map((r) => withSource(r)),
  );
  const file = fresh(fileRow(q, src.files));
  const fixed = exact.length + partial.length + chars.length + libs.length + res.length + file.length;
  const rest = tags.slice(exact.length, exact.length + Math.max(0, MAX_ROWS - fixed));
  return [...exact, ...partial, ...chars, ...rest, ...libs, ...res, ...file];
}

/** A resource row with its kind said on it. */
function withSource(r: TagSuggestion): TagSuggestion {
  const kind = typedKind(r._id)?.kind;
  return kind ? { ...r, source: TERM_KINDS[kind].label } : r;
}

/** Every tag `q` (a pattern, or text a tag holds) matches, as one row, when
 * at least `min` distinct tags do besides the names of characters already
 * offered (`shown`, in `norm` form); its detail names the commonest. */
function partialRow(
  q: string,
  tags: readonly TagSuggestion[],
  min: number,
  shown: ReadonlySet<string> = new Set(),
): TagSuggestion | null {
  const pattern = q.includes("*") ? q : containsPattern(q);
  if (!isTagPattern(pattern)) return null;
  const test = patternMatcher(pattern);
  const counts = new Map<string, number>();
  for (const t of tags) {
    const name = bare(t._id);
    if (test(name)) counts.set(name, Math.max(counts.get(name) ?? 0, t.count));
  }
  if ([...counts.keys()].filter((n) => !shown.has(norm(n))).length < min) return null;
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, PARTIAL_EXAMPLES).map(([n]) => formatTag(n));
  const more = counts.size - top.length;
  return {
    _id: pattern,
    count: 0,
    source: "Partial",
    label: q.includes("*") ? q : formatTag(q),
    detail: `${counts.size.toLocaleString()} ${counts.size === 1 ? "tag" : "tags"}: ${top.join(", ")}${more > 0 ? ", …" : ""}`,
  };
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

/** Libraries whose name holds `q` (all of them for an empty one). */
function libraryRows(q: string, libraries: readonly SearchLibrary[]): TagSuggestion[] {
  const needle = norm(q);
  return libraries
    .filter((l) => norm(l.name).includes(needle))
    .map((l) => ({ _id: RESOURCE_PREFIXES.library + l.name, count: l.count, source: TERM_KINDS.library.label, label: l.name }));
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
