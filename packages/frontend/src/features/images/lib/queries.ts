// Image-wide reads: an image's versioned thumbnail URL, what the library's
// images used (checkpoints, loras, embeddings), the Overview numbers and AI
// coverage.

import { useQuery } from "@tanstack/react-query";
import { api, retryUnlessNotFound } from "@/lib/api";
import { imageFileUrl, imageUrl, resolveMediaUrl } from "@/lib/media";
import { viewerTimeZone } from "@/features/overview/lib/activity";
import { fetchAiCoverage } from "@/features/ai/lib/ai";
import { IMAGE_PICKS_PREFIX } from "./imageApi";
import type { FeedItem } from "./imageFilter";
import { PREVIEW_BATCH, pickPreviewGroup, previewTiles, type BatchPreview } from "./batchPreview";

const THUMB_URL_KEY = ["thumb-url"] as const;

/** An image's versioned thumbnail URL: `known` when at hand (lists carry
 * theirs), else looked up by its id. `gone` once it's known to be deleted or
 * hidden. */
export function useThumb(imageId: string | null | undefined, known?: string | null) {
  const q = useQuery({
    // Not under ["images"]: that prefix is the feeds', which feedCache patches.
    queryKey: [...THUMB_URL_KEY, imageId],
    queryFn: ({ signal }) =>
      api<{ thumb_url: string }>(imageUrl(imageId!, "thumb-url"), { signal }),
    enabled: !!imageId && !known,
    staleTime: 60_000,
    retry: retryUnlessNotFound,
  });
  return { src: known || (imageId ? (q.data?.thumb_url ?? null) : null), gone: !known && q.isError };
}

/** The same for an image known only by id (a cover picked in a dialog, the
 * image a remix came from). */
export const useThumbUrl = (imageId: string | null | undefined): string | null => useThumb(imageId).src;

/** Where to load an image's original file from. */
export function useOriginalUrl(imageId?: string): string | undefined {
  return useQuery({
    queryKey: ["original-url", imageId],
    queryFn: () => resolveMediaUrl(imageFileUrl(imageId!)),
    enabled: !!imageId,
    staleTime: 60_000,
  }).data;
}

/** A batch of the library's and the feed around it, for the batch setting's
 * preview: one grouped read of the newest rows (a dozen ms), then the picked
 * batch's first images. Under the picks prefix, so deletes and quarantine
 * drop rows at once, and refetched with the feeds (`invalidateFeeds`), so a
 * batch whose cover went comes back under its next image. Null until both
 * are in; a failed read draws stand-ins. */
export const BATCH_PREVIEW_KEY = [...IMAGE_PICKS_PREFIX, "batch-preview"] as const;

export function useBatchPreview(feedCount: number): BatchPreview | null {
  const groups = useQuery({
    queryKey: [...BATCH_PREVIEW_KEY, "groups"],
    queryFn: ({ signal }) => api<FeedItem[]>("/api/v1/images/groups?limit=24", { signal }),
    staleTime: 5 * 60_000,
  });
  const rows = groups.data ?? [];
  const group = pickPreviewGroup(rows);
  const members = useQuery({
    queryKey: [...BATCH_PREVIEW_KEY, "members", group],
    queryFn: ({ signal }) =>
      api<FeedItem[]>(`/api/v1/images?${new URLSearchParams({ group_id: group!, limit: String(PREVIEW_BATCH) })}`, {
        signal,
      }),
    enabled: !!group,
    staleTime: 5 * 60_000,
  });
  if (groups.isPending || (group && members.isPending)) return null;
  return previewTiles(rows, group, members.data ?? [], feedCount);
}

type Used = { name: string; count: number }[];

/** A facet list counted over one gallery view: the default feed, or with
 * `quarantined` the Quarantined view (as the feed filters). Both keys sit
 * under `[key]`, so invalidating that refreshes either. */
const facetQuery =
  <T,>(key: string, path: string) =>
  (quarantined = false) => ({
    queryKey: quarantined ? [key, "quarantined"] : [key],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api<T>(quarantined ? `${path}?quarantined=1` : path, { signal }),
  });

