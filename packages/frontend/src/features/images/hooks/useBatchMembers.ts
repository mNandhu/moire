import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { BATCH_STRIP_KEY } from "@/features/images/lib/feedCache";
import type { FeedItem } from "@/features/images/lib/imageFilter";
import { BATCH_MEMBERS_MAX, batchStripQuery, type BatchOf } from "@/features/images/lib/batchStrip";

/** An image's batch-mates under the viewer's `scope` (at most
 * BATCH_MEMBERS_MAX), and the feed query that walks them. One cache entry
 * for the panel's strip and the viewer's batch row. */
export function useBatchMembers(of: BatchOf | null, scope: string) {
  const query = of ? batchStripQuery(of, scope) : "";
  const { data } = useQuery({ ...batchMembersQuery(query), enabled: !!of });
  return { members: of ? data : undefined, query };
}

/** The members' query for a batch query string (batchStripQuery), for a
 * prefetch to share the hook's cache. */
export function batchMembersQuery(query: string) {
  return {
    queryKey: [...BATCH_STRIP_KEY, query],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api<FeedItem[]>(`/api/v1/images?${query}&limit=${BATCH_MEMBERS_MAX}`, { signal }),
    staleTime: 60_000,
  };
}
