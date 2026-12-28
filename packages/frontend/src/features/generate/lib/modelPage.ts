import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import type { WorkflowFamily } from "@/features/metadata/lib/workflows";
import type { ModelPageData } from "./generate";

/** What a page's numbers are asked by: a `workflow` is one of Generate's, a
 * `family` one found in the images. */
export type ModelPageKind = "checkpoint" | "lora" | "embedding" | "workflow" | "family";

/** What a model goes by in its page's address. */
export const nameIn = (kind: "checkpoint" | "lora" | "embedding", file: string): string => (kind === "checkpoint" ? ckptKey(file) : stemOf(file));

/** A model's own page, by file or stem; a workflow's, by either kind's id. */
export const modelHref = (kind: "checkpoint" | "lora" | "embedding" | "workflow", name: string): string =>
  `/models/${kind}s/${encodeURIComponent(kind === "workflow" ? name : nameIn(kind, name))}`;

/** "56%", and never "0%" for something that is there. */
export const shareText = (n: number): string => (n > 0 && n < 0.01 ? "<1%" : `${Math.round(n * 100)}%`);

/** An image's width over its height in a row of them: neither a sliver nor
 * wider than the row. */
export const shapeOf = (img: { width: number | null; height: number | null }): number =>
  img.width && img.height ? Math.min(1.6, Math.max(0.5, img.width / img.height)) : 0.75;

/** The images without a second copy of one (the same file in two folders). */
export function withoutCopies<T extends { _id: string; blurhash: string | null }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const look = i.blurhash ?? i._id;
    return !seen.has(look) && !!seen.add(look);
  });
}

type AtStrength = { value: number; count: number; scored: { count: number; average: number | null } };

/** Strengths in even steps from the lowest used to the highest, the unused
 * between them empty. `average`: only of a step of one strength's. */
export function strengthBins(values: readonly AtStrength[]): { value: number; count: number; average: number | null }[] {
  const low = Math.min(...values.map((v) => v.value)), high = Math.max(...values.map((v) => v.value));
  // One set far apart from the rest would make slivers of steps of 0.05.
  const step = [0.05, 0.1, 0.25, 0.5, 1].find((s) => (high - low) / s <= 30) ?? (high - low) / 30;
  const at = (v: number) => Math.round(v / step);
  const bins = Array.from({ length: at(high) - at(low) + 1 }, (_, i) => ({
    value: Number(((at(low) + i) * step).toFixed(2)), count: 0, average: null as number | null, of: 0,
  }));
  for (const v of values) {
    const b = bins[at(v.value) - at(low)];
    b.count += v.count;
    b.average = b.of++ ? null : v.scored.average;
  }
  return bins.map(({ value, count, average }) => ({ value, count, average }));
}

/** Where a row of images scrolls to for one image on or back: `lefts`, where
 * each starts; `at`, where it is; `max`, as far as it goes. Null at an end. */
export function nextStop(lefts: readonly number[], at: number, max: number, by: 1 | -1): number | null {
  if (by > 0 ? at >= max - 4 : at <= 4) return null;
  const next = by > 0 ? lefts.find((l) => l > at + 4) : lefts.filter((l) => l < at - 4).pop();
  return Math.min(max, next ?? (by > 0 ? max : 0));
}

/** A workflow's versions with images to show, the newest first, counted as
 * its page counts: what the sensitivity filter leaves. */
export function shownVersions(family: WorkflowFamily, page: Pick<ModelPageData, "workflows">) {
  const counts = new Map<string, number>();
  for (const w of page.workflows) counts.set(w.sig, (counts.get(w.sig) ?? 0) + w.count);
  return family.versions.map((version) => ({ version, count: counts.get(version.row.workflow_sig) ?? 0 })).filter((v) => v.count > 0).reverse();
}
