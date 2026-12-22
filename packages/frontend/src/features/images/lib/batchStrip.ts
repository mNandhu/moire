// What the viewer's "This batch" strip shows. Pure, so the choice between a
// Generation batch and a group is tested apart from the component.

/** Which images make up the strip: a Moiré output's Generation batch (one
 * press of Queue, what its batch page shows), else the image's group (same
 * workflow, prompt and checkpoint: its seeds and reruns). */
export type BatchOf = { genBatch: number } | { groupId: string };

/** The strip for an image: its Generation batch when Moiré queued it, so a
 * second Queue press of the same prompt is not shown as the same batch; else
 * its group; null when it has neither. */
export function stripOf(genBatch: number | null | undefined, groupId: string | null | undefined): BatchOf | null {
  if (genBatch != null) return { genBatch };
  return groupId ? { groupId } : null;
}

/** The key the grouped view folds the batch under, a tile's `group_id` (the
 * backend's `group_key`). */
export const groupKey = (of: BatchOf): string => ("genBatch" in of ? `batch:${of.genBatch}` : of.groupId);

/** The strip's feed query: the viewer's `scope` narrowed to the batch. Any
 * batch the scope names already is dropped first, so the strip (and the
 * arrows, which step through the same query) is this batch alone. The batch
 * is the gallery's group: an image two batches returned is in the later one
 * only, where `gen_batch` lists it under both. A scope that walks all this
 * batch returned (its Generation page's images) stays that. */
export function batchStripQuery(of: BatchOf, scope: string): string {
  const sp = new URLSearchParams(scope);
  const walked = "genBatch" in of && sp.get("gen_batch") === String(of.genBatch);
  sp.delete("group_id");
  if (walked) return sp.toString();
  sp.delete("gen_batch");
  sp.set("group_id", groupKey(of));
  return sp.toString();
}

/** Whether the viewer's filters already walk this batch. */
export function inBatch(f: { genBatch?: number; groupId?: string }, of: BatchOf): boolean {
  return f.groupId === groupKey(of) || ("genBatch" in of && f.genBatch === of.genBatch);
}

/** Where the viewer was before it stepped into a batch: the image, its query
 * (no `?`) and the context it was named under. Rides in the history state,
 * which every step carries forward, so leaving the batch goes back there. */
export type BatchFrom = { id: string; search: string; context?: string; steps?: unknown };

type State = Record<string, unknown>;

const asState = (state: unknown): State => (state && typeof state === "object" ? (state as State) : {});

export function batchFromOf(state: unknown): BatchFrom | undefined {
  const b = asState(state).batchFrom as Partial<BatchFrom> | undefined;
  return b && typeof b.id === "string" && typeof b.search === "string" ? (b as BatchFrom) : undefined;
}

/** The history state for a step into a batch: without the context (a
 * batch-mate needn't be what it names), holding where it came from. A step
 * within the batch keeps the place it was first entered from. */
export function enterBatchState(state: unknown, from: BatchFrom, alreadyIn: boolean): State {
  const rest = { ...asState(state) };
  delete rest.context;
  if (alreadyIn) return rest;
  // A page's own list (see lib/stepList) would keep the arrows on it: set
  // aside while in the batch, back on the way out.
  if (rest.steps !== undefined) {
    from = { ...from, steps: rest.steps };
    delete rest.steps;
  }
  rest.batchFrom = from;
  return rest;
}

/** Out of the batch, back to the query it was entered from, on the image on
 * screen. A grouped view lists one tile per batch, the one it was entered
 * from, so there it goes back to that image. Null when there is nowhere to go
 * back to (the view was opened on the batch). */
export function leaveBatch(state: unknown, currentId: string): { id: string; search: string; state: State } | null {
  const from = batchFromOf(state);
  if (!from) return null;
  const rest = { ...asState(state) };
  delete rest.batchFrom;
  if (from.context) rest.context = from.context;
  if (from.steps !== undefined) rest.steps = from.steps;
  const sp = new URLSearchParams(from.search);
  const grouped = sp.get("group") === "1" && !sp.get("group_id");
  return { id: grouped ? from.id : currentId, search: from.search, state: rest };
}

/** Most batch members one read fetches (for the strip and the rows). */
export const BATCH_MEMBERS_MAX = 40;

/** How many images the batch holds with `currentId` in it, for a label:
 * "40+" past what one read fetches. */
export function batchCount(members: readonly { _id: string }[] | undefined, currentId: string): { n: number; label: string } {
  if (!members) return { n: 0, label: "" };
  const n = members.length + (members.some((m) => m._id === currentId) ? 0 : 1);
  return { n, label: members.length >= BATCH_MEMBERS_MAX ? `${BATCH_MEMBERS_MAX}+` : String(n) };
}

