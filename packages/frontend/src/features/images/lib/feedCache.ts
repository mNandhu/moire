import { RUN_VIEWS_KEY } from "@/features/generate/lib/generateKeys";
/**
 * Optimistic patches to the cached Image feed, and the invalidations that
 * follow a per-image mutation.
 *
 * "Drop this image from the feed" was written twice with different mechanics:
 * ImageView patched broadly via setQueriesData while AllImagesPage patched one
 * exact key via setQueryData, so the same intent behaved differently depending
 * on which screen you were on. Broad is the correct reading. An image's score
 * or quarantine state should update wherever it is cached, not only under the
 * filter you happen to be looking at.
 *
 * See CONTEXT.md › Image feed.
 */

import type { InfiniteData, Query, QueryClient } from "@tanstack/react-query";
import {
  IMAGE_SIZES_KEY,
  IMAGE_STATS_KEY,
  imageEmbeddingsQuery,
  imageLorasQuery,
  BATCH_PREVIEW_KEY,
  imageModelsQuery,
  imageWorkflowsQuery,
} from "./queries";
import { TAGS_KEY } from "@/features/tags/lib/queries";
import { serializeFiltersForPeek, type FeedItem, type Filters, type ImageDetail, type ImageFields } from "./imageFilter";
import { IMAGE_FEED_PREFIX, IMAGE_GROUPS_PREFIX, IMAGE_PICKS_PREFIX, imageDocKey, type FeedPage } from "./imageApi";
import { LIBRARY_SHOWN_KEY } from "@/features/library/lib/libraries";

// The cache keys live with the fetchers (imageApi.ts); re-exported for
// the readers that patch through here.
export { IMAGE_DOC_PREFIX, imageDocKey } from "./imageApi";

/**
 * Replace a query's data *without* touching its freshness. `setQueryData`
 * records a successful fetch: it clears `isInvalidated` and stamps
 * `dataUpdatedAt` with now, so a local patch would silently cancel a pending
 * invalidation and make an old snapshot look new. A patch is not a fetch;
 * writing `data` alone keeps both, and still notifies observers.
 */
function patchData<T>(query: Query, next: T): void {
  if (next !== query.state.data) query.setState({ data: next });
}

// The feed and the grouped view page alike: items plus the server's cursor.
type FeedData = InfiniteData<FeedPage>;

const feedQueries = (qc: QueryClient) =>
  qc.getQueryCache().findAll({ queryKey: IMAGE_FEED_PREFIX });
const groupQueries = (qc: QueryClient) =>
  qc.getQueryCache().findAll({ queryKey: IMAGE_GROUPS_PREFIX });
const feedAndGroupQueries = (qc: QueryClient) => [...feedQueries(qc), ...groupQueries(qc)];
/** The image view's batch strip, and the gallery's peek at a batch: a batch's
 * members under the viewer's filters. Its own key, not under the feeds':
 * their cache patches assume a paged feed. */
export const BATCH_STRIP_KEY = ["batch-strip"] as const;
const stripQueries = (qc: QueryClient) => qc.getQueryCache().findAll({ queryKey: BATCH_STRIP_KEY });
// Flat lists of feed rows, one fetch each (no pages, no cursor).
const flatQueries = (qc: QueryClient) => [
  ...qc.getQueryCache().findAll({ queryKey: IMAGE_PICKS_PREFIX }),
  ...stripQueries(qc),
];

/** Apply `keep` to each page's items of `q`, writing only what changed. The
 * pages `held` names are marked so (see FeedPage). */
function patchPages(
  q: Query,
  keep: (items: FeedItem[]) => FeedItem[],
  held: (items: FeedItem[]) => boolean = () => false,
): void {
  const old = q.state.data as FeedData | undefined;
  if (!old) return;
  const pages = old.pages.map((p) => {
    const items = keep(p.items);
    if (items === p.items) return p;
    return held(p.items) ? { ...p, items, held: true } : { ...p, items };
  });
  if (pages.some((p, i) => p !== old.pages[i])) patchData(q, { ...old, pages });
}

/**
 * Apply `mut` to the pages of every cached Image feed. `mut` sees each page's
 * items; the server cursors stay as they were, so an edit (even one that
 * changes a sort key) never moves where the next page starts. `mut` must
 * keep the page count.
 */
function patchFeeds(
  qc: QueryClient,
  mut: (pages: FeedItem[][]) => FeedItem[][],
): void {
  for (const q of feedQueries(qc)) {
    const old = q.state.data as FeedData | undefined;
    if (!old) continue;
    const items = old.pages.map((p) => p.items);
    const patched = mut(items);
    if (patched.every((page, i) => page === items[i])) continue;
    patchData(q, {
      ...old,
      pages: old.pages.map((p, i) =>
        patched[i] === p.items ? p : { ...p, items: patched[i] ?? [] },
      ),
    });
  }
}

