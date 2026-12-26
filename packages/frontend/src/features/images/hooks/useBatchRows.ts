import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useNavigateNow } from "@/hooks/useNavigateNow";
import { useQueryClient } from "@tanstack/react-query";
import { useWalkFeed } from "./useImageFeed";
import { IMAGE_DOC_STALE_MS } from "./useImageStepper";
import { batchMembersQuery, useBatchMembers } from "./useBatchMembers";
import { fetchImage, fetchImageIds } from "@/features/images/lib/imageApi";
import { imageDocKey } from "@/features/images/lib/feedCache";
import {
  imageHref,
  isGroupedView,
  parseFilters,
  serializeFiltersForPeek,
  type Filters,
  type ImageDetail,
} from "@/features/images/lib/imageFilter";
import {
  BATCH_MEMBERS_MAX,
  batchBlock,
  batchFromOf,
  batchStripQuery,
  enterBatchState,
  foldBatches,
  groupKey,
  inBatch,
  leaveBatch,
  nestBatch,
  standIn,
  stripOf,
  type KnownBatch,
} from "@/features/images/lib/batchStrip";
import { useSteps, type StepItem } from "@/lib/stepList";
import { getViewContext } from "@/lib/viewContext";
import type { BatchPlacement } from "./useBatchPlacement";

/** One of the filmstrip's rows: what it shows, the open image's place in it,
 * and what picking a tile does. */
export type StripRow = {
  items: readonly StepItem[];
  index: number;
  onPick: (id: string) => void;
  loadMore: () => void;
  /** Under these tiles, a line: where the open image's batch is. */
  underline?: readonly [number, number] | null;
};

/**
 * The batches the view has read, and how the feed it walks shows them (see
 * BatchPlacement). With the batch in a row of its own, each batch folds to
 * one tile (see foldBatches), so the feed's arrows step over a batch rather
 * than through it; in the feed, the open image's batch is gathered around it
 * (see nestBatch) and the arrows walk through. Every batch gathered so far
 * stays gathered, so the list holds still as the walk leaves one: back in the
 * feed's own order a later batch-mate would gather it again further on. A
 * page's own list (Discover, Generate) is never folded, and gathers only the
 * images it holds.
 * The grouped view already lists one tile per batch: the open image takes its
 * batch's place there when the tile shows another of it.
 * Called before the stepper, which walks `fold`'s list; `learn` records a
 * batch, with `rep` (the open image) standing for it from then on, or without
 * one (read ahead) its first image in the list, and with `members`, the open
 * image's batch to gather. `gathered` is the gathered batch an image is in.
 */
export function useFoldedBatches(routeId: string | undefined, placement: BatchPlacement) {
  const location = useLocation();
  const batchFrom = batchFromOf(location.state);
  const [known, setKnown] = useState<ReadonlyMap<string, KnownBatch<StepItem>>>(() => new Map());
  const learn = useCallback(
    (key: string, group: string, ids: readonly string[], rep?: string, members?: readonly StepItem[]) => {
      setKnown((m) => {
        const was = m.get(key);
        const next = rep && ids.includes(rep) ? rep : (was?.rep ?? "");
        const kept = members ?? was?.members;
        if (was && was.ids.length === ids.length && was.rep === next && was.members === kept) return m;
        return new Map(m).set(key, { ids, group, rep: next, members: kept });
      });
    },
    [],
  );
  // In a batch, its row has its images: the feed keeps the tile it was left from.
  const keep = batchFrom?.id ?? routeId;
  const add = !useSteps(location);
  // The page shows its images one by one, so the arrows go one by one too,
  // also in the row it leaves behind while the view is in a batch.
  const ownList = !add || !!batchFrom?.steps;
  const search = batchFrom?.search ?? location.search;
  const grouped = useMemo(() => add && isGroupedView(parseFilters(new URLSearchParams(search))), [add, search]);
  const fold = useCallback(
    <T extends { _id: string }>(items: readonly T[]): readonly T[] => {
      let list = items;
      if (grouped && keep) for (const b of known.values()) if (b.ids.includes(keep)) list = standIn(list, b, keep);
      if (placement === "row") return ownList ? list : foldBatches(list, known.values(), keep);
      // Members are feed rows of the same shape as the list's.
      for (const b of known.values()) if (b.members) list = nestBatch(list, b as unknown as KnownBatch<T>, add);
      return list;
    },
    [placement, known, keep, add, ownList, grouped],
  );
  const gathered = useCallback(
    (id: string): readonly string[] | undefined =>
      placement === "feed" ? [...known.values()].find((b) => b.members && b.ids.includes(id))?.ids : undefined,
    [placement, known],
  );
  // Known to have a row of its own, before the image's doc is read: the
  // batches of the tiles either side are read ahead.
  const hasRow = useCallback(
    (id: string | undefined): boolean =>
      placement === "row" && !!id && [...known.values()].some((b) => b.ids.length > 1 && b.ids.includes(id)),
    [placement, known],
  );
  return { fold, learn, gathered, hasRow, batchFrom, placement, grouped };
}

