/**
 * The Tags page's pure logic: which tags show, in what order and section,
 * where a tag links, how its detail reads (months, workflows, renames) and
 * what a rename or merge rule write says when it lands.
 * The page itself only wires these to queries and markup.
 */
import { plural } from "@/lib/format";
import type { TagRenameResult } from "./queries";
import { ANY_PREFIX, MANUAL_PREFIX, PROMPT_PREFIX, formatTag, formatWeight, tagQueryText } from "./tags";
import { workflowFilterName, type WorkflowFamily } from "@/features/metadata/lib/workflows";
import { term, type Term } from "@/features/images/lib/query";

export type TagSource = "all" | "ai" | "prompt" | "manual";
export type TagSort = "count" | "name" | "recent";
export type TagView = "grid" | "list";
type TagCategory = "character" | "general";

/** One entry of `/tags/browse`: a tag name, its sources merged. */
export type BrowseTag = {
  tag: string;
  count: number;
  category: TagCategory;
  /** Newest file time (seconds) of an image with the tag. */
  last_used: number | null;
  thumb_image_id: string | null;
  thumb_url: string | null;
  /** Where the user centred the cover, 0..1 from the left and top. */
  focus?: [number, number] | null;
};

/** A tag's prompt weights over the images that prompted it: lowest, highest,
 * the most common, and how many of the `prompted` images weighted it. */
export type WeightSpread = { min: number; max: number; mode: number; weighted: number; prompted: number };

/** "0.8 to 1.4, mostly 1.2", or "always 1.2" when it never varies. */
export function weightSpreadText(s: WeightSpread): string {
  if (s.min === s.max) return `always ${formatWeight(s.min)}`;
  return `${formatWeight(s.min)} to ${formatWeight(s.max)}, mostly ${formatWeight(s.mode)}`;
}

/** `/tags/detail`: what the side panel shows for one tag. */
export type TagDetail = {
  tag: string;
  count: number;
  category: TagCategory;
  first_used: number | null;
  last_used: number | null;
  sources: Record<Exclude<TagSource, "all">, number>;
  /** Images per calendar month ("2026-03"), months with none left out. */
  months: Array<{ month: string; count: number }>;
  /** Loras, most used first, with their average weight. */
  loras: Array<{ name: string; count: number; strength: number | null }>;
  /** Embeddings in the positive prompt, most used first. */
  embeddings: Array<{ name: string; count: number }>;
  /** Images per workflow signature and the Generator that queued them, if
   * Moiré did. */
  workflows: Array<{ sig: string; generator?: string | null; count: number }>;
  /** The prompt weights it was written at; null when no prompt weighted it. */
  weights: WeightSpread | null;
  /** Tags on the same images, most shared first, boilerplate included. */
  related: Array<{ tag: string; count: number }>;
  thumb_image_id: string | null;
  thumb_url: string | null;
  /** The cover shown: the pinned image, else the mosaic's first. */
  cover_image_id?: string | null;
  cover_url?: string | null;
  /** The cover image's width / height. */
  aspect?: number | null;
  focus?: [number, number] | null;
};

export const SOURCE_LABEL: Record<TagSource, string> = {
  all: "All sources",
  ai: "AI",
  prompt: "Prompt",
  manual: "Manual",
};

export const SORT_LABEL: Record<TagSort, string> = {
  count: "Most images",
  name: "Name",
  recent: "Recently used",
};

/** The search term a Tags page entry opens the gallery with: the same
 * images it counts. */
export function tagTerm(tag: string, source: TagSource): Term {
  return term(source === "all" ? "tag" : source === "prompt" ? "prompt" : source === "manual" ? "manual" : "ai", tag);
}

/** The tag id a Tags page entry stands for (its samples' key). */
export function galleryTag(tag: string, source: TagSource): string {
  if (source === "all") return `${ANY_PREFIX}${tag}`;
  if (source === "prompt") return `${PROMPT_PREFIX}${tag}`;
  if (source === "manual") return `${MANUAL_PREFIX}${tag}`;
  return tag;
}

// A row's lowercase display name and its word-break-free form, once per row object.
const names = new WeakMap<BrowseTag, { name: string; squeezed: string }>();
function namesOf(r: BrowseTag) {
  let n = names.get(r);
  if (!n) {
    const name = formatTag(r.tag).toLowerCase();
    n = { name, squeezed: name.replace(/[\s-]+/g, "") };
    names.set(r, n);
  }
  return n;
}

/** Tags matching the search box, boilerplate dropped unless asked for. */
export function filterTags(
  rows: readonly BrowseTag[],
  query: string,
  isBoilerplate: ((tag: string) => boolean) | null,
): BrowseTag[] {
  const needle = tagQueryText(query.trim());
  // Word breaks don't count: `high leg` finds `highleg leotard`.
  const squeezed = needle.replace(/[\s-]+/g, "");
  return rows.filter((r) => {
    if (isBoilerplate && isBoilerplate(r.tag)) return false;
    if (!needle) return true;
    const { name, squeezed: flat } = namesOf(r);
    return name.includes(needle) || flat.includes(squeezed);
  });
}

/** A new array in `sort` order; ties fall back to the name. */
export function sortTags(rows: readonly BrowseTag[], sort: TagSort): BrowseTag[] {
  const byName = (a: BrowseTag, b: BrowseTag) => a.tag.localeCompare(b.tag);
  const out = [...rows];
  if (sort === "name") return out.sort(byName);
  if (sort === "recent") {
    return out.sort((a, b) => (b.last_used ?? -1) - (a.last_used ?? -1) || byName(a, b));
  }
  return out.sort((a, b) => b.count - a.count || byName(a, b));
}

