/** What is known of checkpoints for a prompt (`/api/v1/llm/advice`,
 * services/llm/advice.py), and the words and marks it is shown with. Pure. */

import { formatWeight, formatTag } from "@/features/tags/lib/tags";

/** How often a checkpoint draws a tag; "unknown", too few images to tell. */
export type TagState = "usually" | "sometimes" | "rarely" | "unknown";
export type Mark = {
  state: TagState;
  /** The share of the images whose prompt had the tag; null when unknown. */
  rate: number | null;
  n: number;
  seen: number;
  /** Rare on every checkpoint: the tagger may just not see it. */
  unsure: boolean;
};
export type Scores = { count: number; mean: number | null; stars: number[] };
type Tally = { helped: number; hurt: number; total: number };

/** One checkpoint against the prompt: a row of the list. */
export type CheckpointRow = {
  key: string;
  name: string;
  files: string[];
  current: boolean;
  images: number;
  scores: Scores;
  trials: Tally;
  tags: (Mark & { tag: string })[];
};
export type Listing = { tags: string[]; checkpoints: CheckpointRow[] };

/** What earlier trials showed of one change (services/llm/evidence.py). */
export type Observation = Tally & {
  id: string;
  /** Each change as one line: "Prompt fog → fog:1.2". */
  changes: string[];
  summary: string;
  aspect: string | null;
  workflow: string | null;
};

type Side = { key: string; name: string; images: number; scores: Scores };
/** Two checkpoints compared in an answer (`advice.card`), kept with its turn. */
export type Advice = {
  current: Side;
  other: Side | null;
  tags: { tag: string; current: Mark; other: Mark | null }[];
  /** The prompt's tags, of which `tags` are those that differ or do badly. */
  of: number;
  /** The model was given Scores: its reply may word them. */
  scored?: boolean;
};

const isObservationId = (id: string) => id.startsWith("obs_");
/** A turn's used memories: notes, and what earlier trials showed. */
export const splitUsed = (ids: string[]) => ({
  notes: ids.filter(id => !isObservationId(id)), observations: ids.filter(isObservationId),
});

type Raw = Record<string, unknown>;
const isRaw = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);
const count = (x: unknown) => typeof x === "number" && Number.isFinite(x) ? x : 0;
const STATES: readonly TagState[] = ["usually", "sometimes", "rarely", "unknown"];

function readSide(x: unknown): Side | null {
  if (!isRaw(x) || typeof x.key !== "string" || typeof x.name !== "string") return null;
  const s = isRaw(x.scores) ? x.scores : {};
  return {
    key: x.key, name: x.name, images: count(x.images),
    scores: { count: count(s.count), mean: typeof s.mean === "number" ? s.mean : null, stars: Array.isArray(s.stars) ? s.stars.map(count) : [] },
  };
}
function readMark(x: unknown): Mark | null {
  if (!isRaw(x) || !STATES.includes(x.state as TagState)) return null;
  const rate = typeof x.rate === "number" ? x.rate : null;
  return { state: rate == null ? "unknown" : x.state as TagState, rate, n: count(x.n), seen: count(x.seen), unsure: x.unsure === true };
}

/** An answer's comparison as far as it reads: what is shown of it, and
 * nothing else the server said. */
export function readAdvice(x: unknown): Advice | undefined {
  const current = isRaw(x) ? readSide(x.current) : null;
  if (!isRaw(x) || !current) return undefined;
  const other = readSide(x.other);
  const tags = (Array.isArray(x.tags) ? x.tags : []).flatMap(t => {
    const mark = isRaw(t) && typeof t.tag === "string" ? readMark(t.current) : null;
    return mark ? [{ tag: t.tag as string, current: mark, other: other && readMark(t.other) }] : [];
  });
  return { current, other, tags, of: count(x.of), ...(x.scored === true ? { scored: true } : {}) };
}

export const percent = (rate: number) => `${Math.round(rate * 100)}%`;
export const meanText = (mean: number) => mean.toFixed(1);
export const imagesText = (n: number) => n === 1 ? "1 image" : n ? `${n.toLocaleString("en")} images` : "No images";

/** How many tags are in each state, the most drawn first; none left out. */
export const byState = (tags: readonly Pick<Mark, "state">[]) =>
  STATES.map(state => ({ state, n: tags.filter(t => t.state === state).length }));

/** The most rarely drawn tags named in a row's words. */
const MAX_NAMED = 3;

/** A row in words, for who can't see the squares: "draws 5 of 8 tags
 * usually, 2 sometimes, 1 rarely (fog)". */
export function drawsText(tags: readonly { state: TagState; tag: string }[]): string {
  if (!tags.length) return "";
  const rarely = tags.filter(t => t.state === "rarely").map(t => formatTag(t.tag));
  const named = [...rarely.slice(0, MAX_NAMED), ...(rarely.length > MAX_NAMED ? [`${rarely.length - MAX_NAMED} more`] : [])].join(", ");
  const n = Object.fromEntries(byState(tags).map(s => [s.state, s.n])) as Record<TagState, number>;
  return [
    `draws ${n.usually} of ${tags.length} ${tags.length === 1 ? "tag" : "tags"} usually`,
    n.sometimes && `${n.sometimes} sometimes`, n.rarely && `${n.rarely} rarely (${named})`, n.unknown && `${n.unknown} too few images to tell`,
  ].filter(Boolean).join(", ");
}

const one = (w: string) => { const s = formatWeight(Number(w)); return s.includes(".") ? s : `${s}.0`; };
const WEIGHTED = /^(.*?):(-?\d+(?:\.\d+)?)$/;
/** One change of a trial as it is read: "fog 1.0 → 1.2", "+rim lighting",
 * "CFG 5 → 7". The prompt goes unnamed; another field keeps its name. */
export function changeLine(change: string): string {
  const said = change.replace(/ \(the user's own edit\)$/, "");
  const named = /^(Prompt|Negative|LoRA|Character) (.*)$/s.exec(said);
  if (!named) return said;
  const [, field, rest] = named;
  const words = (s: string) => field === "LoRA" ? s : formatTag(s);
  const [before, after] = rest.split(" → ");
  const label = field === "Prompt" ? "" : `${field} `;
  if (after === undefined) {
    const w = WEIGHTED.exec(rest.slice(1));
    return label + (rest[0] === "-" ? "\u2212" : rest[0]) + (w ? `${words(w[1])} ${one(w[2])}` : words(rest.slice(1)));
  }
  const [a, b] = [before, after].map(s => { const w = WEIGHTED.exec(s); return w ? { name: w[1], w: w[2] } : { name: s, w: "1" }; });
  if (a.name === b.name) return `${label}${words(a.name)} ${one(a.w)} → ${one(b.w)}`;
  return `${label}${words(before)} → ${words(after)}`;
}

/** What a trial changed, as one line. */
export const changesLine = (o: Pick<Observation, "changes">) => o.changes.map(changeLine).join(", ");

/** The user's verdicts on trials of one change: "2 better · 1 worse". */
export function verdictsText(o: Tally): string {
  const rest = o.total - o.helped - o.hurt;
  return [o.helped && `${o.helped} better`, o.hurt && `${o.hurt} worse`, rest > 0 && `${rest} no clear effect`].filter(Boolean).join(" · ");
}
