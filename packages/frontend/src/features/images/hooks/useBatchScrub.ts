import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { batchStripQuery } from "@/features/images/lib/batchStrip";
import { batchMembersQuery } from "./useBatchMembers";

/** Wait this long before fetching; hovering past a tile shouldn't hit the API. */
const HOVER_INTENT_MS = 350;
/** How long each member is shown, including the crossfade into it. Long enough
 * that a frame gets a settled dwell after the ~300ms fade in ThumbnailTile:
 * important for a 2-member batch, where a short interval just reads as an A/B
 * strobe rather than a cycle. */
const FRAME_MS = 1500;
/** Members cycled through; enough to convey the batch, bounded per hover. */
const MAX_FRAMES = 12;

/**
 * Cycles a batch tile through its members while the pointer rests on it.
 *
 * In the grouped view a batch of twenty variations collapses to one tile, and
 * the only way to see what else is in it is to open it and come back. Since
 * batches are usually near-identical seeds of one prompt, a peek is enough to
 * decide whether the batch is worth opening, which is what this gives, without
 * a navigation.
 *
 * Deliberately hover-intent gated and cached per batch: the
 * grouped feed can show hundreds of batches, and a request per pointer-cross
 * would be worse than the problem it solves.
 *
 * `peekQuery` carries the gallery's active filters (tags, quarantined, etc.)
 * so the peek is scoped the same way the grouped feed picked this tile's
 * representative; see serializeFiltersForPeek. `member` is the image it is
 * on (null: the tile's own), which the tile fades to: what is on screen is
 * the fade's to say (useCrossfade). `frames` are all it cycles through.
 */
export function useBatchScrub(
  groupId: string | null | undefined,
  active: boolean,
  peekQuery: string,
) {
  // The pointer has rested long enough. The members are then read once (and
  // kept a minute), through the cache the image view's strip reads, so a
  // score or a quarantine shows on the member it was given to. A failed read
  // just leaves the still tile; the next hover may try again.
  const [rested, setRested] = useState(false);
  useEffect(() => {
    if (!active || !groupId) return;
    const timer = setTimeout(() => setRested(true), HOVER_INTENT_MS);
    return () => {
      clearTimeout(timer);
      setRested(false);
    };
  }, [active, groupId]);
  const query = groupId ? batchStripQuery({ groupId }, peekQuery) : "";
  const { data } = useQuery({ ...batchMembersQuery(query), enabled: active && rested && !!groupId });
  const frames = useMemo(() => {
    const shown = data?.filter((d) => d.thumb_url).slice(0, MAX_FRAMES) ?? [];
    return shown.length > 1 ? shown : null;
  }, [data]);

  // Decode every frame up front so the crossfade in ThumbnailTile never
  // reveals an empty layer: a layered <img> paints nothing until its src has
  // loaded.
  const urls = active && frames ? frames.map((d) => d.thumb_url).join("\n") : "";
  useEffect(() => {
    if (!urls) return;
    for (const u of urls.split("\n")) {
      const img = new Image();
      img.src = u;
    }
  }, [urls]);

  // Advance frames only while hovered; reset to the representative on leave so
  // the grid at rest always shows the same image it showed before. A member
  // quarantined away gives its place to the next one.
  const [frame, setFrame] = useState(0);
  const total = frames?.length ?? 0;
  useEffect(() => {
    if (!active || total < 2) {
      setFrame(0);
      return;
    }
    const id = setInterval(() => setFrame((f) => (f + 1) % total), FRAME_MS);
    return () => clearInterval(id);
  }, [active, total]);

  // Frame 0 is included (not skipped) so the wrap from the last member back to
  // it is an ordinary crossfade rather than a snap: the plain list endpoint and
  // the grouped feed sort alike, so frames[0] is the same image, same URL, as
  // the tile's own representative thumbnail.
  const member = active && rested && frames ? frames[frame % total] : null;
  return { member, frames };
}
