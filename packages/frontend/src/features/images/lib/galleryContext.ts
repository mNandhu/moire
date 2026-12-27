// The gallery's filter as a name for the image view's corner (see
// lib/viewContext). Pure.

import { outfitName, type KnownOutfit } from "@/features/tags/lib/searchTerms";
import { formatTag } from "@/features/tags/lib/tags";
import { KIND_PREFIX, TAG_NAMED, tryParseQuery, type QueryNode, type Term } from "./query";
import { shownName, type NameOf } from "@/features/metadata/lib/modelNames";

type Names = { outfits: readonly KnownOutfit[]; nameOf: NameOf };

/** One term as its chip reads: a tag (of any source) or character spelled
 * with spaces, an outfit by name, the rest as typed. */
function termName(t: Term, { outfits, nameOf }: Names): string {
  if (TAG_NAMED.has(t.kind) || t.kind === "character") return formatTag(t.value);
  if (t.kind === "outfit") return outfitName(t.value, outfits);
  if (t.kind === "lora" || t.kind === "embedding") return `${t.kind}:${nameOf(t.kind, t.value)}`;
  return KIND_PREFIX[t.kind] ? `${KIND_PREFIX[t.kind]}:${t.value}` : t.value;
}

/** A query node in words; `nested` brackets an AND or OR inside another. */
function describe(node: QueryNode, names: Names, nested = false): string {
  switch (node.type) {
    case "term":
      return termName(node, names);
    case "not":
      return `not ${describe(node.child, names, true)}`;
    case "and":
    case "or": {
      const s = node.children.map((c) => describe(c, names, true)).join(node.type === "or" ? " or " : " ");
      return nested ? `(${s})` : s;
    }
  }
}

/**
 * What the gallery shows, in a line: the library tab it is on, the batch
 * it is drilled into, its search query (each top-level AND term a part),
 * then its filter chips. Undefined for the whole library, which needs no name.
 */
export function galleryContext(
  q: string,
  chips: readonly { label: string }[],
  { library, batch = false, outfits = [], nameOf = (_, file) => shownName(file) }: { library?: string; batch?: boolean } & Partial<Names> = {},
): string | undefined {
  const parsed = tryParseQuery(q);
  const node = parsed.error ? null : parsed.node;
  const names = { outfits, nameOf };
  const search = !node ? (q.trim() ? [q.trim()] : []) : node.type === "and" ? node.children.map((c) => describe(c, names)) : [describe(node, names)];
  const parts = [...(library ? [library] : []), ...(batch ? ["Batch"] : []), ...search, ...chips.map((c) => c.label)];
  return parts.length ? parts.join(" · ") : undefined;
}
