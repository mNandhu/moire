// Masonry layout math for the virtualized gallery: how many columns to show at
// a given density, how tall each tile packs, and which tiles a viewport needs
// mounted. Pure functions: the arithmetic that decides whether the grid shows
// a blank band while scrolling belongs somewhere a test can reach.

export type Dims = { width?: number | null; height?: number | null };

/**
 * Gallery density, as the target on-screen width of one tile in px. Columns are
 * derived from it rather than from fixed breakpoints, so a wide display packs
 * more tiles instead of stretching four of them across 2000px.
 *
 * Ordered coarse -> dense; the index is what gets persisted (see useDensity),
 * because the px values are a tuning detail that should be free to change
 * without invalidating everyone's stored preference.
 */
export const DENSITY_STEPS = [460, 340, 250, 185, 140] as const;

/** Index into DENSITY_STEPS used when nothing is stored. */
export const DEFAULT_DENSITY = 2;

/**
 * Below this container width (a phone) columns come straight from the density
 * index instead of the px targets: even the densest target fits a 343px phone
 * column only twice, and the default fits it once, so a phone got one giant
 * tile per row and only two zoom steps that did anything.
 */
export const PHONE_MAX_WIDTH = 600;

/** Narrowest tile a phone column count may produce. */
const PHONE_MIN_TILE = 56;

/** Default density on a phone: two columns, like any phone gallery. */
export const PHONE_DEFAULT_DENSITY = 1;

/** Hard bounds on the derived column count. */
export const MIN_COLUMNS = 1;
export const MAX_COLUMNS = 14;

/** A density as a valid step index: rounded and clamped to the steps. */
export function clampDensity(density: number): number {
  return Math.max(0, Math.min(DENSITY_STEPS.length - 1, Math.round(density)));
}

/** Target tile width for a density index, clamped to the available steps. */
export function targetTileWidth(density: number): number {
  const i = clampDensity(density);
  return DENSITY_STEPS[i];
}

/**
 * Column count for a container width at a given density.
 *
 * This is the single source of truth for "how many columns is the gallery
 * showing". The grid packs with it and the keyboard navigation steps rows by
 * it. They used to disagree: the CSS grid used viewport-based Tailwind
 * breakpoints (which could yield 1 column) while this returned 2/3/4 from the
 * container width, so arrow-key row jumps were wrong at narrow widths.
 */
export function gridColumns(
  containerWidth: number,
  density: number = DEFAULT_DENSITY,
): number {
  if (containerWidth <= 0) return MIN_COLUMNS;
  if (containerWidth < PHONE_MAX_WIDTH) {
    const i = clampDensity(density);
    // n tiles and n-1 gutters must fit: n*tile + (n-1)*gap <= width.
    const gap = gapForDensity(i);
    const fit = Math.floor((containerWidth + gap) / (PHONE_MIN_TILE + gap));
    return Math.max(MIN_COLUMNS, Math.min(i + 1, fit));
  }
  const target = targetTileWidth(density);
  const cols = Math.round(containerWidth / target);
  return Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, cols));
}

/**
 * Gutter between tiles at a given density. Tight grids want tight gutters: a
 * fixed 12px gap that looks right around 250px tiles reads as a chasm at 140px
 * and as a cramped seam at 460px.
 */
export function gapForDensity(density: number): number {
  const i = clampDensity(density);
  return [16, 14, 12, 10, 8][i];
}

/** Width of one column given the container width, column count, and gap. */
export function columnWidth(
  containerWidth: number,
  cols: number,
  gap: number,
): number {
  if (cols <= 0) return containerWidth;
  return (containerWidth - gap * (cols - 1)) / cols;
}

/**
 * Rendered pixel height of an item at a given column width, preserving its
 * aspect ratio. Missing dimensions fall back to square (1×1).
 */
export function aspectHeight(item: Dims, colWidth: number): number {
  const w = item.width || 1;
  const h = item.height || 1;
  return (h / w) * colWidth;
}

/**
 * A tile's packed height: the aspect height, so the thumbnail fills its slot
 * exactly, floored so a panorama stays big enough to see and to hold the
 * tile's badges and score row (the thumbnail crops to fill the floored
 * slot): a share of the column, and never under MIN_TILE_PX. The floor was
 * once a fixed 150px: at the densest zoom (140px columns) every 3:2
 * landscape tile sat in a slot taller than its image, a gap under each one.
 */
export function estimateItemHeight(
  item: Dims,
  colWidth: number,
  minRatio = 0.4,
): number {
  return Math.max(MIN_TILE_PX, colWidth * minRatio, aspectHeight(item, colWidth));
}

/** The shortest tile: room for the corner badges and the score row. */
const MIN_TILE_PX = 80;


/**
 * How far ahead of the viewport a tile starts loading its image
 * (ImageThumbnail's IntersectionObserver rootMargin).
 */
export const LOAD_AHEAD_PX = 1200;

/**
 * How far ahead of the viewport the virtualized grid mounts tiles.
 *
 * Must exceed LOAD_AHEAD_PX so a tile is mounted before it wants to load;
 * otherwise the load-ahead window is clipped by the mount window and thumbs
 * only start fetching once they are nearly on screen. These were two unrelated
 * literals in two files whose ordering was described in a pair of comments and
 * enforced by nothing.
 */
export const OVERSCAN_PX = LOAD_AHEAD_PX + 400;

/**
 * The grid tracks the scroll offset in steps of this many px, so it re-renders
 * when the scroll crosses a step instead of on every frame. The mount window
 * can lag the real offset by up to one step, so the step must stay well under
 * OVERSCAN_PX - LOAD_AHEAD_PX, or tiles would mount after they want to load.
 */
