/**
 * Character pages' pure logic: where a character links, what they're called,
 * which images are theirs, and the colours their page is lit with.
 */
import { plural } from "@/lib/format";
import { ambientPalette } from "@/lib/blurhash";
import { DEFAULT_FILTERS, type Filters } from "@/features/images/lib/imageFilter";
import { formatTag, tagName } from "@/features/tags/lib/tags";
import type { TagDetail } from "@/features/tags/lib/tagBrowse";
import { term, termText } from "@/features/images/lib/query";

/** `/tags/character`: a character page, under the name the page uses. */
export type CharacterPage = Omit<TagDetail, "loras" | "focus"> & {
  /** Other names of the character (a bare `furina`), counted as one. */
  aliases: string[];
  name: string | null;
  series: string | null;
  /** The user's say: a character or not, overriding the tagger. */
  kind: "character" | "general" | null;
  /** The user's colour, `#rrggbb`. */
  color: string | null;
  /** The avatar's focus point, 0..1 from the left and top, and its size. */
  focus: Focus | null;
  /** The face found in the avatar: centre x / y, width / height (0..1). */
  face: Face | null;
  /** The avatar image's width / height. */
  aspect: number | null;
  /** Colours from hair and eye tags, strongest first. */
  palette: string[];
  cover_blurhash: string | null;
  signature: Array<{ tag: string; count: number }>;
  /** The images the signature was read from (solo ones when there are enough). */
  signature_images: number;
  /** Other characters on the same images. */
  with: Array<{ tag: string; count: number }>;
  best: Array<{ image_id: string; score: number; thumb_url: string }>;
  scored: { count: number; average: number | null };
  ratings: Record<string, number>;
  /** Made by hand and no image has them yet. */
  made?: boolean;
  /** Pages merged into this one, which an unmerge splits off again. */
  merged: string[];
  /** As the Tags panel's, plus the average score once enough are scored. */
  loras: Array<{ name: string; count: number; strength: number | null; score: number | null }>;
};

/** `/tags/characters`: one entry per character, aliases folded in. */
export type CharacterEntry = {
  tag: string;
  aliases: string[];
  count: number;
  /** For a character no image has yet, the picture they were made from, if any. */
  thumb_url: string | null;
  /** The avatar image: the pinned one, else the one Moiré picked. */
  thumb_image_id: string | null;
  name: string | null;
  series: string | null;
  /** Their colour: the user's, else the strongest hair or eye colour. */
  color: string | null;
  focus: Focus | null;
  face: Face | null;
  aspect: number | null;
};

export type Face = [number, number, number, number];

/** What the user can set on a character page; "" clears a field. */
export type CharacterPatch = Partial<{
  name: string;
  series: string;
  kind: "character" | "general" | "";
  color: string;
  focus_x: number | "";
  focus_y: number | "";
  focus_size: number | "";
}>;

/** `/tags/x`: a plain tag's page. */
export const tagHref = (tag: string) => `/tags/${encodeURIComponent(tag)}`;
export const characterHref = (tag: string) => `/characters/${encodeURIComponent(tag)}`;

/**
 * A character tag's name and series in stored spelling
 * (`hu_tao_(genshin_impact)` -> `hu_tao`, `genshin_impact`), or null without
 * a single trailing qualifier: "a_(b)_(c)" is a whole name. The backend's
 * rule (tag_categories `character_parts`); both read the cases in
 * tests/fixtures/mirrored/character_parts.json. Pure.
 */
export function characterParts(tag: string): { name: string; series: string } | null {
  const m = /^([^()]+)_\(([^()]+)\)$/.exec(tag);
  return m ? { name: m[1], series: m[2] } : null;
}

/** "nahida (genshin impact)": the name and the series it's from, as shown. */
export function characterName(tag: string): { name: string; series: string | null } {
  const parts = characterParts(tagName(tag));
  return parts
    ? { name: formatTag(parts.name), series: formatTag(parts.series) }
    : { name: formatTag(tag), series: null };
}

const qualifiers = (tag: string) => [...tag.matchAll(/_\(([^()]*)\)/g)].map((m) => m[1]);
const bareName = (tag: string) => tag.split("_(")[0];

/** The tags among `names` that are `tag` dressed otherwise, as Danbooru names
 * them: `kamisato_ayaka_(springbloom_missive)` of `kamisato_ayaka`,
 * `hu_tao_(cherry_snow-laden)_(genshin_impact)` of `hu_tao_(genshin_impact)`.
 * Another series' character of that name isn't. Pure. */
