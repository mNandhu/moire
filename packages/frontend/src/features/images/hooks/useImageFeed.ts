import { useMemo } from "react";
import { infiniteQueryOptions, useInfiniteQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { PAGE_LIMIT, isGroupedView, type Filters, type FeedItem } from "@/features/images/lib/imageFilter";
import { filtersFrom } from "@/features/images/hooks/useFilters";
import { ApiError } from "@/lib/api";
import { IMAGE_FEED_PREFIX, IMAGE_GROUPS_PREFIX, fetchImagesPage, fetchGroupsPage, type FeedPage } from "@/features/images/lib/imageApi";

/** A filter the server refused (a 4xx: a search it can't run) is not
 * retried; anything else is, as by default. */
const feedRetry = (failures: number, error: unknown) =>
  !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 3;

/**
 * Query key for the Image feed. Keyed by the Image filter so the gallery and
 * ImageView share one cache when they hold the same filter; paging in one is
 * visible to the other. See CONTEXT.md › Frontend › Image feed.
 *
 * `group` is left out: /images ignores it, so the flat cache is one entry on
 * either side of the Group toggle.
 */
export function imageFeedKey(filters: Filters, limit: number) {
  return [...IMAGE_FEED_PREFIX, limit, { ...filters, group: false }] as const;
}

function imageFeedOptions(filters: Filters, limit: number) {
  return infiniteQueryOptions({
    queryKey: imageFeedKey(filters, limit),
    queryFn: ({ pageParam, signal }) =>
      fetchImagesPage(filters, { cursor: pageParam, limit, signal }),
    initialPageParam: null as string | null,
    // The server sends no cursor after its last page. Not the page's length:
    // a removal patched into a cached page shortens it without ending the list.
    getNextPageParam: (lastPage: FeedPage) => lastPage.next ?? undefined,
    retry: feedRetry,
  });
}

/**
 * Starts the gallery's first feed page before React renders, when the app
 * opens on the gallery: otherwise it waits for the first render and the
 * startup requests queued ahead of it. The gallery's own query picks up
 * this one in flight (same key and options).
 */
export function prefetchGalleryFeed(qc: QueryClient, url: Location = window.location) {
  if (url.pathname !== "/") return;
  const filters = filtersFrom(new URLSearchParams(url.search));
  if (isGroupedView(filters)) return;
  void qc.prefetchInfiniteQuery(imageFeedOptions(filters, PAGE_LIMIT));
}

/**
 * The Image feed: a cursor-paged stream of Images matching `filters`.
 * Wraps TanStack `useInfiniteQuery`; exposes the flattened `items` alongside
 * the usual query controls (`fetchNextPage`, `hasNextPage`, …). `enabled`
 * false keeps it idle (the gallery's grouped view shows groups instead).
 */
export function useImageFeed(
  filters: Filters,
  limit: number = PAGE_LIMIT,
  enabled: boolean = true,
) {
  const query = useInfiniteQuery({ ...imageFeedOptions(filters, limit), enabled });

  const items = useMemo<FeedItem[]>(
    () => query.data?.pages.flatMap((p) => p.items) ?? [],
    [query.data],
  );

  return { ...query, items };
}

/**
 * What the gallery lists under `filters`, for a view that steps through it:
 * the feed, or with batches grouped one tile per batch. The gallery's own
 * cache either way, so an image opened from it is already there.
 */
export function useWalkFeed(filters: Filters, enabled: boolean) {
  const grouped = isGroupedView(filters);
  const feed = useImageFeed(filters, PAGE_LIMIT, enabled && !grouped);
  const groups = useImageGroups(filters, enabled && grouped);
  return grouped ? groups : feed;
}

/**
 * The grouped (batch-collapsed) view of the feed. Cursor-paged like the feed;
 * each item is a batch representative carrying `group_count`. Same filter
 * shape as the feed.
 */
export function useImageGroups(
  filters: Filters,
  enabled: boolean,
  limit: number = PAGE_LIMIT,
) {
  const usual = useQueryClient().getDefaultOptions().queries?.staleTime;
  const query = useInfiniteQuery({
    queryKey: [...IMAGE_GROUPS_PREFIX, limit, filters] as const,
    enabled,
    // A list with a tile held in place (see takeImageOut) is read again on
    // the next visit, for the server's order. Not when the image view opens
    // over the gallery still showing it: its tiles would move. On the pages,
    // not an invalidation, which paging on would clear.
    staleTime: (q) => {
      const data = q.state.data as InfiniteData<FeedPage> | undefined;
      if (q.getObserversCount() <= 1 && data?.pages.some((p) => p.held)) return 0;
      return typeof usual === "number" ? usual : 0;
    },
    queryFn: ({ pageParam, signal }) =>
      fetchGroupsPage(filters, { cursor: pageParam, limit, signal }),
    initialPageParam: null as string | null,
    // The server sends no cursor after its last page. Not the page's length:
    // a removal patched into a cached page shortens it without ending the list.
    getNextPageParam: (lastPage: FeedPage) => lastPage.next ?? undefined,
    retry: feedRetry,
  });

  const items = useMemo<FeedItem[]>(
    // A batch whose head stopped matching between page fetches (tagged
    // under an Untagged filter, or quarantined, its tile kept in place) heads
    // a later page too: show it once.
    () => {
      const seen = new Set<string>();
      return (query.data?.pages.flatMap((p) => p.items) ?? []).filter((it) => {
        const key = it.group_id ?? it._id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },
    [query.data],
  );

  return { ...query, items };
}
