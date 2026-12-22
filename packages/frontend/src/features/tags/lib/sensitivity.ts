import { RATINGS, type Rating } from "@/lib/rating";

/** The highest level the Global Sensitivity Filter can be set to; showing
 * everything is "off" (null). Mirrors the backend's sensitivity_filter.CHOICES. */
const FILTER_LEVELS = ["general", "sensitive", "questionable"] as const;
export type FilterLevel = (typeof FILTER_LEVELS)[number];

/** GET /sensitivity: the setting, and images by level (out of quarantine). */
export type SensitivityState = {
  max_level: FilterLevel | null;
  /** The image viewer blurs prompt words above the level. */
  blur_prompts: boolean;
  counts: { unknown: number; by_level: Record<Rating, number> };
};

/** A tag level this library set (GET /sensitivity/tags). */
export type TagLevel = {
  tag: string;
  level: Rating;
  /** "suggested": imported, not yet checked. */
  source: "user" | "suggested";
  images: number;
};

export type TagLevels = { tags: TagLevel[]; hidden: number };

/** The picker's value for "off". */
export const OFF = "off";

export const FILTER_OPTIONS = [
  { value: OFF, label: "Show everything" },
  { value: "general", label: "General only" },
  { value: "sensitive", label: "Up to sensitive" },
  { value: "questionable", label: "Up to questionable" },
] as const;

export const TAG_LEVEL_OPTIONS = RATINGS.map((r) => ({ value: r, label: r }));

function isFilterLevel(s: string): s is FilterLevel {
  return (FILTER_LEVELS as readonly string[]).includes(s);
}

/** The picker value for a setting, and back. */
export const toOption = (max: FilterLevel | null): string => max ?? OFF;
export const fromOption = (value: string): FilterLevel | null => (isFilterLevel(value) ? value : null);

/** Whether `to` hides images `from` shows; off (null) hides none. */
export const isStricter = (to: FilterLevel | null, from: FilterLevel | null): boolean =>
  to !== null && (from === null || FILTER_LEVELS.indexOf(to) < FILTER_LEVELS.indexOf(from));

/** Whether a tag's new level (null: back to the shipped one, not known here)
 * may hide images shown up to `max`. General may too: a prompt's words alone
 * give an image no level once none of them is above it. */
export const mayHide = (level: Rating | null, max: FilterLevel | null): boolean =>
  max !== null && (level === null || level === "general" || RATINGS.indexOf(level) > RATINGS.indexOf(max));

/** A short label for the setting. */
export function filterLabel(max: FilterLevel | null): string {
  return FILTER_OPTIONS.find((o) => o.value === toOption(max))!.label;
}

/** How many images the setting hides: those above it and those with no
 * level yet. None while it is off. */
export function hiddenCount(state: SensitivityState | undefined): number {
  if (!state?.counts || state.max_level === null) return 0;
  const top = RATINGS.indexOf(state.max_level);
  const above = RATINGS.slice(top + 1).reduce((n, r) => n + (state.counts.by_level[r] ?? 0), 0);
  return above + state.counts.unknown;
}

/** Images hidden only because they have no level yet: AI tagging reveals
 * them (or shows they belong above the filter). */
export function unknownHidden(state: SensitivityState | undefined): number {
  return state?.counts && state.max_level !== null ? state.counts.unknown : 0;
}

/** What a `level:` search term names: a level, or `unknown` (none yet).
 * Mirrors the backend's feed.LEVEL_TERMS. */
const LEVEL_TERMS = [...RATINGS, "unknown"] as const;
export type LevelTerm = (typeof LEVEL_TERMS)[number];

export function isLevelName(s: string): s is LevelTerm {
  return (LEVEL_TERMS as readonly string[]).includes(s.toLowerCase());
}

/** The levels a `level:` term can find under the filter: those up to its
 * maximum (unknown images are hidden while it is on), every one while it is
 * off. No counts: the filter's are the whole server's, not the view's. Pure. */
export function levelChoices(state: SensitivityState | undefined): LevelTerm[] {
  const max = state?.max_level ?? null;
  return max === null ? [...LEVEL_TERMS] : LEVEL_TERMS.slice(0, RATINGS.indexOf(max) + 1);
}

/** A level's name as a label: "Sensitive", "Unknown". */
export const levelLabel = (level: string): string => level.charAt(0).toUpperCase() + level.slice(1).toLowerCase();