/** Characters first, as their own section; everything else after. */
export function splitSections(rows: readonly BrowseTag[]): {
  characters: BrowseTag[];
  general: BrowseTag[];
} {
  return {
    characters: rows.filter((r) => r.category === "character"),
    general: rows.filter((r) => r.category !== "character"),
  };
}

/**
 * The last `n` calendar months ending at `now`'s month, each with its count
 * (0 where the detail had none), oldest first: a chart's bars to scale.
 */
export function recentMonths(
  months: TagDetail["months"],
  n: number,
  now: Date = new Date(),
): Array<{ month: string; count: number }> {
  const counts = new Map(months.map((m) => [m.month, m.count]));
  const out: Array<{ month: string; count: number }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    out.push({ month: key, count: counts.get(key) ?? 0 });
  }
  return out;
}

/** How many months a tag's chart covers: back to its first use, at least a
 * year (so a new tag isn't one fat bar) and at most two. */
export function chartMonths(firstUsed: number | null, now: Date = new Date()): number {
  if (firstUsed == null) return 12;
  const first = new Date(firstUsed * 1000);
  const span =
    (now.getFullYear() - first.getFullYear()) * 12 + now.getMonth() - first.getMonth() + 1;
  return Math.min(24, Math.max(12, span));
}

/** "Mar 2026" for a "2026-03" month key. */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, {
    month: "short",
    year: "numeric",
  });
}

export type TagWorkflow = {
  name: string;
  count: number;
  /** Gallery filter for it: a whole family, or, without one, the Generator
   * that made the images or one version. */
  filter: { workflow: string } | { workflowSig: string } | { generator: string };
};

/**
 * A tag's per-signature counts as workflows. The images Moiré queued go by
 * their Generator, which it recorded; a signature is only node types, shared
 * by unlike workflows. The rest are named the way the Rules page names them:
 * signatures of one family add up, and one outside every known family stands
 * alone under the fallback name. Each counts what its gallery filter shows,
 * so a family that made some of the images counts Moiré's of its signatures
 * too; one that made none isn't listed.
 */
export function tagWorkflows(
  rows: TagDetail["workflows"],
  families: readonly WorkflowFamily[],
  generators?: readonly { _id: string; name: string }[],
): TagWorkflow[] {
  const familyOf = new Map<string, WorkflowFamily>();
  for (const f of families) for (const v of f.versions) familyOf.set(v.row.workflow_sig, f);
  const out = new Map<string, TagWorkflow & { listed: boolean }>();
  const add = (filter: TagWorkflow["filter"], count: number, listed: boolean) => {
    const key = JSON.stringify(filter);
    const was = out.get(key);
    // Images outside every family can only be filtered one version at a time,
    // so each is named by what it does, as the gallery chip does.
    const name = was?.name ?? workflowFilterName(families, filter, generators) ?? "Unnamed workflow";
    out.set(key, { name, filter, count: (was?.count ?? 0) + count, listed: listed || !!was?.listed });
  };
  for (const r of rows) {
    if (r.generator) add({ generator: r.generator }, r.count, true);
    const fam = familyOf.get(r.sig);
    add(fam?.id ? { workflow: fam.id } : { workflowSig: r.sig }, r.count, !r.generator);
  }
  return [...out.values()]
    .filter((w) => w.listed)
    .map(({ name, count, filter }) => ({ name, count, filter }))
    .sort((a, b) => b.count - a.count);
}

/** The stored tags a rename can move: AI tags keep the model's name. */
export function renamableTags(detail: Pick<TagDetail, "tag" | "sources">): string[] {
  const out: string[] = [];
  if (detail.sources.prompt) out.push(`${PROMPT_PREFIX}${detail.tag}`);
  if (detail.sources.manual) out.push(`${MANUAL_PREFIX}${detail.tag}`);
  return out;
}

/** The toast after a rename (manual tag) or merge (prompt tag). */
export function renameMessage(res: TagRenameResult): string {
  return (
    `${res.kind === "prompt" ? "Merged" : "Renamed"} “${formatTag(res.from)}” into “${(res.to_all ?? [res.to]).map(formatTag).join(" + ")}” on ${res.images.toLocaleString()} images` +
    (res.background ? ", updating them in the background" : "")
  );
}

/** The toast after a merge rule is removed. */
export function undoRuleMessage(res: { from: string; to: string[]; background?: boolean }): string {
  return (
    `Removed rule “${formatTag(res.from)}” → “${res.to.map(formatTag).join(" + ")}”` +
    (res.background ? ", updating its images in the background" : "")
  );
}

/** The toast after accepting suggested merges: the first three skipped
 * rules are named, the rest counted. */
export function acceptMessage(res: {
  rules: number;
  skipped: { from: string; reason: string }[];
  images: number;
  background: boolean;
}): string {
  return (
    `Merged ${plural(res.rules, "tag")} on ${res.images.toLocaleString()} images` +
    (res.background ? ", updating them in the background" : "") +
    (res.skipped.length
      ? `; skipped ${res.skipped
          .slice(0, 3)
          .map((s) => `“${formatTag(s.from)}” (${s.reason})`)
          .join(", ")}${res.skipped.length > 3 ? ` and ${res.skipped.length - 3} more` : ""}`
      : "")
  );
}
