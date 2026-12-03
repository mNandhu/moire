// What the viewer's "This batch" strip shows. Pure, so the choice between a
// Generation batch and a group is tested apart from the component.

/** Which images make up the strip: a Moiré output's Generation batch (one
 * press of Queue, what its batch page shows), else the image's group (same
 * workflow, same prompt: its seeds and reruns, whatever made them). */
export type BatchOf = { genBatch: number } | { groupId: string };

/** The strip for an image: its Generation batch when Moiré queued it, so a
 * second Queue press of the same prompt (another checkpoint, a requeue) is
 * not shown as the same batch; else its group; null when it has neither. */
export function stripOf(genBatch: number | null | undefined, groupId: string | null | undefined): BatchOf | null {
  if (genBatch != null) return { genBatch };
  return groupId ? { groupId } : null;
}

/** The strip's feed query: the viewer's `scope` narrowed to the batch. Any
 * batch the scope names already is dropped first, so the strip (and the
 * arrows, which step through the same query) is this batch alone. */
export function batchStripQuery(of: BatchOf, scope: string): string {
  const sp = new URLSearchParams(scope);
  sp.delete("gen_batch");
  sp.delete("group_id");
  if ("genBatch" in of) sp.set("gen_batch", String(of.genBatch));
  else sp.set("group_id", of.groupId);
  return sp.toString();
}

/** Whether the viewer's filters already walk this batch. */
export function inBatch(f: { genBatch?: number; groupId?: string }, of: BatchOf): boolean {
  return "genBatch" in of ? f.genBatch === of.genBatch : f.groupId === of.groupId;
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

/** A batch the viewer has read: its images, and the one that stands for it
 * in the feed row once it has been open ("" until then). */
export type KnownBatch = { ids: readonly string[]; rep: string };

/**
 * `items` with each known batch folded to one tile: `keep` (the open image)
 * where it is in the batch, else the batch's rep, else its first image in
 * `items`. A batch the list holds nothing beside is left alone: the walk is
 * that batch (a batch's own page, a drilled-in group).
 */
export function foldBatches<T extends { _id: string }>(
  items: readonly T[],
  batches: Iterable<KnownBatch>,
  keep?: string,
): readonly T[] {
  const present = new Set(items.map((x) => x._id));
  const hidden = new Set<string>();
  for (const b of batches) {
    const inBatch = new Set(b.ids);
    if (!items.some((x) => !inBatch.has(x._id))) continue;
    const stays =
      keep && inBatch.has(keep)
        ? keep
        : present.has(b.rep)
          ? b.rep
          : items.find((x) => inBatch.has(x._id))?._id;
    for (const x of b.ids) if (x !== stays) hidden.add(x);
  }
  return hidden.size ? items.filter((x) => !hidden.has(x._id)) : items;
}