export function variantsOf(tag: string, names: readonly string[]): string[] {
  const own = qualifiers(tag);
  const bare = bareName(tag);
  if (!bare) return [];
  return names.filter((n) => {
    if (n === tag || bareName(n) !== bare) return false;
    const theirs = qualifiers(n);
    return theirs.length > own.length && own.every((q) => theirs.includes(q));
  });
}

/** The name and series a character shows, the user's over the tag's. */
export function displayName(c: {
  tag: string;
  name?: string | null;
  series?: string | null;
}): { name: string; series: string | null } {
  const fromTag = characterName(c.tag);
  return { name: c.name || fromTag.name, series: c.series || fromTag.series };
}

/** The gallery filter for everything the character is in, under any name:
 * the search box's character term (the server resolves its names), so the
 * gallery shows it as the character chip a search for them would. */
export function characterFilters(tag: string): Filters {
  return { ...DEFAULT_FILTERS, q: termText(term("character", tag)) };
}

/** How far around the face an avatar shows: the face's size times this. */
export const FACE_ZOOM = 2.5;

/** How far around the face a portrait card shows: its whole upper body. */
export const CARD_ZOOM = 4.5;

/**
 * Where an avatar is centred, 0..1 from the left and top of its image, and
 * optionally how big its crop is: the round avatar's side in image heights
 * (the crop editor's zoom). Without a size, a found face sets it.
 */
export type Focus = readonly [number, number] | readonly [number, number, number];

type Framed = { face: Face | null; focus: Focus | null; aspect: number | null };

/** The crop of `a`'s image for a frame of `frame` shape: its centre (`cx`
 * in image heights from the left, `cy` from the top) and height `h`, in
 * image heights. Before clamping to the image. */
function cropBox(a: Framed, ratio: number, frame: number, zoom: number) {
  const fit = Math.min(1, ratio / frame);
  // The user's size is the round avatar's; other frames grow it as their
  // zoom grows the face (a card shows more around the same centre).
  const size = a.focus?.[2];
  const faceSize = size
    ? size * (zoom / FACE_ZOOM)
    : a.face
      ? Math.max(a.face[2] * ratio, a.face[3]) * zoom
      : Infinity;
  const h = Math.min(fit, faceSize / Math.min(1, frame));
  const cx = (a.focus?.[0] ?? a.face?.[0] ?? 0.5) * ratio;
  const cy = a.focus?.[1] ?? a.face?.[1] ?? 1 / 3;
  return { cx, cy, h };
}

/**
 * How to show a character's image in a frame of `frame` shape (width /
 * height; 1 for a round avatar): as a crop of the image, given as the
 * image's size and offset in percent of the frame. A found face is zoomed
 * to (its box grown `zoom` times, the frame's short side); the user's focus
 * point moves the centre and keeps that zoom, and its size, when set, sets
 * it instead; with none, as much as fits, centred a third of the way down
 * (portraits put the face high). `at` is where in the frame that centre
 * lands (0..1 across and down; the middle by default), as far as the image
 * reaches. Null without the image's shape: plain `object-cover` then.
 */
export function avatarCrop(
  a: Framed,
  frame = 1,
  zoom = FACE_ZOOM,
  at: readonly [number, number] = [0.5, 0.5],
): { width: string; height: string; left: string; top: string } | null {
  const ratio = a.aspect;
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return null;
  const { cx, cy, h } = cropBox(a, ratio, frame, zoom);
  const w = h * frame;
  const left = Math.min(ratio - w, Math.max(0, cx - w * at[0]));
  const top = Math.min(1 - h, Math.max(0, cy - h * at[1]));
  const pct = (v: number) => `${+(v * 100).toFixed(2)}%`;
  return { width: pct(ratio / w), height: pct(1 / h), left: pct(-left / w), top: pct(-top / h) };
}

/** The crop editor's state: the round avatar's centre (0..1 of the image's
 * width and height) and side (in image heights). */
export type Crop = { x: number; y: number; size: number };

/** The most the crop editor zooms in: the avatar shows this share of the
 * image's short side. */
const MIN_SHARE = 1 / 10;

/** The crop sizes an image of shape `aspect` allows, in image heights. */
export function cropRange(aspect: number): { min: number; max: number } {
  const max = Math.min(1, aspect);
  return { min: max * MIN_SHARE, max };
}

/** `c` kept inside its image: the size within `cropRange`, the centre where
 * the whole round crop is on the image. Pure. */
