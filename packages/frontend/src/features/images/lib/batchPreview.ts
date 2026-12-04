// What a batch setting's preview draws: a real batch of the library's and
// the feed around it, padded with drawn tiles where the library runs short.
// Pure, so the cases (no images, no batches, a small library) are tested.

import { smallThumb } from "@/lib/media";
import type { FeedItem } from "./imageFilter";

/** A tile: an image, or a drawn stand-in tinted `hue`. */
export type PreviewTile = { src?: string; hue: number };

export type BatchPreview = {
  /** The batch, in order; the open image is its second. */
  batch: PreviewTile[];
  feed: PreviewTile[];
};

/** Batch size drawn when the library offers none to show. */
export const PREVIEW_BATCH = 4;
// Stand-ins: the batch in the brand's violet, the feed in cool, quiet hues.
const BATCH_HUE = 262;
const FEED_HUES = [214, 188, 236, 172, 292, 204, 226, 280, 182, 248, 196, 220, 270];

const shown = (r: FeedItem) => !!r.thumb_url && !r.quarantined;

/** The batch to show from the grouped view's newest rows: the first with
 * `PREVIEW_BATCH` or more images, else the largest; null when none has two. */
export function pickPreviewGroup(rows: readonly FeedItem[]): string | null {
  let best: FeedItem | null = null;
  for (const r of rows) {
    if (!r.group_id || (r.group_count ?? 1) < 2 || !shown(r)) continue;
    if ((r.group_count ?? 0) >= PREVIEW_BATCH) return r.group_id;
    if (!best || (r.group_count ?? 0) > (best.group_count ?? 0)) best = r;
  }
  return best?.group_id ?? null;
}

/**
 * The tiles: the picked batch's members (`members`, fetched apart) and the
 * other rows as the feed, `feedCount` long. Short of images, drawn tiles fill
 * in; with no batch, the newest image stands open among drawn batch-mates, so
 * no unrelated images pass for a batch.
 */
export function previewTiles(
  rows: readonly FeedItem[],
  group: string | null,
  members: readonly FeedItem[],
  feedCount: number,
): BatchPreview {
  const img = (r: FeedItem, hue: number): PreviewTile => ({ src: smallThumb(r.thumb_url!), hue });
  const drawnBatch = (i: number): PreviewTile => ({ hue: BATCH_HUE + i * 9 });

  const own = members.filter(shown).slice(0, PREVIEW_BATCH);
  const others = rows.filter((r) => shown(r) && (!group || r.group_id !== group));
  let batch: PreviewTile[];
  if (group && own.length >= 2) {
    batch = own.map((r, i) => img(r, BATCH_HUE + i * 9));
  } else {
    // No batch to show: the newest image open, its batch-mates drawn.
    const open = others.shift();
    batch = Array.from({ length: PREVIEW_BATCH }, (_, i) => (i === 1 && open ? img(open, BATCH_HUE) : drawnBatch(i)));
  }
  const feed = Array.from({ length: feedCount }, (_, i): PreviewTile => {
    const hue = FEED_HUES[i % FEED_HUES.length];
    return others[i] ? img(others[i], hue) : { hue };
  });
  return { batch, feed };
}

/** A drawn tile's paint: a soft two-stop wash of its hue. */
export const drawnTile = (hue: number) =>
  `linear-gradient(155deg, hsl(${hue} 32% 34%), hsl(${hue + 24} 26% 17%))`;
