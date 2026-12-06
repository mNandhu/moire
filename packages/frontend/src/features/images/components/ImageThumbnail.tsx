import { cn } from "@/lib/cn";
import { LOAD_AHEAD_PX } from "@/features/images/lib/masonryLayout";
import type { Span } from "@/features/images/lib/loadOrder";
import { useImageLoadSlot } from "@/features/images/hooks/useImageLoadSlot";
import { decodeBlurhash } from "@/lib/blurhash";
import React, { useEffect, useRef } from "react";

// Decodes a BlurHash to a canvas, scaled up by CSS to fill the tile. A hash
// only holds a few low-frequency components, so 32px upscaled with smoothing
// looks the same as 64px at a quarter of the decode cost (BlurHash decode is
// O(px * comps)), which every virtualized tile pays again on each mount.
const BLUR_PX = 32;

const BlurhashCanvas = React.memo(function BlurhashCanvas({
  hash,
  loaded,
  hold,
  instant,
}: {
  hash: string;
  loaded: boolean;
  /** Skip the decode for now: the image may turn out to be ready already. */
  hold: boolean;
  /** Seen before: drop out without the cross-fade. */
  instant: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || hold) return;
    try {
      const pixels = decodeBlurhash(hash, BLUR_PX, BLUR_PX);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const imageData = ctx.createImageData(BLUR_PX, BLUR_PX);
      imageData.data.set(pixels);
      ctx.putImageData(imageData, 0, 0);
    } catch {
      // Invalid hash: leave the canvas transparent; the bg shows through.
    }
  }, [hash, hold]);
  return (
    <canvas
      ref={ref}
      width={BLUR_PX}
      height={BLUR_PX}
      aria-hidden="true"
      className={cn(
        "absolute inset-0 h-full w-full rounded-xl",
        !instant && "transition-opacity duration-150 ease-out",
        loaded ? "opacity-0" : "opacity-100"
      )}
    />
  );
});

