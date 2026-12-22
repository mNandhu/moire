import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useNavigateNow } from "@/hooks/useNavigateNow";
import { useQueryClient } from "@tanstack/react-query";
import { useWalkFeed } from "./useImageFeed";
import { imageHref, serializeFilters, type Filters } from "@/features/images/lib/imageFilter";
import { useSteps } from "@/lib/stepList";
import { fetchImage } from "@/features/images/lib/imageApi";
import { imageDocKey } from "@/features/images/lib/feedCache";
import { useCloseImageView } from "@/features/images/components/viewer/ImageViewLoading";
import { imageFileUrl, loadImage, resolveMediaUrl } from "@/lib/media";

// How long a fetched image doc stays fresh. Shared by the current-image query
// and the neighbour prefetch so stepping through the feed reuses prefetched
// docs rather than refetching them.
export const IMAGE_DOC_STALE_MS = 30_000;

// Longest the view will hold the previous image while waiting on the next one
// to decode. Past this we show it regardless rather than appear stuck.
const MAX_HOLD_MS = 2000;

// A page's own step list: one page, nothing more to fetch.
const NO_PAGES = {
  hasNextPage: false,
  isFetchingNextPage: false,
  isPending: false,
  isError: false,
  fetchNextPage: () => Promise.resolve(),
};

/**
 * ImageView's walk through the shared Image feed, or, opened from the grouped
 * view, through its batches (see useWalkFeed). `routeId` is where the URL
 * points; the returned `id` is the image actually on screen. They diverge
 * only while a not-yet-decoded image is being waited on (`pending`); see the
 * commit-on-decode effect below. `index` tracks `routeId`, not `id`; `shown`
 * is the feed item on screen. Owns the neighbour preload, paging the feed
 * ahead, stepping, and leaving the view. Opened with a list of its own (see
 * `StepListContext`, e.g. from Generate), it steps through just that list.
 */
