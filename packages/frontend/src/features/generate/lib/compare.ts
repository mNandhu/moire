/** The compare card's logic (docs/dev/llm-memory.md, "Compare UI"): which
 * two images a card shows and in what order, the judgment each click makes
 * (sent whole, as one outcome event: `trialsApi.recordComparison`), the
 * trial's diff as short chips, and the observation a trial counts in.
 * Pure. */

import { namedChange, type NameOf } from "@/features/metadata/lib/modelNames";
import type { Comparison, Effect, Evidence, Preference, Side, Trial } from "./trials";
import { validKey } from "./trials";

/** A compare card in the thread's log: the two images as shown (first on
 * the left), the branch it was made on, and the turn it follows (by id;
 * at the end once that turn is gone). Its judgment is the branch's latest
 * comparison of the pair (`judged`), never kept on the card. */
export type CompareCard = { id: string; first: string; second: string; branch: number; after?: number };

/** The most cards a thread keeps: past it the oldest go. */
const MAX_CARDS = 40;

const samePair = (a: { first: string; second: string }, b: { first: string; second: string }) =>
  (a.first === b.first && a.second === b.second) || (a.first === b.second && a.second === b.first);

/** `list` with a card for `first` and `second` on `branch`: the one already
 * there for that pair, else a new one at the end. `added`, whether it is new. */
export function withCard(list: CompareCard[] | undefined, card: CompareCard): { cards: CompareCard[]; card: CompareCard; added: boolean } {
  const cards = list ?? [];
  const existing = cards.find(c => c.branch === card.branch && samePair(c, card));
  if (existing) return { cards, card: existing, added: false };
  return { cards: [...cards, card].slice(-MAX_CARDS), card, added: true };
}

/** A thread's saved cards, as far as they read; undefined for none. */
export function readCards(x: unknown): CompareCard[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const ids = new Set<string>();
  const out = x.flatMap((r): CompareCard[] => {
    if (!r || typeof r !== "object") return [];
    const o = r as Record<string, unknown>;
    const id = validKey(o.id);
    const ok = (v: unknown): v is string => typeof v === "string" && !!v && v.length <= 2000;
    if (!id || ids.has(id) || !ok(o.first) || !ok(o.second) || o.first === o.second || typeof o.branch !== "number") return [];
    ids.add(id);
    return [{ id, first: o.first, second: o.second, branch: o.branch, ...(typeof o.after === "number" ? { after: o.after } : {}) }];
  });
  return out.length ? out.slice(-MAX_CARDS) : undefined;
}

/** The order a new card shows `a` and `b` in: the baseline first, else
 * the earlier image (lower number) first. */
export function orderPair(a: string, b: string, baseline: string | undefined, rank: (id: string) => number | undefined): [string, string] {
  if (baseline === b) return [b, a];
  if (baseline === a) return [a, b];
  const ra = rank(a) ?? Infinity, rb = rank(b) ?? Infinity;
  return rb < ra ? [b, a] : [a, b];
}

/** The latest comparison of the card's pair on its branch. */
export function judged(list: Comparison[] | undefined, card: Pick<CompareCard, "first" | "second" | "branch">): Comparison | undefined {
  return [...(list ?? [])].reverse().find(c => c.branch === card.branch && samePair(c, card));
}

/** The trial batch whose baseline is one of the two and whose outputs hold
 * the other, with something changed between them: only then is the card a
 * trial, with an effect to judge. */
export function trialPair<B extends { outputs?: string[]; trial?: Trial }>(batches: (B | undefined)[], a: string, b: string): B | undefined {
  return batches.find(x => {
    const t = x?.trial;
    if (!t || !t.diff.length) return false;
    return (t.baseline_image === a && !!x.outputs?.includes(b)) || (t.baseline_image === b && !!x.outputs?.includes(a));
  });
}

// The judgment.

/** What a comparison says, as the card shows it, sides by the card's own
 * order (a comparison made with the two the other way round is flipped). */
export type Judgment = { preference?: Preference; aspects?: Record<string, Side>; effect?: Effect };

