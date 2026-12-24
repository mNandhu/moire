/** How far ahead a flick carries the sheet, in ms of its release speed. */
const PROJECT_MS = 200;

/**
 * Where a dragged bottom sheet settles: the stop nearest to where it would
 * coast to, so a flick goes on to the next stop and a slow drag lands on the
 * closest. `offset` and `stops` are distances down from fully open (px),
 * `velocity` is px/ms (down is positive). Returns the stop's index.
 */
export function snapSheet(offset: number, velocity: number, stops: readonly number[]): number {
  const aim = offset + velocity * PROJECT_MS;
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - aim) < Math.abs(stops[best] - aim)) best = i;
  }
  return best;
}

/** A release this fast (px/ms) is a flick, not a slow drag let go. */
const FLICK = 0.3;

/**
 * Where a sheet pulled up from closed settles. A flick up always opens it,
 * and only as far as the next stop above the finger, so a quick swipe lands
 * on the peek however hard; a flick down leaves it closed. Let go slowly, it
 * takes the nearest stop. `stops` run from open to closed, as in `snapSheet`.
 */
export function snapOpening(offset: number, velocity: number, stops: readonly number[]): number {
  if (velocity >= FLICK) return stops.length - 1;
  if (velocity > -FLICK) return snapSheet(offset, 0, stops);
  for (let i = stops.length - 1; i > 0; i--) if (stops[i] < offset) return i;
  return 0;
}

/** Travel (px) before a press on the stage is a drag. */
const SLOP = 8;

/** Where a finger on the image can go: the phone's details sheet (null where
 * the details aren't one), and the filmstrip's batch row (`below` while on
 * the feed's row, `above` the feed's while on the batch's). */
export type StageRoom = { sheet: "open" | "closed" | null; below: boolean; above: boolean };

/**
 * What a finger on the image that moved by (`dx`, `dy`) is after. Mostly up
 * or down: the filmstrip's other row when there is one that way, else the
 * details sheet, so with a batch under the feed the first swipe up goes to
 * the batch and the next pulls up the sheet. An open sheet covers the rows
 * and takes both ways. "none" for the rest (a sideways swipe steps images),
 * null while the travel is too short to say.
 */
export function stagePull(dx: number, dy: number, room: StageRoom): "sheet" | "rows" | "none" | null {
  if (Math.hypot(dx, dy) < SLOP) return null;
  if (Math.abs(dy) <= Math.abs(dx)) return "none";
  if (room.sheet === "open") return "sheet";
  if (dy < 0 ? room.below : room.above) return "rows";
  return room.sheet && dy < 0 ? "sheet" : "none";
}