/** A batch's members with the open image among them (it may be past the
 * members one read fetches): the list's own item for it when it has one. */
function withOpen(
  members: readonly StepItem[],
  id: string,
  own: StepItem | undefined,
  thumbUrl: string | null,
): readonly StepItem[] {
  if (members.some((m) => m._id === id)) return members;
  return [own ?? { _id: id, width: null, height: null, thumb_url: thumbUrl }, ...members];
}

/** A batch's image ids: its members, or past one read's cap every id. */
async function batchIds(members: readonly { _id: string }[], query: string): Promise<string[]> {
  const ids = members.map((m) => m._id);
  if (ids.length < BATCH_MEMBERS_MAX) return ids;
  try {
    return (await fetchImageIds(parseFilters(new URLSearchParams(query)))).ids;
  } catch {
    return ids;
  }
}

/**
 * The image view's two filmstrip rows: the feed (or the page's own list),
 * and under it the open image's batch. The arrows walk the row the view is
 * in: down scopes the view to the batch (its row rises into the feed row's
 * place), up goes back to the feed it came from. The feed row stays on the
 * tile the batch was entered from while the batch's row moves.
 */
export function useBatchRows({
  id,
  routeId,
  doc,
  filters,
  stepper,
  pending,
  thumbUrl,
  folded,
}: {
  /** The image on screen, and the one the route points at. */
  id: string | undefined;
  routeId: string | undefined;
  /** The open image's doc, once loaded. */
  doc: ImageDetail | undefined;
  filters: Filters;
  /** The stepper's own walk: the feed, or in the batch the batch. */
  stepper: StripRow;
  pending: boolean;
  thumbUrl: string | null;
  folded: ReturnType<typeof useFoldedBatches>;
}) {
  const location = useLocation();
  const navigate = useNavigateNow();
  const queryClient = useQueryClient();
  const { fold, learn, gathered, batchFrom, placement, grouped } = folded;
  const inFeed = placement === "feed";
  const batchScope = serializeFiltersForPeek(filters);
  const docId = doc?._id;
  const genBatch = doc?.gen_batch;
  const groupId = doc?.gen?.group_id;
  const batchOf = useMemo(
    () => (docId && docId === id ? stripOf(genBatch, groupId) : null),
    [docId, id, genBatch, groupId],
  );
  const { members, query: batchQuery } = useBatchMembers(batchOf, batchScope);
  const inTheBatch = !!batchOf && inBatch(filters, batchOf);
  // Opened on the batch (its Generation page, a drilled-in group): nowhere to go up to.
  const hasBatch =
    !!batchOf && !!members && members.filter((m) => m._id !== id).length > 0 && (!inTheBatch || !!batchFrom);

  const { search, state } = location;
  const enter = useCallback(
    (at: string) => {
      if (!id || !batchOf) return;
      const from = { id, search: search.replace(/^\?/, ""), context: getViewContext({ state }) };
      navigate(imageHref(at, batchStripQuery(batchOf, batchScope)), {
        replace: true,
        state: enterBatchState(state, from, false),
      });
    },
    [id, batchOf, search, state, navigate, batchScope],
  );
  const leave = useCallback(
    (at?: string) => {
      if (!id) return;
      const out = leaveBatch(state, id);
      if (out) navigate(imageHref(at ?? out.id, out.search), { replace: true, state: out.state });
    },
    [id, state, navigate],
  );

  // The feed it came from: a page's own list (Discover, Generate), else the
  // feed its query names, shared with the gallery's cache.
  const fromFilters = useMemo(
    () => (batchFrom ? parseFilters(new URLSearchParams(batchFrom.search)) : filters),
    [batchFrom?.search, filters], // eslint-disable-line react-hooks/exhaustive-deps -- the search is what it reads
  );
  const fromSteps = useSteps({ state: batchFrom?.steps ? { steps: batchFrom.steps } : null });
  const fromFeed = useWalkFeed(fromFilters, inTheBatch && !!batchFrom && !fromSteps);

  // The batch's row from its members: on the feed, and in the batch until
  // the stepper's list of it has the open image.
  const openItem = useMemo(() => stepper.items.find((x) => x._id === id), [stepper.items, id]);
  const membersRow: StripRow | null = useMemo(() => {
    if (!id || !hasBatch || !members) return null;
    const items = withOpen(members, id, openItem, thumbUrl);
    return {
      items,
      index: items.findIndex((m) => m._id === id),
      onPick: inTheBatch ? stepper.onPick : enter,
      loadMore: () => {},
    };
  }, [id, hasBatch, members, openItem, thumbUrl, inTheBatch, stepper.onPick, enter]);

  const fromItems = fromSteps ?? fromFeed.items;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = fromFeed;
  const heldFeedRow: StripRow | null = useMemo(() => {
    if (!inTheBatch || !batchFrom) return null;
    const ids = stepper.items.map((x) => x._id);
    const mates = new Set(ids);
    // The grouped view's tile for the batch may show another of its images.
    const listed =
      grouped && batchOf
        ? standIn(fromItems, { ids, group: groupKey(batchOf), rep: "", members: stepper.items }, batchFrom.id)
        : fromItems;
    const items = fold(listed.filter((x) => x._id === batchFrom.id || !mates.has(x._id)));
    return {
      items,
      index: items.findIndex((x) => x._id === batchFrom.id),
      onPick: leave,
      loadMore: () => {
        if (!fromSteps && hasNextPage && !isFetchingNextPage) void fetchNextPage();
      },
    };
  }, [inTheBatch, batchFrom, stepper.items, grouped, batchOf, fromItems, fold, leave, fromSteps, hasNextPage, isFetchingNextPage, fetchNextPage]);
  // The tile it was entered from may be past the feed's loaded pages (a
  // reload in the batch starts the feed over): page on until it's there.
  const heldMissing = !!heldFeedRow && heldFeedRow.index < 0;
  useEffect(() => {
    if (heldMissing && !fromSteps && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [heldMissing, fromSteps, hasNextPage, isFetchingNextPage, fetchNextPage]);
  // In the feed: one row, the batch underlined where it is gathered (the
  // batch the list was gathered by, so it holds while the next doc loads).
  const inFeedRow = useMemo(() => {
    const ids = id ? gathered(id) : undefined;
    return { ...stepper, underline: id && ids ? batchBlock(stepper.items, ids, id) : null };
  }, [stepper, gathered, id]);
  const feedRow = inFeed ? inFeedRow : (heldFeedRow ?? stepper);
  const batchRow = inFeed ? null : inTheBatch && batchFrom && stepper.index >= 0 ? stepper : membersRow;

  // The open image's batch, and those of the feed row's tiles either side,
  // read ahead so a batch is one tile before the arrows reach it.
  // Not the batch the view already walks: that list is the batch.
  useEffect(() => {
    if (!id || !members || !batchOf || !batchQuery || inTheBatch) return;
    let live = true;
    void batchIds(members, batchQuery).then((ids) => {
      if (live) learn(batchQuery, groupKey(batchOf), ids.includes(id) ? ids : [id, ...ids], id, withOpen(members, id, openItem, thumbUrl));
    });
    return () => {
      live = false;
    };
  }, [id, members, batchOf, batchQuery, inTheBatch, learn, openItem, thumbUrl]);
  const asked = useRef(new Set<string>());
  // In the feed only the grouped view needs it (its members aren't listed):
  // read late, a step onto a batch would skip the rest of it.
  const near =
    (!inFeed || grouped) && feedRow.index >= 0
      ? [-2, -1, 1, 2]
          .map((d) => feedRow.items[feedRow.index + d]?._id)
          .filter((x) => x && !gathered(x))
          .join("|")
      : "";
  useEffect(() => {
    if (!near) return;
    for (const nid of near.split("|")) {
      if (asked.current.has(nid)) continue;
      asked.current.add(nid);
      void (async () => {
        try {
          const d = await queryClient.fetchQuery({
            queryKey: imageDocKey(nid),
            queryFn: ({ signal }) => fetchImage(nid, { signal }),
            staleTime: IMAGE_DOC_STALE_MS,
          });
          const of = stripOf(d.gen_batch, d.gen?.group_id);
          if (!of) return;
          const q = batchStripQuery(of, batchScope);
          const ms = await queryClient.fetchQuery(batchMembersQuery(q));
          if (ms.length > 1) learn(q, groupKey(of), await batchIds(ms, q), undefined, inFeed ? ms : undefined);
        } catch {
          asked.current.delete(nid);
        }
      })();
    }
  }, [near, queryClient, batchScope, learn, inFeed]);

  // Up or down, acted on once the image on screen is the one it was asked
  // from and its batch is read, so a press during a step isn't lost.
  const [wish, setWish] = useState<{ down: boolean; at: string } | null>(null);
  useEffect(() => {
    if (!wish) return;
    if (routeId !== wish.at) return setWish(null);
    if (pending || doc?._id !== routeId || (batchOf && !members)) return;
    setWish(null);
    if (wish.down ? !hasBatch || inTheBatch : !batchFrom) return;
    // Out of the effect, where the redraw at once can't happen.
    queueMicrotask(() => (wish.down ? enter(routeId) : leave()));
  }, [wish, routeId, pending, doc?._id, batchOf, members, hasBatch, inTheBatch, batchFrom, enter, leave]);
  // Moves at once, so the next key is the new row's, or queues it until the
  // image on screen and its batch are read; true when it surely goes
  // somewhere, so the key is taken.
  const settled = !pending && doc?._id === routeId && !(batchOf && !members);
  const move = useCallback(
    (down: boolean): boolean => {
      if (!routeId) return false;
      if (down ? inFeed || inTheBatch : !batchFrom) return false;
      if (!settled) {
        setWish({ down, at: routeId });
        return !down;
      }
      // Out of a batch with nothing else left in it, too.
      if (down && !hasBatch) return false;
      if (down) enter(routeId);
      else leave();
      return true;
    },
    [routeId, inFeed, inTheBatch, settled, hasBatch, batchFrom, enter, leave],
  );

  return { feedRow, batchRow, inTheBatch, batchKey: batchQuery, batchScope, move, leave };
}