export function clampCrop(c: Crop, aspect: number): Crop {
  const { min, max } = cropRange(aspect);
  const size = Math.min(max, Math.max(min, c.size));
  const half = size / 2;
  const x = Math.min(aspect - half, Math.max(half, c.x * aspect)) / aspect;
  const y = Math.min(1 - half, Math.max(half, c.y));
  return { x, y, size };
}

/** Where the crop editor starts: the avatar as it shows now (the user's
 * focus, else the found face, else the default framing). Pure. */
export function startCrop(a: Framed & { aspect: number }): Crop {
  const { cx, cy, h } = cropBox(a, a.aspect, 1, FACE_ZOOM);
  return clampCrop({ x: cx / a.aspect, y: cy, size: h }, a.aspect);
}

/** `c` dragged by `dx`, `dy` screen pixels in an editor `view` pixels
 * wide: the image follows the pointer, so the centre moves against it. */
export function panCrop(c: Crop, dx: number, dy: number, view: number, aspect: number): Crop {
  const perPx = c.size / view;
  return clampCrop({ x: c.x - (dx * perPx) / aspect, y: c.y - dy * perPx, size: c.size }, aspect);
}

/** `c` zoomed in by `factor` (above 1 closer, below 1 further), about its
 * centre. */
export function zoomCrop(c: Crop, factor: number, aspect: number): Crop {
  return clampCrop({ ...c, size: c.size / factor }, aspect);
}

/** The stored focus for an editor crop, rounded like the server keeps it. */
export function cropFocus(c: Crop): Focus {
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return [r(c.x), r(c.y), r(c.size)];
}

/** A `#rrggbb` or `hsl(h s% l%)` colour as red, green, blue (0..1). */
function rgb(colour: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const hsl = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(colour);
  if (!hsl) return null;
  const [h, s, l] = [+hsl[1], +hsl[2] / 100, +hsl[3] / 100];
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/** Text that reads on a background of `colour` (`#rrggbb` or `hsl(h s% l%)`). */
export function inkOn(colour: string): "light" | "dark" {
  const c = rgb(colour);
  if (!c) return "light";
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  // Whichever of near-black and white contrasts more.
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? "dark" : "light";
}

/** CSS `object-position` for an avatar's focus point. */
export function focusPosition(focus: Focus | null): string {
  if (!focus) return "50% 50%";
  const pct = (v: number) => `${Math.round(Math.min(1, Math.max(0, v)) * 100)}%`;
  return `${pct(focus[0])} ${pct(focus[1])}`;
}

/**
 * The three colours a character's page is lit with: the user's colour first
 * when set, then the hair and eye colours, else the cover's own hues. Empty
 * when there is nothing to go on (the app's own wash stays).
 */
export function characterColours(c: {
  color: string | null;
  palette: readonly string[];
  cover_blurhash: string | null;
}): string[] {
  const found = c.palette.length
    ? [...c.palette]
    : ambientPalette(c.cover_blurhash ? [c.cover_blurhash] : []);
  const colours = c.color ? [c.color, ...found.filter((x) => x !== c.color)] : found;
  if (!colours.length) return [];
  return [0, 1, 2].map((i) => colours[i] ?? colours[0]);
}

/**
 * The wash for several characters at once: one colour from each (their
 * first), then their seconds, up to three. One character keeps all three of
 * their own. Pure.
 */
export function mixColours(each: readonly (readonly string[])[]): string[] {
  const lists = each.filter((c) => c.length);
  if (lists.length <= 1) return [...(lists[0] ?? [])];
  const out: string[] = [];
  for (let i = 0; out.length < 3 && lists.some((c) => i < c.length); i++) {
    for (const c of lists) if (i < c.length && out.length < 3) out.push(c[i]);
  }
  return out;
}

/** Colour choices for the edit dialog: the character's own, then a wheel. */
export const SWATCHES = [
  "#d6455a",
  "#e07a3a",
  "#e2b13c",
  "#5bb35b",
  "#3fb0a8",
  "#5aa9e6",
  "#3a6fd8",
  "#8a5cd6",
  "#d36bb0",
  "#e889a8",
  "#9a7357",
  "#a3a7b3",
] as const;

/** Under this many images, a character's look is called a guess. */
const FEW_IMAGES = 5;

/**
 * The note under a look read from only a few images, else null: a
 * character's look and identity come from what their images share, and a
 * handful of images can't tell a habit from a one-off.
 */
export function fewImagesNote(images: number): string | null {
  if (images <= 0 || images >= FEW_IMAGES) return null;
  return `Based on just ${plural(images, "image")}, so this may be off.`;
}