const FLIP: Record<Side, Side> = { first: "second", second: "first", both: "both", neither: "neither" };

export function judgmentOf(c: Comparison | undefined, card: Pick<CompareCard, "first" | "second">): Judgment {
  if (!c) return {};
  const flip = c.first === card.second;
  const side = <T extends string>(v: T): T => (flip && (v === "first" || v === "second") ? FLIP[v as Side] : v) as T;
  return {
    ...(c.preference ? { preference: side(c.preference) } : {}),
    ...(c.preference === "split" && c.aspects ? { aspects: Object.fromEntries(Object.entries(c.aspects).map(([k, v]) => [k, side(v)])) } : {}),
    ...(c.effect ? { effect: c.effect } : {}),
  };
}

/** Whether `j` can be sent: a preference or an effect, and a split names
 * at least one aspect. */
export const sendable = (j: Judgment) =>
  (!!j.preference || !!j.effect) && (j.preference !== "split" || !!Object.keys(j.aspects ?? {}).length);

/** The judgment after picking preference `p`: picked again, it is taken
 * off, the effect standing alone. Empty (`{}`) when that was all of it:
 * the judgment is cleared. */
export function withPreference(j: Judgment, p: Exclude<Preference, "split">): Judgment {
  const effect = j.effect ? { effect: j.effect } : {};
  return j.preference === p ? effect : { preference: p, ...effect };
}

/** The same for effect `e`. */
export function withEffect(j: Judgment, e: Effect): Judgment {
  const { effect, ...rest } = j;
  return effect === e ? rest : { ...rest, effect: e };
}

/** Aspect `aspect` given to `side` (picked again, taken off): the
 * preference becomes a split, and with no aspect left none. */
export function withAspect(j: Judgment, aspect: string, side: Side): Judgment {
  const aspects = { ...(j.preference === "split" ? j.aspects : {}) };
  if (aspects[aspect] === side) delete aspects[aspect];
  else aspects[aspect] = side;
  return {
    ...(Object.keys(aspects).length ? { preference: "split" as const, aspects } : {}),
    ...(j.effect ? { effect: j.effect } : {}),
  };
}

/** The aspects a split starts with, then any the comparison already names. */
const START_ASPECTS = ["light", "framing", "mood"] as const;
export const aspectRows = (j: Judgment, added: string[]) =>
  [...new Set([...START_ASPECTS, ...Object.keys(j.aspects ?? {}), ...added])];

// The diff, as chips.

type Change = Evidence["changes"][number];
export type Chip = { text: string; tone: "change" | "user" | "ok" | "caveat" };

const FIELD: Record<string, string> = {
  prompt: "", negative: "Negative", lora: "LoRA", character: "Character", checkpoint: "Checkpoint",
  workflow: "Workflow", width: "Width", height: "Height", sampler: "Sampler", scheduler: "Scheduler", steps: "Steps", cfg: "CFG", clip_skip: "Clip skip",
};
const words = (s: string) => s.replace(/_/g, " ");

/** One change in a few words: "+rim light", "soft light → rim light",
 * "CFG 5 → 7" (the prompt's terms bare, other fields named). */
export function changeText(c: Change): string {
  const label = FIELD[c.field] ?? c.field;
  const head = label ? label + " " : "";
  if (c.before == null) return `${head}+${words(c.after ?? "")}`;
  if (c.after == null) return `${head}\u2212${words(c.before)}`;
  return `${head}${words(c.before)} → ${words(c.after)}`;
}

/** The diff's chips: the first `max`, and how many more. */
export function diffChips(diff: Change[], nameOf?: NameOf, max = 4): { chips: Chip[]; more: Chip[] } {
  const all = diff.map((c): Chip => ({ text: changeText(nameOf ? namedChange(c, nameOf) : c), tone: c.by === "user" ? "user" : "change" }));
  return all.length > max + 1 ? { chips: all.slice(0, max), more: all.slice(max) } : { chips: all, more: [] };
}

/** Reasons the server gives that say nothing the card doesn't show. */
const QUIET = /^(not a trial|not the baseline beside|\d+ changes at once|an effect verdict needs)/;

