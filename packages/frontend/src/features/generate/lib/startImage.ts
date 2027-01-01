/** A starting image on Generate. Pure. */
export type Size = { width: number; height: number };

/** How much of it is drawn anew to begin with. */
export const START_DENOISE = 0.5;

/** About what checkpoints draw at: a larger image starts scaled down to it. */
const AREA = 1024 * 1024;

/** The size to draw over an image of `width` x `height` at: its shape, no
 * larger than a megapixel, in steps of 8. Undefined when it isn't known. */
export function startSize(width: number | null | undefined, height: number | null | undefined): Size | undefined {
  if (!width || !height) return undefined;
  const by = Math.min(1, Math.sqrt(AREA / (width * height)));
  const [w, h] = [width, height].map((n) => Math.max(64, Math.round((n * by) / 8) * 8));
  return { width: w, height: h };
}