export function ImageThumbnail({
  src,
  selected,
  dimmed = false,
  onClick,
  alt,
  width,
  height,
  priority = false,
  blurhash,
  getRoot,
  eager = false,
  getSpan,
}: {
  src: string;
  selected?: boolean;
  /** Held back visually (quarantined), still readable, clearly set aside. */
  dimmed?: boolean;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  alt?: string;
  width?: number;
  height?: number;
  priority?: boolean; // High priority for above-the-fold images
  blurhash?: string | null; // BlurHash placeholder shown until the image loads
  // Scroll container to use as the IntersectionObserver root. Must be the actual
  // scrolling element: rootMargin only expands the root, while intermediate
  // scroll containers clip at zero margin, killing the preload window.
  getRoot?: () => HTMLElement | null;
  // Skip the per-tile IntersectionObserver and load as soon as mounted. The
  // grid already gates mounting to a near-viewport overscan window, so a second
  // IO gate is redundant work per tile. Left as a prop rather than assumed so a
  // future non-virtualized caller can still opt into observer-gated loading.
  eager?: boolean;
  // Reads the vertical extent in scroll-content px, so the load queue can serve
  // the tile nearest the viewport first. Only the virtualized grid knows it.
  getSpan?: () => Span | undefined;
}) {
  const {
    instant,
    holdPlaceholder,
    assignedSrc,
    loaded,
    error,
    imgRef,
    onLoad,
    onError,
  } = useImageLoadSlot({
      src,
      priority,
      eager,
      getSpan,
      getRoot,
      // Start loading ~1.5 screens early so thumbs are decoded by the time they
      // scroll into view. Shares one constant with the virtualized grid's
      // overscan, which must stay wider than this.
      rootMargin: `${LOAD_AHEAD_PX}px 0px`,
    });

  return (
    <button
      className={cn(
        // Fills the packed slot, image included: a slot floored taller than
        // the image would otherwise show a gap under it.
        "group relative block h-full w-full overflow-hidden rounded-xl bg-neutral-900",
        "transition-shadow duration-150 ease-out",
        "hover:shadow-[0_8px_30px_-12px_rgba(0,0,0,0.9)]",
        selected && "ring-2 ring-brand-500"
      )}
      onClick={onClick}
      // Only while the <img> has no alt yet (see below); after, the name
      // comes from the content again, badges included.
      aria-label={!assignedSrc && alt ? alt : undefined}
    >
      {/* Placeholder: a decoded BlurHash preview when we have one (no grey
          "loading" state), else a shimmer skeleton. The BlurHash stays mounted
          across load so it can cross-fade out as the image fades in, instead of
          popping. */}
      {!error && blurhash && !(instant && loaded) && (
        <BlurhashCanvas
          hash={blurhash}
          loaded={loaded}
          hold={holdPlaceholder}
          instant={instant}
        />
      )}
      {!loaded && !error && !blurhash && (
        <div
          className={cn(
            "absolute inset-0 rounded-xl bg-neutral-800/60 animate-pulse",
            "motion-reduce:animate-none"
          )}
          aria-hidden="true"
        />
      )}

      {/* Error state */}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-neutral-800 text-faint">
          <span className="text-sm">Failed to load</span>
        </div>
      )}

      <img
        ref={imgRef}
        src={assignedSrc ?? undefined}
        // With no src yet Chrome lays the alt text out as an inline box, for
        // every tile still waiting on a slot. The button carries the name.
        alt={assignedSrc ? alt : ""}
        // A seen tile drops its placeholder once the image is `complete`, which
        // says nothing about decoding: async could paint an empty tile for a
        // frame, the black gaps a scroll-back must not show.
        decoding={instant ? "sync" : "async"}
        // React 18 only knows the lowercase DOM attribute; the camelCase
        // prop warns on every tile. (React 19 accepts fetchPriority.)
        {...{ fetchpriority: priority ? "high" : "low" }}
        width={width}
        height={height}
        onLoad={onLoad}
        onError={onError}
        // Dragging across the grid selects (useMarqueeSelect); a native image
        // drag would take the pointer over.
        draggable={false}
        className={cn(
          "h-full w-full object-cover ease-out",
          // Two animations, two properties. The load-in fade is a short 150ms
          // (matching the BlurHash cross-fade, so they dissolve together): a
          // 500ms fade delayed the largest paint, LCP 888 -> 396ms without
          // it. The hover zoom is 150ms too, because it answers a pointer and
          // anything slower reads as lag. They are listed separately so a
          // seen image can drop the fade and keep the zoom.
          "[transition-property:transform,opacity]",
          // A seen image has no load-in to dissolve, only the hover zoom.
          instant
            ? "[transition-duration:150ms,0ms]"
            : "[transition-duration:150ms,150ms]",
          "motion-safe:group-hover:scale-[1.03]",
          "motion-reduce:transition-none",
          // One opacity decision, not two competing classes: an unloaded image
          // stays fully transparent whether or not it is dimmed.
          !loaded || error ? "opacity-0" : dimmed ? "opacity-45" : "opacity-100",
          dimmed && "saturate-50"
        )}
        // No `loading="lazy"`: when to load is decided above (the grid mounts
        // only near the viewport, then a slot from the shared queue). The
        // browser's own lazy gate held slotted tiles just off screen unfetched
        // until a scroll, and with every slot held so, the visible tiles
        // queued behind them sat on their BlurHash.
      />
      {/* Hover treatment lifts rather than dims. The old overlay was a
          `bg-black/10` veil, which darkened whichever image you pointed at:
          exactly backwards for a gallery, where hover should mean "this one". */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 rounded-xl",
          "opacity-0 group-hover:opacity-100 transition-opacity duration-150",
          "ring-1 ring-inset ring-white/20",
          "bg-gradient-to-t from-white/0 via-white/0 to-white/10",
          "motion-reduce:transition-none"
        )}
      />
    </button>
  );
}