const hasImage = (page: FeedItem[], id: string) => page.some((d) => d._id === id);

/**
 * Replace one image wherever it appears in a cached feed or grouped view.
 * Only queries that hold it are touched, and `when` can veto a query (see
 * syncFeedsFromDoc), so stepping through images costs nothing for the rest.
 */
export function patchImageInFeeds(
  qc: QueryClient,
  id: string,
  patch: (doc: FeedItem) => FeedItem,
  when: (q: Query) => boolean = () => true,
): void {
  // The page as it was when the patch changes nothing: a new array would
  // still rewrite the feed and re-render the gallery (each image view step
  // syncs its document, almost always to the same values).
  const inPage = (page: FeedItem[]) => {
    if (!hasImage(page, id)) return page;
    const next = page.map((d) => (d._id === id ? patch(d) : d));
    return next.some((d, i) => d !== page[i]) ? next : page;
  };
  for (const q of feedAndGroupQueries(qc)) {
    const old = q.state.data as FeedData | undefined;
    if (!old || !old.pages.some((p) => hasImage(p.items, id)) || !when(q)) continue;
    patchPages(q, inPage);
  }
  for (const q of flatQueries(qc)) {
    const old = q.state.data as FeedItem[] | undefined;
    if (!old || !hasImage(old, id) || !when(q)) continue;
    patchData(q, inPage(old));
  }
}

// What a gallery tile draws from an image (see image_feed.FEED_COLUMNS); a
// change to any of these in ImageView must reach the tiles.
const TILE_FIELDS = ["score", "rating", "quarantined", "has_ai_tags"] as const;

/**
 * Copy the tile-visible fields of an image document into every cached feed
 * that holds the image, but only where the document is newer than the feed
 * (`docUpdatedAt`, the doc query's `dataUpdatedAt`). ImageView calls it when
 * its document changes, so edits made there (score, rating, tags, AI tagging
 * and whatever the server derives from them) are on the tile when you go
 * back; a doc served from cache that predates the feed never overwrites it.
 */
export function syncFeedsFromDoc(
  qc: QueryClient,
  doc: ImageDetail,
  docUpdatedAt: number,
): void {
  patchImageInFeeds(
    qc,
    doc._id,
    (tile) =>
      TILE_FIELDS.every((k) => tile[k] === doc[k])
        ? tile
        : { ...tile, ...Object.fromEntries(TILE_FIELDS.map((k) => [k, doc[k]])) },
    (q) => docUpdatedAt > q.state.dataUpdatedAt,
  );
}

/** One write in flight for one field of one image. */
type FieldWrite = { seq: number; value: unknown };
/** A field's writes in flight, and the last value the server confirmed (or the
 * one cached before the first write; `NONE` where that place held no copy). */
type FieldWrites = {
  pending: FieldWrite[];
  base: { seq: number; tile: unknown; doc: unknown };
};
const NONE = Symbol("none");
const fieldWrites = new WeakMap<QueryClient, Map<string, FieldWrites>>();
let writeSeq = 0;

function writesOf(qc: QueryClient): Map<string, FieldWrites> {
  let m = fieldWrites.get(qc);
  if (!m) fieldWrites.set(qc, (m = new Map()));
  return m;
}

/** The image as the first cached feed or grouped view holding it has it. */
export function cachedTile(qc: QueryClient, id: string): FeedItem | undefined {
  for (const q of feedAndGroupQueries(qc)) {
    const hit = (q.state.data as FeedData | undefined)?.pages.flatMap((p) => p.items).find((d) => d._id === id);
    if (hit) return hit;
  }
  // Only in a pick list (opened from Discover) or a batch's members.
  for (const q of flatQueries(qc)) {
    const hit = (q.state.data as FeedItem[] | undefined)?.find((d) => d._id === id);
    if (hit) return hit;
  }
  return undefined;
}

/** Whether a feed or grouped view on screen (or under the image view) lists
 * the image. */
export const listedInFeeds = (qc: QueryClient, id: string): boolean =>
  feedAndGroupQueries(qc).some(
    (q) => q.isActive() && (q.state.data as FeedData | undefined)?.pages.some((p) => hasImage(p.items, id)),
  );

/** Whether a feed or grouped view is being read. */
export const feedsReading = (qc: QueryClient): boolean =>
  feedAndGroupQueries(qc).some((q) => q.state.fetchStatus === "fetching");

/** Set fields on the tiles and on the doc; with `onlyWhile`, only a field that
 * still holds that value (so a refetch that landed meanwhile is kept). */
