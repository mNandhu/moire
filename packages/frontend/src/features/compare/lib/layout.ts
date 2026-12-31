/** Where the frames of the Compare view go. Pure. */

export type Size = { width: number; height: number };

/** The grid that shows `n` frames of one shape (`ratio`, width over height)
 * largest in `room`: its columns, and a frame's size in whole pixels. */
export function bestGrid(n: number, room: Size, ratio: number, gap: number): Size & { cols: number } {
  let best = { cols: 1, width: 0, height: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = (room.width - gap * (cols - 1)) / cols;
    const h = (room.height - gap * (rows - 1)) / rows;
    const width = Math.floor(Math.min(w, h * ratio));
    if (width > best.width) best = { cols, width, height: Math.floor(width / ratio) };
  }
  return best;
}

/** One shape for every frame, so a zoomed detail sits at the same place in
 * each: the images' own when they share it, a square when some are tall and
 * some wide, else the first one's. */
export function sharedRatio(sizes: readonly ({ width?: number | null; height?: number | null } | null | undefined)[]): number {
  const ratios = sizes.flatMap((s) => (s?.width && s.height ? [s.width / s.height] : []));
  if (!ratios.length) return 1;
  return ratios.some((r) => r > 1) && ratios.some((r) => r < 1) ? 1 : ratios[0];
}