export const SCROLL_STEP_PX = 128;

/** The scroll offset as the grid tracks it (see SCROLL_STEP_PX). */
export function scrollStep(top: number): number {
  return Math.floor(top / SCROLL_STEP_PX) * SCROLL_STEP_PX;
}

/**
 * How far below the viewport the infinite-scroll sentinel asks for the next
 * page. A few screens ahead, so a fast scroll doesn't reach the end of the
 * loaded tiles and stall while the page is fetched.
 */
export const FETCH_AHEAD_PX = 3000;

/** One positioned tile in the masonry layout (pixel coords within the wrapper). */
export type PackedTile<T> = {
  item: T;
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type Packing<T> = {
  /** Every tile, in item order. */
  tiles: PackedTile<T>[];
  /** Tiles grouped by column, each sorted by ascending y. */
  columns: PackedTile<T>[][];
  /** Height of the tallest column: the scrollable height of the grid. */
  totalHeight: number;
};

/**
 * Column-masonry packing: each item goes in the currently-shortest column
 * (ties go left), so short items pack up and tiles below rise to fill gaps
 * rather than leaving space under the short items in a tall row.
 *
 * `totalHeight` is the tallest column, not the sum, getting that wrong
 * over-scrolls the grid by a factor of `cols`.
 */
export function packColumns<T extends Dims>(
  items: T[],
  cols: number,
  colWidth: number,
  gap: number,
  /** Where each column's first tile goes (default 0): a column that runs
   * under something laid over the grid starts below it. See reservedStarts. */
  starts?: number[],
): Packing<T> {
  if (cols <= 0 || colWidth <= 0) {
    return { tiles: [], columns: [], totalHeight: 0 };
  }

  const colHeights: number[] = Array.from({ length: cols }, (_, c) => starts?.[c] ?? 0);
  const columns: PackedTile<T>[][] = Array.from({ length: cols }, () => []);
  const tiles: PackedTile<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    let col = 0;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c] < colHeights[col]) col = c;
    }
    const h = estimateItemHeight(items[i], colWidth);
    const tile: PackedTile<T> = {
      item: items[i],
      index: i,
      x: col * (colWidth + gap),
      y: colHeights[col],
      w: colWidth,
      h,
    };
    colHeights[col] += h + gap;
    columns[col].push(tile);
    tiles.push(tile);
  }

  return { tiles, columns, totalHeight: Math.max(0, ...colHeights) };
}

/** A block laid over the grid's top-right corner (a page's sidebar beside
 * it): `width` from the grid's right edge, `height` from its top, both
 * including the space to keep clear of it. */
export type Reserve = { width: number; height: number };

/**
 * Each column's starting y for packColumns: a column reaching into `reserve`
 * starts below it, the rest at the top, so the grid flows round the block and
 * fills the space under it. Too narrow for any column beside it, every column
 * starts below it. No reserve starts them all at 0.
 */
export function reservedStarts(
  cols: number,
  colWidth: number,
  gap: number,
  width: number,
  reserve: Reserve | null | undefined,
): number[] | undefined {
  if (!reserve || reserve.height <= 0 || reserve.width <= 0) return undefined;
  const edge = width - reserve.width;
  const starts = Array.from({ length: cols }, (_, c) =>
    c * (colWidth + gap) + colWidth > edge ? reserve.height : 0,
  );
  return starts;
}

/**
 * Where the grid's first row ends on the right: the right edge of the last
 * column starting at the top (one under a `reserve` starts below it), packed
 * as VirtualizedGrid packs `width` at `density`. For lining up a control above
 * the grid with its last top tile. `width` when no column starts at the top
 * (or there is no reserve).
 */
export function firstRowRight(width: number, density: number, reserve: Reserve | null | undefined): number {
  const cols = gridColumns(width, density);
  const gap = gapForDensity(density);
  const colWidth = columnWidth(width, cols, gap);
  const starts = reservedStarts(cols, colWidth, gap, width, reserve);
  if (!starts) return width;
  const last = starts.lastIndexOf(0);
  return last < 0 ? width : last * (colWidth + gap) + colWidth;
}

/**
 * Index of the first tile in a column whose *bottom* reaches y. Columns are
 * sorted by ascending y and tiles don't overlap, so the predicate is monotonic
 * and a binary search is valid.
 *
 * A tile straddling y must be included: it is partly on screen. That is the
 * `<` rather than `<=` on the bottom edge.
 */
export function lowerBoundByBottom<T>(
  column: PackedTile<T>[],
  y: number,
): number {
  let lo = 0;
  let hi = column.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (column[mid].y + column[mid].h < y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The tiles to mount for a viewport window, expanded by `overscan` on both
 * sides. Walks each column from the first tile reaching into the window and
 * stops once a tile starts past it (everything below starts lower still).
 *
 * An off-by-one here shows up as an intermittent blank band while scrolling:
 * the worst feedback loop available, which is why it belongs somewhere a test
 * can reach.
 */
export function visibleSlice<T>(
  columns: PackedTile<T>[][],
  viewportTop: number,
  viewportHeight: number,
  overscan: number = OVERSCAN_PX,
): PackedTile<T>[] {
  const startY = Math.max(0, viewportTop - overscan);
  const endY = viewportTop + viewportHeight + overscan;

  const out: PackedTile<T>[] = [];
  for (const column of columns) {
    for (let i = lowerBoundByBottom(column, startY); i < column.length; i++) {
      if (column[i].y > endY) break;
      out.push(column[i]);
    }
  }
  return out;
}