function setFields(
  qc: QueryClient,
  id: string,
  docId: string,
  tile: Partial<ImageFields>,
  doc: Partial<ImageFields>,
  onlyWhile?: Partial<ImageFields>,
): void {
  const apply = <T extends ImageFields>(cur: T, vals: Partial<ImageFields>): T => {
    const ks = (Object.keys(vals) as (keyof ImageFields)[]).filter(
      (k) => cur[k] !== vals[k] && (!onlyWhile || cur[k] === onlyWhile[k]),
    );
    return ks.length ? { ...cur, ...Object.fromEntries(ks.map((k) => [k, vals[k]])) } : cur;
  };
  if (Object.keys(tile).length) patchImageInFeeds(qc, id, (d) => apply(d, tile));
  const q = qc.getQueryCache().find({ queryKey: imageDocKey(docId), exact: true });
  const cur = q?.state.data as ImageDetail | undefined;
  if (q && cur && Object.keys(doc).length) patchData(q, apply(cur, doc));
}

/** Fields of one image as the server has them, everywhere it is cached. */
export function setImageFields(qc: QueryClient, id: string, docId: string, fields: Partial<ImageFields>): void {
  setFields(qc, id, docId, fields, fields);
}

/** The value a field is being set to while writes to it are in flight: the
 * newest one's. */
export function pendingField<K extends keyof ImageFields>(qc: QueryClient, id: string, k: K): ImageFields[K] | undefined {
  const pending = writesOf(qc).get(`${id}\0${k}`)?.pending;
  return pending?.[pending.length - 1]?.value as ImageFields[K] | undefined;
}

/**
 * Write fields of one image optimistically: shown at once everywhere it is
 * cached, `write` awaited, then patched again (a feed or doc fetch that
 * started before the write may have brought the old value back meanwhile).
 * On failure the patch is undone and the error rethrown. A doc fetch already
 * in flight is cancelled first, or it would land after the patch and undo it.
 * `docId` is the id as spelled in the route, which may differ from the
 * canonical `_id` in slash direction; it keys the image's document.
 *
 * Writes to the same field of the same image may overlap (score 3, then 4,
 * before the first returns): only the newest one still standing decides what
 * shows. An older write settling late neither re-patches nor undoes; a failed
 * newest write falls back to the next newest in flight, else to the last value
 * the server confirmed.
 */
export async function writeImageFields(
  qc: QueryClient,
  id: string,
  fields: Partial<ImageFields>,
  write: () => Promise<unknown>,
  docId: string = id,
): Promise<void> {
  // Counted before anything is awaited, so a write started right after this
  // one sees it (pendingField).
  const seq = ++writeSeq;
  const keys = Object.keys(fields) as (keyof ImageFields)[];
  const writes = writesOf(qc);
  const tile0 = cachedTile(qc, id);
  const doc0 = qc.getQueryData<ImageDetail>(imageDocKey(docId));
  for (const k of keys) {
    const sk = `${id}\0${k}`;
    let w = writes.get(sk);
    if (!w) {
      w = { pending: [], base: { seq: 0, tile: tile0 ? tile0[k] : NONE, doc: doc0 ? doc0[k] : NONE } };
      writes.set(sk, w);
    }
    w.pending.push({ seq, value: fields[k] });
  }
  await qc.cancelQueries({ queryKey: imageDocKey(docId), exact: true });
  setFields(qc, id, docId, fields, fields);

  let failure: { e: unknown } | null = null;
  try {
    await write();
  } catch (e) {
    failure = { e };
  }

  const tile: Record<string, unknown> = {};
  const doc: Record<string, unknown> = {};
  for (const k of keys) {
    const sk = `${id}\0${k}`;
    const w = writes.get(sk)!;
    w.pending = w.pending.filter((p) => p.seq !== seq);
    if (!failure && seq > w.base.seq) w.base = { seq, tile: fields[k], doc: fields[k] };
    const top = w.pending.reduce<FieldWrite | null>((a, p) => (!a || p.seq > a.seq ? p : a), null);
    const winner = top && top.seq > w.base.seq ? { seq: top.seq, tile: top.value, doc: top.value } : w.base;
    if (!w.pending.length) writes.delete(sk);
    if (!failure ? winner.seq === seq : seq > winner.seq) {
      if (winner.tile !== NONE) tile[k] = winner.tile;
      if (winner.doc !== NONE) doc[k] = winner.doc;
    }
  }
  if (failure) {
    setFields(qc, id, docId, tile, doc, fields);
    throw failure.e;
  }
  setFields(qc, id, docId, tile, doc);
}

/** The grouped view an image is taken out of: the filters it lists (as
 * `serializeFiltersForPeek`), the batch, and the next image to show for it
 * (`next`, needed when the batch's tile shows the one going). */
