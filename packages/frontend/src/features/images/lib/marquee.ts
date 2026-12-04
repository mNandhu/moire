/**
 * Drag-to-select geometry for the gallery grid. Everything here is in the
 * grid's own content coordinates (the box `packColumns` lays tiles out in),
 * so tiles scrolled out of view, unmounted by virtualization, still count.
 */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
type Box = { x: number; y: number; w: number; h: number };

/** Pointer travel (px) before a press becomes a drag. Below it the press is a
 * click, so a slightly shaky click still opens or toggles the tile. */
export const DRAG_THRESHOLD_PX = 8;

/** Band (px) at the scroller's top and bottom edges that scrolls while a drag
 * holds the pointer in it. */
export const AUTOSCROLL_EDGE_PX = 56;
/** Fastest autoscroll, px per frame, reached at (or past) the edge itself. */
export const AUTOSCROLL_MAX_STEP = 24;

/** Whether the pointer has moved far enough from where it went down. */
export function passedThreshold(from: Point, to: Point, threshold = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= threshold;
}

/** The rectangle spanned by two corners, in either order. */
export function rectFrom(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

/** Whether two boxes overlap (touching edges do not count). */
function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Ids of the tiles the rectangle touches, in tile order. */
export function tilesInRect<T extends { _id: string }>(
  tiles: ReadonlyArray<Box & { item: T }>,
  rect: Rect,
): string[] {
  const out: string[] = [];
  for (const t of tiles) if (overlaps(t, rect)) out.push(t.item._id);
  return out;
}

/**
 * The selection while a drag is under way: the selection held when it began,
 * plus (adding) or minus (removing) the tiles under the rectangle. A drag that
 * starts on an already selected tile removes, so the same gesture can take a
 * run of tiles back out.
 */
export function marqueeSelection(
  base: ReadonlySet<string>,
  hits: readonly string[],
  mode: "add" | "remove",
): Set<string> {
  const next = new Set(base);
  if (mode === "add") for (const id of hits) next.add(id);
  else for (const id of hits) next.delete(id);
  return next;
}

/**
 * Autoscroll step for a pointer at `y` (viewport px) over a scroller spanning
 * `top`..`bottom`: negative scrolls up, positive down, 0 outside the edge
 * bands. Speed ramps up toward the edge and holds at the maximum past it.
 */
export function autoscrollStep(y: number, top: number, bottom: number): number {
  const band = Math.min(AUTOSCROLL_EDGE_PX, (bottom - top) / 4);
  if (band <= 0) return 0;
  if (y < top + band) {
    const depth = Math.min(1, (top + band - y) / band);
    return -Math.ceil(depth * AUTOSCROLL_MAX_STEP);
  }
  if (y > bottom - band) {
    const depth = Math.min(1, (y - (bottom - band)) / band);
    return Math.ceil(depth * AUTOSCROLL_MAX_STEP);
  }
  return 0;
}

/** Same ids in the same order (hit lists come out in tile order). */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
