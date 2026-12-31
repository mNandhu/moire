import type { Size } from "./layout";

/** Where the pinned image floats: how far it is from the two edges of the
 * screen it was let go nearest to, so it stays by them as the window grows. */
export type Place = { left: boolean; up: boolean; x: number; y: number };

export type Box = Size & { left: number; top: number };

/** `box`, moved as little as it takes to be all on the screen. */
export function onScreen(box: Box, screen: Size): Box {
  const fit = (at: number, size: number, room: number) => Math.max(0, Math.min(at, room - size));
  return { ...box, left: fit(box.left, box.width, screen.width), top: fit(box.top, box.height, screen.height) };
}

export function placeOf(box: Box, screen: Size): Place {
  const left = box.left + box.width / 2 < screen.width / 2;
  const up = box.top + box.height / 2 < screen.height / 2;
  return {
    left,
    up,
    x: Math.round(left ? box.left : screen.width - box.left - box.width),
    y: Math.round(up ? box.top : screen.height - box.top - box.height),
  };
}

/** A place as kept on this device, or undefined for one that can't be read. */
export function parsePlace(raw: string): Place | null | undefined {
  const v = JSON.parse(raw) as Partial<Place> | null;
  if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y)) return undefined;
  return { left: !!v.left, up: !!v.up, x: v.x!, y: v.y! };
}
