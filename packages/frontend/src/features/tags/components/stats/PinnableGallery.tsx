import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { VirtualizedGrid } from "@/features/images/components/VirtualizedGrid";
import { GallerySkeleton } from "@/features/images/components/GallerySkeleton";
import { DensityControl } from "@/features/images/components/DensityControl";
import { useDensity } from "@/features/images/hooks/useDensity";
import { useImageFeed } from "@/features/images/hooks/useImageFeed";
import { useOpenImage } from "@/features/images/hooks/useOpenImage";
import { usePinCover } from "@/features/characters/hooks/usePinCover";
import { scrollParent } from "@/lib/dom";
import { FETCH_AHEAD_PX, firstRowRight, type Reserve } from "@/features/images/lib/masonryLayout";
import { PAGE_LIMIT, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { PendingVeil, PinButton } from "./PinButton";

/**
 * A character's or tag's own images on its page, in the gallery's grid:
 * masonry at each image's shape, the gallery's zoom, paged in as you scroll.
 * Clicking one opens it in the viewer over the page, stepping through these
 * images; the pin on hover makes it the cover (a person's avatar) of `pinTag`.
 * The Tags page's side panel keeps the small square strip (PinnableImageGrid).
 *
 * With `beside`, a sidebar laid over the page's right edge, the grid starts
 * level with whatever is above it and flows round the sidebar: the columns
 * under it start below its foot, so a tall sidebar holds no column empty.
 */
export function PinnableGallery({
  filters,
  context,
  pinTag,
  pinned = null,
  noun = "cover",
  count,
  onPick,
  beside,
  heading,
}: {
  filters: Filters;
  /** What the images are, named in the view's corner (the tag, the character). */
  context: string;
  /** The tag whose cover the pin sets; no pin without one. */
  pinTag?: string;
  pinned?: string | null;
  noun?: "avatar" | "cover";
  count: number;
  /** Pinning goes through this instead (a character's avatar opens the crop
   * dialog); unpinning stays here. */
  onPick?: (imageId: string) => void;
  /** The page's sidebar, absolutely placed over the grid's right edge on a
   * wide screen (in the flow, above the grid, on a narrow one). */
  beside?: RefObject<HTMLElement | null>;
  /** In place of its title. */
  heading?: ReactNode;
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
            onClick={() => (onPick && !on ? onPick(img._id) : void pin(pinTag!, img._id, { unpin: on }))}
          />
        </>
      );
    },
    [pinned, pending, noun, onPick, pin, pinTag],
  );

  const sectionRef = useRef<HTMLElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const { reserve, overSidebar, width } = useBesideReserve(beside, sectionRef, hostRef);
  // Beside the sidebar, the zoom ends over the first row's last tile, not at
  // the sidebar's edge (the tiles end short of it by a part of a column).
  // With no tile beside it (every column starts below), it keeps clear of it.
  const rowRight = reserve ? firstRowRight(width, density.density, reserve) : width;
  const headerPad = !overSidebar ? 0 : rowRight < width ? width - rowRight : overSidebar;

  return (
    <section ref={sectionRef}>
      <div className="mb-2 flex items-center justify-between gap-3" style={{ paddingRight: headerPad || undefined }}>
        {heading ?? <h2 className="text-2xs uppercase tracking-wider text-faint">Images · {count.toLocaleString()}</h2>}
        <DensityControl
          onZoomIn={density.zoomIn}
          onZoomOut={density.zoomOut}
          atMin={density.atMin}
          atMax={density.atMax}
        />
      </div>
      <div ref={hostRef}>
        {isLoading ? (
          <div style={{ paddingRight: reserve?.width }}>
            <GallerySkeleton density={density.density} rows={2} />
          </div>
        ) : (
          <VirtualizedGrid
            items={items}
            onOpen={onOpen}
            density={density.density}
            tileAction={pinTag === undefined ? undefined : tileAction}
            reserve={reserve}
          />
        )}
      </div>
      <div ref={sentinelRef} className="h-8" />
    </section>
  );
}

/** Space kept between the sidebar and the tiles beside or under it (the
 * page's gap-8). */
const BESIDE_GAP = 32;

/**
 * Where the sidebar sits over the grid: the block the grid flows round
 * (`reserve`, measured from the grid's top-right corner), how far the heading
 * row must keep clear of it (`overSidebar`, 0 once the sidebar ends above it)
 * and the grid's width. Nothing while the sidebar is in the flow (a narrow
 * screen).
 */
function useBesideReserve(
  beside: RefObject<HTMLElement | null> | undefined,
  sectionRef: RefObject<HTMLElement | null>,
  hostRef: RefObject<HTMLDivElement | null>,
) {
  const [state, setState] = useState<{ reserve: Reserve | null; overSidebar: number; width: number }>({
    reserve: null,
    overSidebar: 0,
    width: 0,
  });

  useLayoutEffect(() => {
    const aside = beside?.current;
    const section = sectionRef.current;
    const host = hostRef.current;
    if (!aside || !section || !host) return;
    const measure = () => {
      let next: typeof state = { reserve: null, overSidebar: 0, width: host.clientWidth };
      if (getComputedStyle(aside).position === "absolute") {
        const side = aside.getBoundingClientRect();
        const box = section.getBoundingClientRect();
        const width = Math.round(box.right - side.left + BESIDE_GAP);
        const height = Math.round(side.bottom + BESIDE_GAP - host.getBoundingClientRect().top);
        next = {
          reserve: height > 0 ? { width, height } : null,
          overSidebar: side.bottom + BESIDE_GAP > box.top ? width : 0,
          width: host.clientWidth,
        };
      }
      // Only a real change: the grid's own growth calls this again.
      setState((prev) =>
        prev.overSidebar === next.overSidebar &&
        prev.width === next.width &&
        prev.reserve?.width === next.reserve?.width &&
        prev.reserve?.height === next.reserve?.height
          ? prev
          : next,
      );
    };
    measure();
    // The sidebar growing (a section loading in), the page's width, and what
    // is above the grid growing (it moves the grid down) all change it.
    const ro = new ResizeObserver(measure);
    ro.observe(aside);
    ro.observe(section);
    if (section.parentElement) ro.observe(section.parentElement);
    return () => ro.disconnect();
  }, [beside, sectionRef, hostRef]);

  return state;
}