export type GroupedView = { peek: string; groupId?: string | null; next?: FeedItem };

/**
 * Take one image out of every cached list (quarantined, or restored out of the
 * Quarantined view). A batch's tile stays while it has images left, a count
 * lower, on its next image if it showed this one: exactly so in `view`, the
 * grouped view it was done in. That tile keeps its place, so the list holds
 * still under the triage; the server's order comes with the next visit (the
 * page is marked `held`). Any other grouped view refetches when it is
 * next shown. False when `view` couldn't be brought up to date (no `next`):
 * refetch it once the write is in.
 */
export function takeImageOut(qc: QueryClient, id: string, view?: GroupedView): boolean {
  const without = (page: FeedItem[]) => (hasImage(page, id) ? page.filter((d) => d._id !== id) : page);
  patchFeeds(qc, (pages) => pages.map(without));
  for (const q of flatQueries(qc)) {
    const old = q.state.data as FeedItem[] | undefined;
    if (old) patchData(q, without(old));
  }
  let exact = true;
  for (const q of groupQueries(qc)) {
    const ours = !!view && serializeFiltersForPeek(q.queryKey[2] as Filters) === view.peek;
    const inBatch = (d: FeedItem) => ours && !!view.groupId && d.group_id === view.groupId;
    const coverGoes = (page: FeedItem[]) => page.some((d) => d._id === id && inBatch(d) && (d.group_count ?? 1) > 1);
    patchPages(q, (page) => {
      if (!page.some((d) => d._id === id || inBatch(d))) return page;
      return page.flatMap((d): FeedItem[] => {
        const left = (d.group_count ?? 1) - 1;
        if (d._id === id && left < 1) return [];
        if (!inBatch(d)) return [d];
        if (d._id !== id) return [{ ...d, group_count: Math.max(1, left) }];
        if (view?.next) return [{ ...view.next, group_id: d.group_id, group_count: left }];
        exact = false;
        return [d];
      });
    }, coverGoes);
    if (!ours) void qc.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: "none" });
  }
  return exact;
}

/** Drop images from every cached feed in one pass (a batch quarantine or purge). */
export function removeImagesFromFeeds(
  qc: QueryClient,
  ids: readonly string[],
): void {
  if (!ids.length) return;
  const drop = new Set(ids);
  const keep = (page: FeedItem[]) =>
    page.some((d) => drop.has(d._id)) ? page.filter((d) => !drop.has(d._id)) : page;
  patchFeeds(qc, (pages) => pages.map(keep));
  // The grouped view holds batch representatives. A batch tile stands for its
  // other members too, so only a single-image tile goes; the refetch that
  // follows picks a batch's new representative and count.
  const keepGroup = (page: FeedItem[]) =>
    page.some((d) => drop.has(d._id) && (d.group_count ?? 1) <= 1)
      ? page.filter((d) => !drop.has(d._id) || (d.group_count ?? 1) > 1)
      : page;
  for (const q of groupQueries(qc)) patchPages(q, keepGroup);
  for (const q of flatQueries(qc)) {
    const old = q.state.data as FeedItem[] | undefined;
    if (old) patchData(q, keep(old));
  }
}

/**
 * Refetch the feed, the grouped view, the tag aggregates and the Overview
 * stats after a mutation (tag counts move with tag writes, quarantine and
 * purges alike; the quarantine count with the latter two).
 */
export function invalidateFeeds(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: RUN_VIEWS_KEY });
  qc.invalidateQueries({ queryKey: IMAGE_FEED_PREFIX });
  qc.invalidateQueries({ queryKey: BATCH_STRIP_KEY });
  qc.invalidateQueries({ queryKey: IMAGE_GROUPS_PREFIX });
  // The batch setting's preview: a quarantined cover hides its whole batch
  // until the server names the next one.
  qc.invalidateQueries({ queryKey: BATCH_PREVIEW_KEY });
  qc.invalidateQueries({ queryKey: TAGS_KEY });
  qc.invalidateQueries({ queryKey: IMAGE_STATS_KEY });
  // The library tabs count what the gallery shows: quarantine moves them.
  qc.invalidateQueries({ queryKey: LIBRARY_SHOWN_KEY });
  // Facet counts follow the view (quarantined or not), so quarantine moves
  // them too; each prefix covers both views.
  for (const key of [
    imageModelsQuery.queryKey,
    imageLorasQuery.queryKey,
    imageEmbeddingsQuery.queryKey,
    IMAGE_SIZES_KEY,
    imageWorkflowsQuery.queryKey,
  ]) {
    qc.invalidateQueries({ queryKey: key });
  }
}
