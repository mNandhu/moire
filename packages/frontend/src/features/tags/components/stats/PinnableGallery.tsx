import { useCallback, useEffect, useRef } from "react";
import { VirtualizedGrid } from "@/features/images/components/VirtualizedGrid";
import { GallerySkeleton } from "@/features/images/components/GallerySkeleton";
import { DensityControl } from "@/features/images/components/DensityControl";
import { useDensity } from "@/features/images/hooks/useDensity";
import { useImageFeed } from "@/features/images/hooks/useImageFeed";
import { useOpenImage } from "@/features/images/hooks/useOpenImage";
import { usePinCover } from "@/features/characters/hooks/usePinCover";
import { scrollParent } from "@/lib/dom";
import { FETCH_AHEAD_PX } from "@/features/images/lib/masonryLayout";
import { PAGE_LIMIT, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { PendingVeil, PinButton } from "./PinButton";

/**
 * A character's or tag's own images on its page, in the gallery's grid:
 * masonry at each image's shape, the gallery's zoom, paged in as you scroll.
 * Clicking one opens it in the viewer over the page, stepping through these
 * images; the pin on hover makes it the cover (a person's avatar) of `pinTag`.
 * The Tags page's side panel keeps the small square strip (PinnableImageGrid).
 */
export function PinnableGallery({
  filters,
  context,
  pinTag,
  pinned,
  noun,
  count,
  onPick,
}: {
  filters: Filters;
  /** What the images are, named in the view's corner (the tag, the character). */
  context: string;
  /** The tag whose cover the pin sets. */
  pinTag: string;
  pinned: string | null;
  noun: "avatar" | "cover";
  count: number;
  /** Pinning goes through this instead (a character's avatar opens the crop
   * dialog); unpinning stays here. */
  onPick?: (imageId: string) => void;
}) {
  const { pin, pending } = usePinCover(noun);
  // A stable opener, so the grid's memoized tiles hold across renders.
  const open = useOpenImage(filters, context);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpen = useCallback((id: string) => openRef.current(id), []);
  const density = useDensity();
  const { items, hasNextPage, fetchNextPage, isFetchingNextPage, isLoading } = useImageFeed(filters, PAGE_LIMIT);

  // Page in the next batch once the sentinel comes within FETCH_AHEAD_PX of
  // the view, as the gallery does. The root is the scroller the grid itself
  // finds (scrollParent): a margin on the document viewport would be clipped
  // by it.
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasNextPage || isFetchingNextPage) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) void fetchNextPage();
      },
      {
        root: scrollParent(el),
        rootMargin: `0px 0px ${FETCH_AHEAD_PX}px 0px`,
      },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const tileAction = useCallback(
    (img: FeedItem) => {
      const on = img._id === pinned;
      return (
        <>
          {pending === img._id && <PendingVeil className="rounded-xl" />}
          <PinButton
            on={on}
            pending={pending === img._id}
            disabled={pending !== null}
            noun={noun}
            className="right-2 top-2"
            onClick={() => (onPick && !on ? onPick(img._id) : void pin(pinTag, img._id, { unpin: on }))}
          />
        </>
      );
    },
    [pinned, pending, noun, onPick, pin, pinTag],
  );

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-2xs uppercase tracking-wider text-faint">Images · {count.toLocaleString()}</h2>
        <DensityControl
          onZoomIn={density.zoomIn}
          onZoomOut={density.zoomOut}
          atMin={density.atMin}
          atMax={density.atMax}
        />
      </div>
      {isLoading ? (
        <GallerySkeleton density={density.density} rows={2} />
      ) : (
        <VirtualizedGrid items={items} onOpen={onOpen} density={density.density} tileAction={tileAction} />
      )}
      <div ref={sentinelRef} className="h-8" />
    </section>
  );
}
