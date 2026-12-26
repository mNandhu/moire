import type React from "react";
import { cn } from "@/lib/cn";
import { useBatchPreview } from "@/features/images/lib/queries";
import { drawnTile, type PreviewTile } from "@/features/images/lib/batchPreview";
import type { BatchPlacement } from "@/features/images/hooks/useBatchPlacement";

// A small image view: the stage, and the filmstrip under it, drawn at the
// scale of a settings card from a real batch of the library's, with drawn
// tiles where it runs short (an empty library is all drawn).
const FEED = { w: 22, h: 28, gap: 5 };
const SMALL = { w: 15, h: 19, gap: 4 };
const STEP = FEED.w + FEED.gap;
// Tiles either side of the open one; the open one is FEED_AT in the feed.
export const FEED_COUNT = 13;
const FEED_AT = 6;
// The open image's place in its batch.
const BATCH_AT = 1;
const MOTION = "duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]";

const paint = (t: PreviewTile) => (t.src ? `url("${t.src}")` : drawnTile(t.hue));

function Tile({ tile, size, className }: { tile: PreviewTile; size: { w: number; h: number }; className?: string }) {
  return (
    <span
      className={cn("block shrink-0 rounded-[3px] bg-raised bg-cover bg-center", className)}
      style={{ width: size.w, height: size.h, backgroundImage: paint(tile) }}
    />
  );
}

/** A row of tiles laid out from its left edge, `at` centred in the frame. */
function Row({
  tiles,
  size,
  at,
  lit = [at, at],
  className,
  children,
  style,
}: {
  tiles: PreviewTile[];
  size: { w: number; h: number; gap: number };
  at: number;
  /** The tiles shown at full strength (first, last): the open one, or its batch. */
  lit?: [number, number];
  className?: string;
  children?: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={cn("absolute left-1/2 flex", className)}
      style={{ gap: size.gap, marginLeft: -(at * (size.w + size.gap) + size.w / 2), ...style }}
    >
      {tiles.map((t, i) => (
        <Tile key={i} tile={t} size={size} className={i >= lit[0] && i <= lit[1] ? "" : "opacity-55"} />
      ))}
      {children}
    </div>
  );
}

/** The open image on the stage, with its colours washed behind it. */
export function Stage({ tile, className = "top-[7%] h-[56%] w-[24%]" }: { tile: PreviewTile; className?: string }) {
  return (
    <>
      <span
        className="absolute inset-0 scale-125 bg-cover bg-center opacity-25 blur-xl"
        style={{ backgroundImage: paint(tile) }}
      />
      <span
        className={cn("absolute left-1/2 block -translate-x-1/2 rounded-[3px] bg-raised bg-cover bg-center shadow-lg shadow-black/40", className)}
        style={{ backgroundImage: paint(tile) }}
      />
    </>
  );
}

const ring = (size: { w: number; h: number }, className?: string) => (
  <span
    className={cn("pointer-events-none absolute left-1/2 rounded-[3px] ring-2 ring-brand-400", className)}
    style={{ width: size.w, height: size.h, marginLeft: -size.w / 2 }}
  />
);

/**
 * How the image view's filmstrip shows a batch, drawn for its settings card:
 * a row of its own under the feed, which rises into the feed's place on
 * hover (Down), or gathered into the feed, the strip stepping along it on
 * hover (Right).
 */
export function BatchPlacementPreview({ placement }: { placement: BatchPlacement }) {
  const tiles = useBatchPreview(FEED_COUNT);
  // Drawn once the batch is in, so images don't land on stand-ins.
  return (
    <div className={cn("absolute inset-0 bg-canvas transition-opacity duration-300", tiles ? "opacity-100" : "opacity-0")}>
      {tiles && <Frame placement={placement} batch={tiles.batch} others={tiles.feed} />}
    </div>
  );
}

function Frame({ placement, batch, others }: { placement: BatchPlacement; batch: PreviewTile[]; others: PreviewTile[] }) {
  const open = batch[BATCH_AT];
  const size = batch.length;

  if (placement === "row") {
    // The feed with the batch as one tile (the open image), and the batch under it.
    const feed = others.slice(0, FEED_COUNT);
    feed[FEED_AT] = open;
    const rowTop = 70; // percent of the frame: the feed row's top
    return (
      <div className="absolute inset-0">
        <Stage tile={open} />
        <div
          className={cn("absolute inset-x-0 top-0 h-full transition-transform group-hover:-translate-y-[33px]", MOTION)}
        >
          <div
            className={cn("absolute inset-x-0 transition-opacity group-hover:opacity-40", MOTION)}
            style={{
              top: `${rowTop}%`,
              height: FEED.h,
              maskImage: "linear-gradient(to right, transparent, black 15%, black 85%, transparent)",
            }}
          >
            <Row tiles={feed} size={FEED} at={FEED_AT} />
            {ring(FEED, "top-0 transition-opacity group-hover:opacity-0")}
          </div>
          <div
            className={cn(
              "absolute inset-x-0 origin-top opacity-60 transition-[transform,opacity] group-hover:scale-[1.47] group-hover:opacity-100",
              MOTION,
            )}
            style={{ top: `calc(${rowTop}% + ${FEED.h + 5}px)`, height: SMALL.h + 4 }}
          >
            <Row tiles={batch} size={SMALL} at={BATCH_AT}>
              <span
                className="absolute -bottom-1 left-0 h-[2px] w-full rounded-full bg-brand-400/80"
                aria-hidden="true"
              />
            </Row>
            {ring(SMALL, "top-0 opacity-0 transition-opacity group-hover:opacity-100")}
          </div>
        </div>
      </div>
    );
  }

  // The batch gathered into the feed, underlined; the open image its second.
  const feed = [...others.slice(0, FEED_AT - BATCH_AT), ...batch, ...others.slice(FEED_AT - BATCH_AT)].slice(0, FEED_COUNT);
  const first = FEED_AT - BATCH_AT;
  return (
    <div className="absolute inset-0">
      <Stage tile={open} />
      <div
        className="absolute inset-x-0"
        style={{
          top: "74%",
          height: FEED.h + 5,
          maskImage: "linear-gradient(to right, transparent, black 15%, black 85%, transparent)",
        }}
      >
        <Row
          tiles={feed}
          size={FEED}
          at={FEED_AT}
          lit={[first, first + size - 1]}
          className={cn("transition-transform group-hover:-translate-x-[27px]", MOTION)}
        >
          <span
            aria-hidden="true"
            className="absolute -bottom-[5px] h-[2px] rounded-full bg-brand-400/80"
            style={{ left: first * STEP, width: size * STEP - FEED.gap }}
          />
        </Row>
        {ring(FEED, "top-0")}
      </div>
    </div>
  );
}