export function useImageStepper(
  filters: Filters,
  routeId: string | undefined,
  /** Folds the walk: batch-mates as one tile (see useFoldedBatches). */
  fold?: <T extends { _id: string }>(items: readonly T[]) => readonly T[],
) {
  const navigate = useNavigateNow();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [displayId, setDisplayId] = useState<string | undefined>(routeId);
  const id = displayId ?? routeId;
  // Read off the two, not kept as state: set by an effect, it said "settled"
  // for the first frame of a held step.
  const pending = !!routeId && routeId !== id;
  // Start of the current divergence between route and display, so the hold
  // ceiling is measured from the first keypress rather than restarted by each
  // one; otherwise a held arrow key defers it forever.
  const holdStartRef = useRef<number | null>(null);
  // Resolved media URLs keyed by image id (only non-passthrough modes populate
  // this). Kept as a map so an id change never renders the *previous* image's
  // URL for a frame; the endpoint below is always derivable synchronously.
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  // Holds decoded neighbour bitmaps alive so the browser keeps them in its
  // decoded-image cache; without a live reference they are collectable and the
  // preload buys nothing but the HTTP hit.
  const preloadedRef = useRef<Map<string, HTMLImageElement>>(new Map());
  // The preloaded neighbours whose decode has finished.
  const decodedRef = useRef<Set<string>>(new Set());
  // A step onto one of those needs no wait: show it in this render. Going
  // through the commit-on-decode effect below cost a render that only marked
  // the step pending and a promise hop before the image was shown.
  if (routeId && displayId && routeId !== displayId && decodedRef.current.has(routeId)) {
    setDisplayId(routeId);
  }

  const filterQuery = useMemo(
    () => serializeFilters(filters).toString(),
    [filters],
  );
  const toImage = useCallback(
    (imgId: string) => imageHref(imgId, filterQuery),
    [filterQuery],
  );
  // Stepping to another image replaces the current history entry rather than
  // pushing a new one, for two reasons: it must carry `backgroundLocation`
  // forward or the gallery `<Routes>` (RootRoutes) stops matching the
  // background location and the gallery underneath unmounts mid-session; and
  // it keeps exactly one entry between the gallery and the viewer no matter
  // how many images were stepped through, so `goBack`'s single `navigate(-1)`
  // always exits in one Escape/Back press instead of walking back one image
  // at a time.
  const navigateToImage = useCallback(
    (imgId: string) =>
      navigate(toImage(imgId), { replace: true, state: location.state }),
    [navigate, toImage, location.state],
  );
  const { close: goBack, closing } = useCloseImageView(filterQuery);

  // A page's own list replaces the feed, which then stays idle: paging it
  // looking for an image that is not there would walk the whole library.
  // Every paging path below reads `feed`, so with a list none can fetch
  // (`enabled` only stops the automatic fetches, not `fetchNextPage`).
  const steps = useSteps(location);
  const query = useWalkFeed(filters, !steps);
  const feed = steps ? { ...NO_PAGES, items: steps } : query;
  const items = feed.items;
  const list = useMemo(() => (fold ? (fold(items) as typeof items) : items), [items, fold]);
  const index = useMemo(
    () => (routeId ? list.findIndex((x) => x._id === routeId) : -1),
    [routeId, list],
  );
  // The feed item for the image on screen (by `id`, not `index`: those
  // diverge while a step is held pending). A deep link's image may not be in
  // the feed at all.
  const shown = useMemo(() => list.find((x) => x._id === id), [id, list]);

  // The file URL is derived synchronously from the id, so the very first render
  // after an arrow-key navigation already points at the right image. The async
  // resolve only *overrides* it for modes that need a per-image resolve.
  const fileUrl = useMemo(() => {
    if (!id) return null;
    const ep = imageFileUrl(id);
    return resolvedUrls[id] ?? ep;
  }, [id, resolvedUrls]);

  useEffect(() => {
    if (!id || resolvedUrls[id]) return;
    const ep = imageFileUrl(id);
    let cancelled = false;
    resolveMediaUrl(ep)
      .then((u) => {
        if (cancelled || u === ep) return;
        setResolvedUrls((prev) => ({ ...prev, [id]: u }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id, resolvedUrls]);

  // Commit-on-decode. Navigating only *requests* an image; the view keeps
  // showing the current one, image and details panel together, until the
  // requested image has decoded and can be painted in the same frame. Warm
  // (preloaded) images resolve immediately, so stepping stays instant; cold
  // ones hold the last good frame instead of tearing the stage away from the
  // panel. Holding the arrow key through a cold stretch coalesces naturally:
  // each new request supersedes the last, so only the final image is awaited.
  useEffect(() => {
    if (!routeId || routeId === displayId) {
      holdStartRef.current = null;
      return;
    }
    let cancelled = false;
    const commit = () => {
      if (cancelled) return;
      holdStartRef.current = null;
      setDisplayId(routeId);
    };
    // Nothing on screen yet (first mount / deep link): show it straight away.
    if (!displayId) {
      commit();
      return;
    }
    // Never hold the old frame hostage. The deadline is anchored to when the
    // route first ran ahead of the display, so holding a key cannot push it
    // back indefinitely.
    if (holdStartRef.current === null) holdStartRef.current = Date.now();
    const elapsed = Date.now() - holdStartRef.current;
    const timer = window.setTimeout(commit, Math.max(0, MAX_HOLD_MS - elapsed));
    const ep = imageFileUrl(routeId);
    void loadImage(routeId).then(({ src: u }) => {
      // Hand the resolved URL to the render path, so the <img> points at the
      // exact URL that was just decoded rather than re-resolving it.
      if (u && u !== ep && !cancelled) {
        setResolvedUrls((prev) => ({ ...prev, [routeId]: u }));
      }
      commit();
    }, commit);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [routeId, displayId]);

  // If the current id isn't in the loaded feed pages yet, keep paging until
  // it appears or the feed is exhausted. fetchNextPage reads the shared cache.
  useEffect(() => {
    if (!routeId || index !== -1) return;
    if (feed.hasNextPage && !feed.isFetchingNextPage) feed.fetchNextPage();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the query result is a new object every render; the listed fields are what the effect reads
  }, [
    routeId,
    index,
    feed.hasNextPage,
    feed.isFetchingNextPage,
    feed.fetchNextPage,
  ]);

  // Preload the neighbourhood around the current image so arrow-stepping never
  // waits on the network *or* the decoder. Forward-biased and three deep in
  // that direction, because a held arrow key outruns a +-1 window.
  useEffect(() => {
    if (!list.length || index < 0) return;
    const offsets = [1, -1, 2, 3, -2];
    const wanted = new Set<string>();

    for (const off of offsets) {
      const it = list[index + off];
      if (!it) continue;
      wanted.add(it._id);

      // The full doc: prefetching it is what removes the `data === undefined`
      // phase on arrival, so the sidebar never blanks either.
      void queryClient.prefetchQuery({
        queryKey: imageDocKey(it._id),
        queryFn: ({ signal }) => fetchImage(it._id, { signal }),
        // Without this the prefetch is stale on arrival and every step would
        // refetch the neighbours it already fetched one step ago.
        staleTime: IMAGE_DOC_STALE_MS,
      });

      if (preloadedRef.current.has(it._id)) continue;
      const img = new Image();
      preloadedRef.current.set(it._id, img);
      // Low priority: never let a neighbour compete with the image actually on
      // screen. loadImage decodes off the main navigation path; without that
      // the bitmap is only decoded when first painted, which is the stall.
      loadImage(it._id, { priority: "low", img }).then(
        ({ src: u }) => {
          // Still wanted: evicted meanwhile, it is no longer held decoded.
          if (preloadedRef.current.get(it._id) !== img) return;
          // The URL it decoded from, for a step that shows it at once (as
          // the commit-on-decode path does).
          if (u && u !== imageFileUrl(it._id)) setResolvedUrls((prev) => ({ ...prev, [it._id]: u }));
          decodedRef.current.add(it._id);
        },
        () => {},
      );
    }

    // Keep the retained set small: holding every visited bitmap alive would
    // grow unbounded over a long browsing session.
    wanted.add(list[index]._id);
    for (const [key, img] of preloadedRef.current) {
      if (wanted.has(key)) continue;
      // Abort anything still downloading: an original the user has already
      // blown past should not keep competing for bandwidth.
      if (!img.complete) img.src = "";
      preloadedRef.current.delete(key);
      decodedRef.current.delete(key);
    }
  }, [index, list, queryClient]);

  // Page ahead before hitting the tail, so `goNext` never has to await a fetch.
  useEffect(() => {
    if (index < 0 || !feed.hasNextPage || feed.isFetchingNextPage) return;
    if (index >= list.length - 3) void feed.fetchNextPage();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the query result is a new object every render; the listed fields are what the effect reads
  }, [
    index,
    list.length,
    feed.hasNextPage,
    feed.isFetchingNextPage,
    feed.fetchNextPage,
  ]);

  // Arrows pressed where the list can't take them yet: past its loaded end,
  // or before it holds the open image (its first page still loading, just
  // into a batch). `by` steps from `from`, taken once the list can; `held` is
  // what was asked of the image they lead to meanwhile (`onTarget`), each
  // with the steps taken before it.
  const waitRef = useRef<{ from: string; by: number; held: { by: number; run: (id: string) => void }[] } | null>(null);
  const jumpTo = useCallback(
    (imgId: string) => {
      waitRef.current = null;
      navigateToImage(imgId);
    },
    [navigateToImage],
  );

  const { hasNextPage, isFetchingNextPage, isPending, isError, fetchNextPage } = feed;
  /** Take the waiting steps as far as the list goes: the image they reach, or
   * null to stay. What the list can't answer yet keeps waiting, a read that
   * failed only for a new press (`asked`), which tries it again. */
  const takeWaiting = useCallback((asked: boolean): string | null => {
    const w = waitRef.current;
    if (!w) return null;
    if (w.from !== routeId) {
      // The view has gone elsewhere since.
      waitRef.current = null;
      return null;
    }
    const more = (hasNextPage || isPending) && (asked || !isError || isFetchingNextPage);
    if (index < 0) {
      if (more) return null;
      // Not in the list after all, or its read failed: the steps lead nowhere.
      waitRef.current = null;
      for (const h of w.held) h.run(w.from);
      return null;
    }
    const clamp = (i: number) => Math.min(Math.max(i, 0), list.length - 1);
    const known = (by: number) => index + by < list.length || !more;
    const at = clamp(index + w.by);
    for (const h of w.held) if (known(h.by)) h.run(list[clamp(index + h.by)]._id);
    waitRef.current = known(w.by)
      ? null
      : {
          from: list[at]._id,
          by: index + w.by - at,
          held: w.held.filter((h) => !known(h.by)).map((h) => ({ ...h, by: index + h.by - at })),
        };
    return at === index ? null : list[at]._id;
  }, [routeId, index, list, hasNextPage, isPending, isError, isFetchingNextPage]);

  const step = useCallback(
    (by: 1 | -1) => {
      if (!routeId) return;
      if (waitRef.current?.from === routeId) waitRef.current.by += by;
      else waitRef.current = { from: routeId, by, held: [] };
      const to = takeWaiting(true);
      if (to) navigateToImage(to);
      // Past the loaded end: the page-ahead effect has usually started the
      // next page already.
      if (waitRef.current && hasNextPage && !isFetchingNextPage) void fetchNextPage();
    },
    [routeId, takeWaiting, navigateToImage, hasNextPage, isFetchingNextPage, fetchNextPage],
  );
  const goPrev = useCallback(() => step(-1), [step]);
  const goNext = useCallback(() => step(1), [step]);

  /** Run `run` on the image the user has stepped to: the route's, or, with
   * arrows still waiting on the list, the one they lead to, once known. */
  const onTarget = useCallback(
    (run: (id: string) => void) => {
      if (!routeId) return;
      const w = waitRef.current;
      if (w?.from === routeId) w.held.push({ by: w.by, run });
      else run(routeId);
    },
    [routeId],
  );

  // The list grew, or gave up: take what was waiting on it. Out of the
  // effect, where the redraw at once that navigateToImage asks for can't
  // happen.
  useEffect(() => {
    const to = takeWaiting(false);
    if (to) queueMicrotask(() => navigateToImage(to));
  }, [takeWaiting, navigateToImage]);

  const hasMore = feed.hasNextPage;
  // The filmstrip pages the feed as it is scrubbed toward the loaded end.
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return { id, shown, pending, index, list, fileUrl, goPrev, goNext, onTarget, goBack, closing, hasMore, jumpTo, loadMore };
}