/** Checkpoints, embeddings and loras the library's images used, with counts
 * (the gallery's filters and the Ctrl/Cmd+K search). The `...In` forms take
 * the gallery's quarantine filter. */
export const imageModelsQueryIn = facetQuery<{ model: string; count: number }[]>(
  "image-models",
  "/api/v1/images/models",
);
export const imageEmbeddingsQueryIn = facetQuery<Used>("image-embeddings", "/api/v1/images/embeddings");
export const imageLorasQueryIn = facetQuery<Used>("image-loras", "/api/v1/images/loras");
/** Each workflow version's images in the view, by signature: the search's
 * workflow rows count what the gallery would show. */
export const imageWorkflowsQueryIn = facetQuery<{ workflow_sig: string; count: number }[]>(
  "image-workflows",
  "/api/v1/images/workflows",
);
export const imageWorkflowsQuery = imageWorkflowsQueryIn();
export const imageModelsQuery = imageModelsQueryIn();
export const imageEmbeddingsQuery = imageEmbeddingsQueryIn();
export const imageLorasQuery = imageLorasQueryIn();

/** `GET /images/sizes`, for `useSizePresets`; the Quarantined view's
 * counts sit under `[...IMAGE_SIZES_KEY, "quarantined"]`. */
export const IMAGE_SIZES_KEY = ["image-sizes"] as const;

export const AI_COVERAGE_KEY = ["aiCoverage"] as const;

/**
 * How much of the library carries AI tags. Overview, Tags and AI Tagging all
 * read it; `busy` (a job running) tightens the poll so numbers track progress.
 */
export function useAiCoverage({ busy = false } = {}) {
  return useQuery({
    queryKey: AI_COVERAGE_KEY,
    queryFn: ({ signal }) => fetchAiCoverage(signal),
    refetchInterval: busy ? 3000 : 15000,
  });
}

export type ImageStats = {
  activity: import("@/features/overview/lib/activity").DayCount[];
  quarantined: number;
};

export const IMAGE_STATS_KEY = ["image-stats"] as const;

/** Overview numbers: images per local day for the past year, and the
 * quarantine backlog. */
export function useImageStats() {
  return useQuery({
    queryKey: IMAGE_STATS_KEY,
    // A year of activity barely moves between visits; mutations that change
    // the quarantine count invalidate it (feedCache.invalidateFeeds).
    staleTime: 60_000,
    queryFn: ({ signal }) =>
      api<ImageStats>(
        // The offset is a fallback for a zone the server doesn't know.
        `/api/v1/images/stats?days=371&tz=${encodeURIComponent(viewerTimeZone())}` +
          `&tz_offset=${-new Date().getTimezoneOffset()}`,
        { signal },
      ),
  });
}

/** An image whose prompt holds the text, and the part of it around it. */
export type PromptHit = { _id: string; snippet: string };

/** The newest images of the view (`quarantined`: the Quarantined view's)
 * whose positive prompt holds `q`: the gallery search box's "Prompt
 * contains" row. */
export const promptSearchQuery = (q: string, quarantined = false, limit = 2) => ({
  queryKey: ["prompt-search", q, quarantined, limit],
  queryFn: ({ signal }: { signal: AbortSignal }) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (quarantined) params.set("quarantined", "1");
    return api<PromptHit[]>(`/api/v1/images/prompt-search?${params}`, { signal });
  },
  staleTime: 30_000,
});

/** An image the file-name search found. */
export type ImageNameHit = { _id: string; name: string; folder: string; thumb_url: string };

/** Images whose file name (or folder, inside its library) holds `q`: the
 * Ctrl/Cmd+K search's and the gallery search box's file rows. */
export const imageNameSearchQuery = (q: string, limit = 8) => ({
  queryKey: ["image-search", q, limit],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api<ImageNameHit[]>(`/api/v1/images/search?${new URLSearchParams({ q, limit: String(limit) })}`, { signal }),
  staleTime: 30_000,
});