/** A batch the viewer has read: its images, the one that stands for it in
 * the feed row once it has been open ("" until then), and, for the open
 * image's own batch, its members to show. */
export type KnownBatch<T extends { _id: string } = { _id: string }> = {
  ids: readonly string[];
  /** Its `groupKey`: its tile in the grouped view, whichever image that shows. */
  group?: string;
  rep: string;
  members?: readonly T[];
};

type Row = { _id: string; group_id?: string | null };

/** Whether a list's item is of the batch: one of its images, or its tile in
 * the grouped view (which may show an image the batch gained since it was
 * read). */
function memberTest(b: Pick<KnownBatch, "ids" | "group">): (x: Row) => boolean {
  const ids = new Set(b.ids);
  return (x) => ids.has(x._id) || (!!b.group && x.group_id === b.group);
}

/**
 * The grouped view's `items` with `id` standing for its batch: its tile shows
 * one image, the open one may be another. As they are when `id` is listed, or
 * its batch isn't.
 */
export function standIn<T extends Row>(items: readonly T[], batch: KnownBatch, id: string): readonly T[] {
  if (items.some((x) => x._id === id)) return items;
  const at = items.findIndex(memberTest(batch));
  if (at < 0) return items;
  const own = batch.members?.find((m) => m._id === id) as Partial<T> | undefined;
  const blank = { width: null, height: null, thumb_url: null };
  const tile = { ...blank, ...own, _id: id, group_id: items[at].group_id } as unknown as T;
  return [...items.slice(0, at), tile, ...items.slice(at + 1)];
}

/**
 * `items` with each known batch folded to one tile: `keep` (the open image)
 * where it is in the batch, else the batch's rep, else its first image in
 * `items`. A batch the list holds nothing beside is left alone: the walk is
 * that batch (a batch's own page, a drilled-in group).
 */
export function foldBatches<T extends Row>(
  items: readonly T[],
  batches: Iterable<KnownBatch>,
  keep?: string,
): readonly T[] {
  const present = new Set(items.map((x) => x._id));
  const hidden = new Set<string>();
  for (const b of batches) {
    const inBatch = memberTest(b);
    const held = items.filter(inBatch).map((x) => x._id);
    if (held.length === items.length) continue;
    const stays = keep && b.ids.includes(keep) ? keep : present.has(b.rep) ? b.rep : held[0];
    for (const x of held) if (x !== stays) hidden.add(x);
  }
  return hidden.size ? items.filter((x) => !hidden.has(x._id)) : items;
}

/** The feed with a batch nested in it: the images of `ids` gathered where
 * the first of them sits, its `members` first (in their own order), then any
 * others the feed holds (a batch past one read's cap). With `add` off (a
 * page's own list) only the images the list already holds are gathered.
 * The feed's own item stands for an image it holds. The feed as it is when
 * the batch is a lone image there or none of it is in the feed. */
export function nestBatch<T extends Row>(
  list: readonly T[],
  batch: { ids: readonly string[]; group?: string; members?: readonly T[] },
  add = true,
): readonly T[] {
  const ids = new Set(batch.ids);
  const inBatch = memberTest(batch);
  const at = list.findIndex(inBatch);
  if (at < 0) return list;
  const held = new Map(list.filter(inBatch).map((x) => [x._id, x] as const));
  const block: T[] = [];
  const placed = new Set<string>();
  for (const m of batch.members ?? []) {
    if (!ids.has(m._id) || placed.has(m._id) || (!add && !held.has(m._id))) continue;
    placed.add(m._id);
    block.push(held.get(m._id) ?? m);
  }
  for (const x of held.values()) if (!placed.has(x._id)) block.push(x);
  if (block.length < 2) return list;
  const rest = list.filter((x) => !inBatch(x));
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** Where the open image's batch sits in a list it was nested into: the run
 * of its members around `id`, or null when it has no batch there. */
export function batchBlock(items: readonly { _id: string }[], ids: readonly string[], id: string): [number, number] | null {
  const at = items.findIndex((x) => x._id === id);
  if (at < 0 || ids.length < 2) return null;
  const mates = new Set(ids);
  let lo = at;
  let hi = at;
  while (lo > 0 && mates.has(items[lo - 1]._id)) lo--;
  while (hi < items.length - 1 && mates.has(items[hi + 1]._id)) hi++;
  return hi > lo ? [lo, hi] : null;
}
