import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useImageFeed } from "./useImageFeed";
import { IMAGE_DOC_STALE_MS } from "./useImageStepper";
import { batchMembersQuery, useBatchMembers } from "./useBatchMembers";
import { fetchImage, fetchImageIds } from "@/features/images/lib/imageApi";
import { imageDocKey } from "@/features/images/lib/feedCache";
import {
  imageHref,
  PAGE_LIMIT,
  parseFilters,
  serializeFiltersForPeek,
  type Filters,
  type ImageDetail,
} from "@/features/images/lib/imageFilter";
import {
  BATCH_MEMBERS_MAX,
  batchFromOf,
  batchStripQuery,
  enterBatchState,
  foldBatches,
  inBatch,
  leaveBatch,
  stripOf,
  type KnownBatch,
} from "@/features/images/lib/batchStrip";
import { useSteps, type StepItem } from "@/lib/stepList";
import { getViewContext } from "@/lib/viewContext";

/** One of the filmstrip's rows: what it shows, the open image's place in it,
 * and what picking a tile does. */
export type StripRow = {
  items: readonly StepItem[];
  index: number;
  onPick: (id: string) => void;
  loadMore: () => void;
};

/**
 * The batches the view has read, folded out of the feed it walks: each shows
 * as one tile (see foldBatches), so the feed's arrows step over a batch
 * rather than through it. Called before the stepper, which walks `fold`'s
 * list; `learn` records a batch, with `rep` (the open image) standing for it
 * from then on, or without one (read ahead) its first image in the list.
 */
export function useFoldedBatches(routeId: string | undefined) {
  const location = useLocation();
  const batchFrom = batchFromOf(location.state);
  const [known, setKnown] = useState<ReadonlyMap<string, KnownBatch>>(() => new Map());
  const learn = useCallback((key: string, ids: readonly string[], rep?: string) => {
    setKnown((m) => {
      const was = m.get(key);
      const next = rep && ids.includes(rep) ? rep : (was?.rep ?? "");
      if (was && was.ids.length === ids.length && was.rep === next) return m;
      return new Map(m).set(key, { ids, rep: next });
    });
  }, []);
  // In a batch, its row has its images: the feed keeps the tile it was left from.
  const keep = batchFrom?.id ?? routeId;
  const fold = useCallback(
    <T extends { _id: string }>(items: readonly T[]) => foldBatches(items, known.values(), keep),
    [known, keep],
  );
  return { fold, learn, batchFrom };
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
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { fold, learn, batchFrom } = folded;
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
  const fromFeed = useImageFeed(fromFilters, PAGE_LIMIT, inTheBatch && !!batchFrom && !fromSteps);

  // The batch's row from its members: on the feed, and in the batch until
  // the stepper's list of it has the open image.
  const membersRow: StripRow | null = useMemo(() => {
    if (!id || !hasBatch || !members) return null;
    const ms: StepItem[] = members;
    const items = ms.some((m) => m._id === id) ? ms : [{ _id: id, width: null, height: null, thumb_url: thumbUrl }, ...ms];
    return {
      items,
      index: items.findIndex((m) => m._id === id),
      onPick: inTheBatch ? stepper.onPick : enter,
      loadMore: () => {},
    };
  }, [id, hasBatch, members, thumbUrl, inTheBatch, stepper.onPick, enter]);

  const fromItems = fromSteps ?? fromFeed.items;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = fromFeed;
  const heldFeedRow: StripRow | null = useMemo(() => {
    if (!inTheBatch || !batchFrom) return null;
    const mates = new Set(stepper.items.map((x) => x._id));
    const items = fold(fromItems.filter((x) => x._id === batchFrom.id || !mates.has(x._id)));
    return {
      items,
      index: items.findIndex((x) => x._id === batchFrom.id),
      onPick: leave,
      loadMore: () => {
        if (!fromSteps && hasNextPage && !isFetchingNextPage) void fetchNextPage();
      },
    };
  }, [inTheBatch, batchFrom, stepper.items, fromItems, fold, leave, fromSteps, hasNextPage, isFetchingNextPage, fetchNextPage]);
  // The tile it was entered from may be past the feed's loaded pages (a
  // reload in the batch starts the feed over): page on until it's there.
  const heldMissing = !!heldFeedRow && heldFeedRow.index < 0;
  useEffect(() => {
    if (heldMissing && !fromSteps && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [heldMissing, fromSteps, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const feedRow = heldFeedRow ?? stepper;
  const batchRow = inTheBatch && batchFrom && stepper.index >= 0 ? stepper : membersRow;

  // The open image's batch, and those of the feed row's tiles either side,
  // read ahead so a batch is one tile before the arrows reach it.
  // Not the batch the view already walks: that list is the batch.
  useEffect(() => {
    if (!id || !members || !batchQuery || inTheBatch) return;
    let live = true;
    void batchIds(members, batchQuery).then((ids) => {
      if (live) learn(batchQuery, ids.includes(id) ? ids : [id, ...ids], id);
    });
    return () => {
      live = false;
    };
  }, [id, members, batchQuery, inTheBatch, learn]);
  const asked = useRef(new Set<string>());
  const near =
    feedRow.index >= 0
      ? [-2, -1, 1, 2]
          .map((d) => feedRow.items[feedRow.index + d]?._id)
          .filter(Boolean)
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
          if (ms.length > 1) learn(q, await batchIds(ms, q));
        } catch {
          asked.current.delete(nid);
        }
      })();
    }
  }, [near, queryClient, batchScope, learn]);

  // Up or down, acted on once the image on screen is the one it was asked
  // from and its batch is read, so a press during a step isn't lost.
  const [wish, setWish] = useState<{ down: boolean; at: string } | null>(null);
  useEffect(() => {
    if (!wish) return;
    if (routeId !== wish.at) return setWish(null);
    if (pending || doc?._id !== routeId || (batchOf && !members)) return;
    setWish(null);
    if (!hasBatch || wish.down === inTheBatch) return;
    if (wish.down) enter(routeId);
    else leave();
  }, [wish, routeId, pending, doc?._id, batchOf, members, hasBatch, inTheBatch, enter, leave]);
  // Queues the move (it may land once the image on screen and its batch are
  // read); true when it surely goes somewhere, so the key is taken.
  const settled = !pending && doc?._id === routeId && !(batchOf && !members);
  const move = useCallback(
    (down: boolean): boolean => {
      if (!routeId) return false;
      if (down ? inTheBatch : !inTheBatch || !batchFrom) return false;
      setWish({ down, at: routeId });
      return !down || (settled && hasBatch);
    },
    [routeId, inTheBatch, settled, hasBatch, batchFrom],
  );

  return { feedRow, batchRow, inTheBatch, batchKey: batchQuery, batchScope, move };
}