/** How far the comparison can be trusted, as chips: the server's reasons
 * once it has assessed one (`evidence`), else the seeds as far as the
 * thread knows them. "same seed" when nothing lowers it. */
export function caveatChips(o: { evidence?: Evidence; baselineSeed?: number | null; outputSeed?: number | null }): Chip[] {
  const ev = o.evidence;
  if (ev && ev.level !== "preference") {
    const reasons = ev.reasons.filter(r => !QUIET.test(r));
    // Nothing but the count of changes lowers it: the seed was the same.
    if (reasons.length) return reasons.map(text => ({ text, tone: "caveat" }));
    return ev.level === "none" ? [] : [{ text: "same seed", tone: "ok" }];
  }
  if (o.baselineSeed == null || o.outputSeed == null) return [];
  return o.baselineSeed === o.outputSeed ? [{ text: "same seed", tone: "ok" }] : [{ text: "different seed", tone: "caveat" }];
}

// What a trial counts in.

type TrialEntry = { trial: string; effect: Effect | null; outputs: number; reasons: string[] };
export type Observation = {
  checkpoint: string | null; aspect: string | null; level: "change" | "recipe";
  changes: Change[]; supporting: TrialEntry[]; conflicting: TrialEntry[]; other: TrialEntry[];
  helped: number; hurt: number; total: number; lead: boolean; confidence: "normal" | "lower"; summary: string;
};

/** The observations trial `id` counts in: supporting it, against it, or
 * neither; the one with the most trials first. */
function observationsOf(list: Observation[] | undefined, id: string | undefined): Observation[] {
  if (!id || !list) return [];
  const has = (o: Observation) => [...o.supporting, ...o.conflicting, ...o.other].some(e => e.trial === id);
  const size = (o: Observation) => o.supporting.length + o.conflicting.length + o.other.length;
  return list.filter(has).sort((a, b) => size(b) - size(a));
}

/** The same, unless the server still counts an effect for the trial that
 * was cleared here: no comparison of its batch, of any of its outputs, says
 * one any more. */
export function standingObservations(list: Observation[] | undefined, id: string | undefined, run: { id: number; created: number } | undefined, comparisons: Comparison[] | undefined): Observation[] {
  const found = observationsOf(list, id);
  const counted = found.some(o => [...o.supporting, ...o.conflicting, ...o.other].some(e => e.trial === id && e.effect));
  const said = !!run && !!comparisons?.some(c => c.effect && c.batch === run.id && c.created === run.created);
  return counted && !said ? [] : found;
}

/** An observation's count in words: "helped 2 of 3". */
export function countText(o: Observation): string {
  if (!o.total) return "not judged yet";
  if (o.helped && o.hurt) return `${o.helped} better, ${o.hurt} worse of ${o.total}`;
  if (o.helped) return `helped ${o.helped} of ${o.total}`;
  if (o.hurt) return `worse ${o.hurt} of ${o.total}`;
  return `no clear effect in ${o.total}`;
}

/** The same short, for the chip: "2/3" of the trials judged, by effect;
 * both ways, each its own count. Empty before any is judged. */
export function countMarks(o: Observation): { effect: Effect; text: string }[] {
  if (!o.total) return [];
  if (o.helped && o.hurt) return [{ effect: "better", text: String(o.helped) }, { effect: "worse", text: String(o.hurt) }];
  if (o.helped) return [{ effect: "better", text: `${o.helped}/${o.total}` }];
  if (o.hurt) return [{ effect: "worse", text: `${o.hurt}/${o.total}` }];
  const mixed = [...o.supporting, ...o.conflicting, ...o.other].some(e => e.effect === "mixed");
  return [{ effect: mixed ? "mixed" : "unchanged", text: String(o.total) }];
}

/** The card's box for two images (width over height, undefined when not
 * known): their own shape, or a square when they lie differently (one tall,
 * one wide), so neither is left a strip. */
export function frameRatio(a: number | undefined, b: number | undefined): number {
  if (a && b && Math.sign(a - 1) !== Math.sign(b - 1)) return 1;
  return a ?? b ?? 1;
}
