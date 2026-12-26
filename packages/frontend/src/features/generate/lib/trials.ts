/** Trials and comparisons on a Conversation thread (docs/dev/llm-memory.md,
 * M3). A trial is a batch queued on a branch that builds from a baseline
 * image: the server snapshots both recipes and diffs them
 * (`services/llm/trials.py`), and the thread keeps that answer on the
 * batch's turn, so it holds whether trial history is kept on the server or
 * not. A comparison is the user's explicit judgment of two outputs: their
 * preference kept apart from the trial's intended effect. Only that
 * judgment is an outcome: applying, queueing again, deleting, silence and
 * the model's own reading never make one.
 *
 * What a comparison can teach (`evidence`) is the server's, read back when
 * it is recorded; the brief payload carries it with the images as "#N"
 * labels. Pure. */

import { escapeParens } from "@/features/tags/lib/tags";
import type { GenerateForm } from "./generateForm";
import { EMOTICONS } from "./prompt/promptOutline";

const PREFERENCES = ["first", "second", "both", "neither", "split"] as const;
export type Preference = typeof PREFERENCES[number];
const SIDES = ["first", "second", "both", "neither"] as const;
export type Side = typeof SIDES[number];
const EFFECTS = ["better", "worse", "unchanged", "mixed"] as const;
export type Effect = typeof EFFECTS[number];
const LEVELS = ["change", "recipe", "none", "preference"] as const;
type Level = typeof LEVELS[number];
const ROLES = ["baseline", "trial", "other"] as const;
type Role = typeof ROLES[number];

/** One entry of a trial's diff as the server computed it; `by` "user"
 * marks the user's own edit, none when what was applied is unknown. */
type TrialChange = { field: string; before: string | null; after: string | null; by?: "proposal" | "user" };
/** A recipe as one side of a trial ran it (`trials.from_batch` /
 * `from_metadata`): kept as the server sent it, read only for these. */
type RecipeSnapshot = {
  source: "batch" | "metadata" | "none";
  seed: number | null; index: number | null; images?: number | null;
  checkpoint?: string | null; workflow?: string | null;
  prompt?: string[] | null; missing: string[]; seeds?: number[];
};
/** A trial as `POST /llm/trials` answers it. */
export type Trial = {
  id?: string;
  batch: number; batch_created?: number | null;
  baseline_image: string; baseline_state?: "ok" | "hidden" | "deleted";
  baseline: RecipeSnapshot; trial: RecipeSnapshot;
  proposed?: { field: string; before: string | null; after: string | null }[] | null;
  diff: TrialChange[];
  stored: boolean;
  /** Snapshotted for a private turn: its judgments are never kept on the
   * server either. */
  private?: boolean;
};
/** What a comparison can teach, as the server assessed it. */
export type Evidence = { level: Level; reasons: string[]; changes: TrialChange[]; roles: [Role, Role] };
export type Comparison = {
  /** The outcome event's own id: sent again, it is kept once. */
  id: string;
  /** The branch it was made on: its payload goes with that branch's brief. */
  branch: number;
  /** The two images (ids), as shown: first on the left. */
  first: string; second: string;
  preference?: Preference;
  /** For a split: which image each aspect went to. */
  aspects?: Record<string, Side>;
  /** The trial's intended effect (only for the baseline beside a trial output). */
  effect?: Effect;
  /** The aspect the trial meant to change. */
  aspect?: string;
  note?: string;
  /** The trial batch it is about, if any, and when it was made (an id can
   * come back after its batch is deleted). */
  batch?: number;
  created?: number;
  at: number;
  /** Made on a private turn: never kept on the server. */
  private?: boolean;
  /** The server may still hold a judgment of this pair, this one or one it
   * replaced: clearing it, or replacing it with one not kept, deletes that. */
  held?: boolean;
  /** Those earlier judgments' event ids: a clear names what it takes back. */
  heldIds?: string[];
  evidence?: Evidence;
  checkpoint?: string; workflow?: string;
  /** Whether the server kept it (trial history on). */
  stored?: boolean;
};

/** The most comparisons a thread keeps, and the most a request sends. */
const MAX_KEPT = 40;
export const MAX_SENT = 8;

/** A random key: a thread's (its server evidence goes by it) or an event's.
 * `crypto.randomUUID` is missing on plain-HTTP origins. */
export function randomKey(): string {
  const bytes = new Uint8Array(16);
  try { crypto.getRandomValues(bytes); } catch { for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256); }
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

const KEY = /^[A-Za-z0-9_-]{8,100}$/;
/** `key` when it is one the server takes, else undefined. */
export const validKey = (key: unknown) => typeof key === "string" && KEY.test(key) ? key : undefined;

/** The batch an output came from, as the loaded batches know it: a turn
 * lists its batch's outputs only once that has settled. */
export type LiveRun = (image: string) => { id: number; created: number } | undefined;

type RunTurn = { batch?: { id: number; created: number; outputs?: string[] } };

/** Where in `turns` the batch that made `image` is; -1 when not known. */
function madeAt(turns: RunTurn[], image: string, live?: LiveRun): number {
  const at = turns.findIndex(t => t.batch?.outputs?.includes(image));
  if (at >= 0) return at;
  const run = live?.(image);
  return run ? turns.findIndex(t => t.batch?.id === run.id && t.batch.created === run.created) : -1;
}

/** The batch (id) that made `image`. */
export const runOf = (turns: RunTurn[], image: string, live?: LiveRun) => turns[madeAt(turns, image, live)]?.batch?.id;

type AppliedTurn = {
  batch?: { id: number; created: number; outputs?: string[]; source?: string; private?: boolean; trial?: { private?: boolean } };
  recipe?: boolean; dismissed?: boolean; private?: boolean; took?: string; images?: string[];
  edits?: string[]; kept?: "note" | "recipe";
  changes?: { field: string; before: string; after: string }[];
};
const applies = (t: AppliedTurn) => !!t.recipe && !t.dismissed && !!t.changes;
/** Whether from this turn on the recipe holds what a private turn wrote,
 * or the user did under Private turn. */
export const taints = (t: AppliedTurn) => (applies(t) && !!t.private) || t.kept === "recipe";

/** Whether a draft or an output carries what a private turn wrote: applied
 * since its baseline, or brought in with an output that does (the baseline
 * itself, or one whose recipe was taken), however many steps back. An
 * output whose batch isn't known counts as private when anything before
 * it was. */
function privacy(turns: AppliedTurn[], live?: LiveRun) {
  const known = new Map<number, boolean>();
  const anyBefore = (end: number) => turns.slice(0, end).some(t => taints(t) || t.batch?.private || t.batch?.trial?.private);
  function batchAt(at: number): boolean {
    const had = known.get(at);
    if (had !== undefined) return had;
    const b = turns[at].batch!;
    const is = !!b.private || !!b.trial?.private || draft(at, b.source);
    known.set(at, is);
    return is;
  }
  /** The draft as it was before turn `end`, on a branch from `baseline`. */
  function draft(end: number, baseline: string | undefined): boolean {
    const at = baseline ? madeAt(turns, baseline, live) : -1;
    if (at >= 0 && at < end && batchAt(at)) return true;
    return turns.slice(0, end).some((t, i) => {
      if (i <= at) return false;
      if (taints(t)) return true;
      if (t.took) {
        const from = madeAt(turns, t.took, live);
        if (from >= 0 && from < i ? batchAt(from) : anyBefore(i)) return true;
      }
      // A library image taken: private only when this thread made it so.
      return !!t.recipe && !t.changes && !!t.images?.some(id => {
        const from = madeAt(turns, id, live);
        return from >= 0 && from < i && batchAt(from);
      });
    });
  }
  return {
    batch: batchAt,
    draft: (baseline: string | undefined) => draft(turns.length, baseline),
    output: (image: string) => {
      const at = madeAt(turns, image, live);
      return at >= 0 ? batchAt(at) : anyBefore(turns.length);
    },
  };
}

/** What of a conversation may leave this device (`threadShare`), by the
 * same marks as `privacy` and stricter: a private change applied, a private
 * batch or a recipe edited under Private turn is a cause, and nothing this
 * device adds from the first one on can be told clean of it (the recipe,
 * the history and the brief all go on from it). `foreign`: written on
 * another device, so never this one's private turns. Pure. */
export function sharing<T extends AppliedTurn>(turns: T[], foreign: (t: T) => boolean) {
  const cause = turns.findIndex((t, i) => !foreign(t) && (
    taints(t) || t.batch?.private || t.batch?.trial?.private
    // Saved before edits said so: made just before a private turn, they may be of it.
    || (!!t.edits && !t.kept && !!turns[i + 1]?.private && !foreign(turns[i + 1]))));
  const local = (t: T, i: number) => !foreign(t) && (!!t.private || !!t.kept || (cause >= 0 && i >= cause));
  const kept = new Set(turns.filter(local));
  return {
    /** Whether the recipe and all that goes on from it stay here. */
    tainted: cause >= 0,
    /** Whether anything at all does. */
    any: kept.size > 0,
    turn: (t: T) => kept.has(t),
    /** Whether an output stays unnamed: made by a turn that stays here, or
     * by none known while something could have been. */
    image: (id: string) => {
      const at = madeAt(turns, id);
      return at >= 0 ? kept.has(turns[at]) : cause >= 0;
    },
  };
}

/** Whether output `image` was made with anything a private turn wrote:
 * what is said of it stays off the server. */
export const privateOutput = (turns: AppliedTurn[], image: string, live?: LiveRun) => privacy(turns, live).output(image);

/** Whether one of these conversations made this image, or queued this batch,
 * with anything a private turn wrote. One none of them knows isn't. `batch`
 * is the image's own: a turn left before its batch settled lists no outputs. */
export const madePrivately = (threads: readonly { turns: AppliedTurn[] }[], what: { image: string; batch?: number } | { id: number; created: number }) =>
  threads.some(({ turns }) => {
    const named = "image" in what ? madeAt(turns, what.image) : -1;
    const at = named >= 0 ? named : "image" in what ? turns.findIndex(t => what.batch != null && t.batch?.id === what.batch) : turns.findIndex(t => t.batch?.id === what.id && t.batch.created === what.created);
    return at >= 0 && privacy(turns).batch(at);
  });

type MarkedInputs = { private?: boolean; seeds?: { of: string; batch: number } | null };

/** Whether an image, as Remix reads it, was made privately: its batch's own
 * mark, which outlives the conversation, or what the conversations here say
 * (a batch from before the mark has only that). */
export const imageMadePrivately = (
  threads: Parameters<typeof madePrivately>[0],
  info: { image_id: string; private?: boolean; batch: { id: number; inputs: MarkedInputs } | null },
) => !!info.private || madePrivately(threads, { image: info.image_id, batch: info.batch?.id }) || seedsMadePrivately(threads, info.batch?.inputs.seeds);

/** The same of a batch. */
export const batchMadePrivately = (
  threads: Parameters<typeof madePrivately>[0], b: { _id: number; created_at: number; inputs: MarkedInputs },
) => !!b.inputs.private || madePrivately(threads, { id: b._id, created: b.created_at }) || seedsMadePrivately(threads, b.inputs.seeds);

/** The same of what a More seeds batch is of. */
const seedsMadePrivately = (threads: Parameters<typeof madePrivately>[0], seeds: { of: string; batch: number } | null | undefined) =>
  !!seeds && madePrivately(threads, { image: seeds.of, batch: seeds.batch });

/** What the user applied from proposals since the baseline was made (the
 * turn of the batch holding it; the whole thread when it isn't one of
 * this thread's): what a trial's diff from the baseline tells the user's
 * own edits apart from. `private`, whether the draft or the baseline
 * carries anything from a private turn: then the trial is kept off the
 * server too. */
export function appliedChanges(turns: AppliedTurn[], baseline: string | undefined, live?: LiveRun) {
  const at = baseline ? madeAt(turns, baseline, live) : -1;
  return {
    changes: turns.slice(at + 1).filter(applies)
      .flatMap(t => t.changes!.map(c => ({ field: c.field, before: c.before || null, after: c.after || null }))),
    private: privacy(turns, live).draft(baseline),
  };
}

type TrialBatch = { id: number; created: number; outputs?: string[]; trial?: Trial };

/** The trial a comparison of `a` and `b` is about: the batch whose baseline
 * is one and whose outputs hold the other (in either order), else the
 * latest trial holding either. Building from a trial's output makes its
 * output the next trial's baseline, so "holds either" alone can pick the
 * earlier trial. */
export function trialOf<B extends TrialBatch>(batches: (B | undefined)[], a: string, b: string): B | undefined {
  const trials = batches.filter((x): x is B => !!x?.trial);
  const pair = (x: B, base: string, out: string) => x.trial!.baseline_image === base && !!x.outputs?.includes(out);
  return trials.find(x => pair(x, a, b) || pair(x, b, a))
    ?? [...trials].reverse().find(x => x.outputs?.includes(a) || x.outputs?.includes(b));
}

/** Whether the server may hold a judgment of `c`'s pair: this one kept, or
 * sent with no answer back, or one it replaced. */
export const mayBeHeld = (c: Comparison | undefined) => !!c && (!!c.held || (c.stored !== false && !c.private));

const pairOf = (c: Pick<Comparison, "first" | "second">) => [c.first, c.second].sort().join("\n");

/** `list` with `c`: it replaces the same event, and an earlier judgment
 * of the same pair on the same branch (the latest stands); the oldest go
 * past `MAX_KEPT`. */
export function withComparison(list: Comparison[] | undefined, c: Comparison): Comparison[] {
  const rest = (list ?? []).filter(x => x.id !== c.id && !(x.branch === c.branch && pairOf(x) === pairOf(c)));
  return [...rest, c].slice(-MAX_KEPT);
}

/** `list` without any judgment of `c`'s pair on its branch. */
export function withoutComparison(list: Comparison[] | undefined, c: Pick<Comparison, "first" | "second" | "branch">): Comparison[] | undefined {
  const rest = (list ?? []).filter(x => !(x.branch === c.branch && pairOf(x) === pairOf(c)));
  return rest.length ? rest : undefined;
}

/** What `POST /llm/trials/outcomes` answered, on the comparison. */
export function withEvidence(c: Comparison, res: { outcome: { first: { role?: string }; second: { role?: string } }; evidence: Omit<Evidence, "roles">; stored: boolean }, trial?: Trial): Comparison {
  const role = (r?: string): Role => ROLES.includes(r as Role) ? r as Role : "other";
  const ev = readEvidence({ ...res.evidence, roles: [role(res.outcome.first.role), role(res.outcome.second.role)] });
  return {
    ...c, stored: res.stored, ...(res.stored ? { held: true } : {}),
    ...(ev ? { evidence: ev } : {}),
    ...(trial?.trial.checkpoint ? { checkpoint: trial.trial.checkpoint } : {}),
    ...(trial?.trial.workflow ? { workflow: trial.trial.workflow } : {}),
  };
}

/** The outcome as `POST /llm/trials/outcomes` takes it. */
export function outcomeBody(c: Comparison, thread: string, trial?: Trial, outputs?: string[]) {
  return {
    thread, id: c.id, branch: c.branch, first: c.first, second: c.second,
    preference: c.preference ?? null, aspects: c.aspects ?? {}, effect: c.effect ?? null,
    aspect: c.aspect ?? "", note: c.note ?? "",
    ...(c.batch != null ? {
      batch: c.batch, ...(c.created != null ? { created: c.created } : {}),
      ...(trial ? { trial } : {}), ...(outputs ? { outputs } : {}),
    } : {}),
    private: !!c.private || !!trial?.private,
  };
}

// Reading back what was saved: whatever is malformed is dropped, never the thread.

const str = (x: unknown, max: number) => typeof x === "string" && x.trim() ? x.slice(0, max) : undefined;
const num = (x: unknown) => typeof x === "number" && Number.isFinite(x) ? x : null;
const strOrNull = (x: unknown) => typeof x === "string" ? x.slice(0, 200) : x == null ? null : String(x).slice(0, 200);

function readChange(x: unknown): TrialChange | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  const field = str(r.field, 20);
  if (!field) return null;
  const before = strOrNull(r.before), after = strOrNull(r.after);
  if (before == null && after == null) return null;
  return { field, before, after, ...(r.by === "user" || r.by === "proposal" ? { by: r.by } : {}) };
}
const readChanges = (x: unknown, max = 40) => Array.isArray(x) ? x.map(readChange).filter((c): c is TrialChange => !!c).slice(0, max) : [];

function readEvidence(x: unknown): Evidence | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as Record<string, unknown>;
  if (!LEVELS.includes(r.level as Level)) return undefined;
  const roles = Array.isArray(r.roles) && r.roles.length === 2 && r.roles.every(v => ROLES.includes(v as Role))
    ? r.roles as [Role, Role] : ["other", "other"] as [Role, Role];
  return {
    level: r.level as Level, roles, changes: readChanges(r.changes),
    reasons: Array.isArray(r.reasons) ? r.reasons.filter((s): s is string => typeof s === "string").map(s => s.slice(0, 120)).slice(0, 12) : [],
  };
}

function readComparison(x: unknown): Comparison | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  const id = validKey(r.id), first = str(r.first, 2000), second = str(r.second, 2000);
  const preference = PREFERENCES.includes(r.preference as Preference) ? r.preference as Preference : undefined;
  const effect = EFFECTS.includes(r.effect as Effect) ? r.effect as Effect : undefined;
  if (!id || !first || !second || first === second || typeof r.branch !== "number" || (!preference && !effect)) return null;
  const aspects = r.aspects && typeof r.aspects === "object"
    ? Object.fromEntries(Object.entries(r.aspects as Record<string, unknown>).filter(([k, v]) => k.length <= 40 && SIDES.includes(v as Side)).slice(0, 8)) as Record<string, Side>
    : {};
  if (preference === "split" && !Object.keys(aspects).length) return null;
  const evidence = readEvidence(r.evidence);
  return {
    id, branch: r.branch, first, second, at: num(r.at) ?? 0,
    ...(preference ? { preference } : {}), ...(effect ? { effect } : {}),
    ...(preference === "split" ? { aspects } : {}),
    ...(str(r.aspect, 40) ? { aspect: str(r.aspect, 40) } : {}),
    ...(str(r.note, 300) ? { note: str(r.note, 300) } : {}),
    ...(typeof r.batch === "number" ? { batch: r.batch } : {}),
    ...(typeof r.created === "number" ? { created: r.created } : {}),
    ...(r.private === true ? { private: true } : {}), ...(r.held === true ? { held: true } : {}),
    ...(Array.isArray(r.heldIds) ? { heldIds: r.heldIds.filter((id): id is string => !!validKey(id)) } : {}),
    ...(evidence ? { evidence } : {}),
    ...(str(r.checkpoint, 200) ? { checkpoint: str(r.checkpoint, 200) } : {}),
    ...(str(r.workflow, 200) ? { workflow: str(r.workflow, 200) } : {}),
    ...(typeof r.stored === "boolean" ? { stored: r.stored } : {}),
  };
}

/** A thread's saved comparisons, as far as they read; undefined for none. */
export function readComparisons(x: unknown): Comparison[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.map(readComparison).filter((c): c is Comparison => !!c);
  const ids = new Set<string>();
  const unique = out.filter(c => !ids.has(c.id) && !!ids.add(c.id));
  return unique.length ? unique.slice(-MAX_KEPT) : undefined;
}

function readSnapshot(x: unknown): RecipeSnapshot | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  if (r.source !== "batch" && r.source !== "metadata" && r.source !== "none") return null;
  const list = (v: unknown, n: number) => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").map(s => s.slice(0, 200)).slice(0, n) : undefined;
  return {
    ...(r as object),
    source: r.source, seed: num(r.seed), index: num(r.index), missing: list(r.missing, 20) ?? [],
    ...(r.prompt === null || Array.isArray(r.prompt) ? { prompt: r.prompt === null ? null : list(r.prompt, 200) } : {}),
    ...(Array.isArray(r.seeds) ? { seeds: r.seeds.filter((s): s is number => typeof s === "number").slice(0, 50) } : {}),
  };
}

/** A batch's saved trial, if it reads. */
export function readTrial(x: unknown): Trial | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as Record<string, unknown>;
  const baseline = readSnapshot(r.baseline), trial = readSnapshot(r.trial);
  const image = str(r.baseline_image, 2000);
  if (typeof r.batch !== "number" || !baseline || !trial || !image) return undefined;
  const state = r.baseline_state === "ok" || r.baseline_state === "hidden" || r.baseline_state === "deleted" ? r.baseline_state : undefined;
  return {
    batch: r.batch, baseline_image: image, baseline, trial, diff: readChanges(r.diff), stored: r.stored === true,
    ...(typeof r.id === "string" ? { id: r.id.slice(0, 64) } : {}),
    ...(num(r.batch_created) != null ? { batch_created: num(r.batch_created) } : {}),
    ...(state ? { baseline_state: state } : {}),
    ...(r.private === true ? { private: true } : {}),
    ...(Array.isArray(r.proposed) ? { proposed: readChanges(r.proposed, 60) } : r.proposed === null ? { proposed: null } : {}),
  };
}

// As a request carries it.

/** A comparison as the brief payload sends it (`brief.Comparison`). */
export type ComparisonPayload = {
  first: string; second: string;
  first_role?: Role; second_role?: Role;
  preference?: Preference; aspects?: Record<string, Side>;
  effect?: Effect; aspect?: string; note?: string;
  trial?: string; changes: TrialChange[];
  level?: Level; reasons: string[];
  checkpoint?: string; workflow?: string;
};

/** Branch `branch`'s latest comparisons as a request sends them: images
 * by their number ("#4"), never their id; those without a number left
 * out. `images` maps each label used to its id, for the server to recheck
 * visibility before anything leaves; it never reaches the model. */
export function comparisonsPayload(list: Comparison[] | undefined, branch: number, label: (image: string) => string | undefined, isPrivate = (_image: string) => false) {
  const images: Record<string, string> = {};
  const comparisons: ComparisonPayload[] = [];
  for (const c of (list ?? []).filter(x => x.branch === branch && !x.private && !isPrivate(x.first) && !isPrivate(x.second)).slice(-MAX_SENT)) {
    const a = label(c.first), b = label(c.second);
    if (!a || !b) continue;
    images[a] = c.first;
    images[b] = c.second;
    const ev = c.evidence;
    comparisons.push({
      first: a, second: b,
      ...(ev ? { first_role: ev.roles[0], second_role: ev.roles[1], level: ev.level } : {}),
      ...(c.preference ? { preference: c.preference } : {}),
      ...(c.preference === "split" && c.aspects ? { aspects: c.aspects } : {}),
      ...(c.effect ? { effect: c.effect } : {}),
      ...(c.aspect ? { aspect: c.aspect.slice(0, 40) } : {}),
      ...(c.note ? { note: c.note.slice(0, 300) } : {}),
      ...(c.batch != null ? { trial: `${c.batch}@${c.created ?? ""}`.slice(0, 40) } : {}),
      changes: (ev?.changes ?? []).slice(0, 40).map(x => ({
        field: x.field.slice(0, 20), before: x.before?.slice(0, 200) ?? null, after: x.after?.slice(0, 200) ?? null, ...(x.by ? { by: x.by } : {}),
      })),
      reasons: (ev?.reasons ?? []).slice(0, 12),
      ...(c.checkpoint ? { checkpoint: c.checkpoint } : {}), ...(c.workflow ? { workflow: c.workflow } : {}),
    });
  }
  return { comparisons, images };
}

type TurnLike = { batch?: { id: number; created: number; recipe: GenerateForm; outputs?: string[]; trial?: Trial } };

/** The most a baseline's prompt is sent at: a prompt's own limit. Longer,
 * it isn't sent, never cut (going back to it needs every tag). */
const MAX_BASELINE_PROMPT = 4000;

/** A snapshot's term as prompt text: "fog:1.1" is fog at 1.1, ":3" a tag. */
function termText(term: string): string {
  const [, name, weight] = /^(.+):(-?\d+(?:\.\d+)?)$/.exec(term) ?? [];
  const word = (t: string) => EMOTICONS.has(t) ? t : escapeParens(t);
  return name && !EMOTICONS.has(term) ? `(${word(name)}:${weight})` : word(term);
}

/** A snapshot's prompt as text; undefined when any of it was cut. */
function snapshotPrompt(s: RecipeSnapshot | undefined): string | undefined {
  if (!s?.prompt?.length || s.missing.some(m => m.startsWith("prompt")) || s.prompt.some(t => t.length >= 200)) return undefined;
  return s.prompt.map(termText).join(", ");
}

/** The prompt `baseline` actually ran with: its own batch's on this thread
 * (`live` finds it while that still runs), else a trial snapshot's of it.
 * Undefined when not known whole or too long. */
export function baselinePrompt(turns: TurnLike[], baseline: string | undefined, live?: LiveRun): string | undefined {
  if (!baseline) return undefined;
  const own = turns[madeAt(turns, baseline, live)]?.batch?.recipe.prompt?.trim();
  const snap = [...turns].reverse().find(t => t.batch?.trial?.baseline_image === baseline)?.batch?.trial?.baseline;
  const prompt = own || snapshotPrompt(snap);
  return prompt && prompt.length <= MAX_BASELINE_PROMPT ? prompt : undefined;
}

/** The rest of what a baseline ran with that a request can bring back: its
 * own negative prompt and characters, known only from its batch's recipe. */
export function baselineRest(turns: TurnLike[], baseline: string | undefined, live?: LiveRun): { negative: string; characters: string[] } | undefined {
  const own = baseline ? turns[madeAt(turns, baseline, live)]?.batch?.recipe : undefined;
  return own?.prompt?.trim() ? { negative: own.negative ?? "", characters: own.characters ?? [] } : undefined;
}

// Going back to the baseline.

/** What `GET /llm/trials/baseline/{id}` answers: the image's state, the
 * batch and request it came from (when Moiré queued it). */
export type BaselineInfo = {
  state: "ok" | "hidden" | "deleted";
  batch: { id: number; generator_id: string; inputs: unknown; seed: number | null; images: number | null; index: number | null } | null;
  recipe: RecipeSnapshot;
};
export type BaselineRestore = {
  /** The recipe to load; none when nothing is known of it. */
  form?: GenerateForm;
  /** Where it came from: the batch's turn on this thread, its batch on the
   * server, the file's metadata, or nothing. */
  from: "turn" | "batch" | "metadata" | "none";
  state: "ok" | "hidden" | "deleted" | "unknown";
  /** Whether it reruns the very request: its seed known, and the whole
   * request again when it made several. */
  exact: boolean;
};

/** The recipe the baseline image actually ran with, never the branch's
 * saved draft: its batch's recipe on this thread with the request's own
 * seed fixed (and the whole request again, so a later output of it comes
 * back too), else the server's batch (`fromBatch` reads its inputs back,
 * `formFromBatch`), else what its file's metadata gives (`metadata`, a
 * remix of it), else nothing. `seed`: the image's seed as the thread
 * knows it. A deleted or hidden baseline says so. */
export function restoreBaseline(o: {
  baseline: string;
  turns: TurnLike[];
  seed?: number | null;
  info?: BaselineInfo | null;
  fromBatch?: (b: NonNullable<BaselineInfo["batch"]>) => GenerateForm;
  metadata?: GenerateForm | null;
}): BaselineRestore {
  const state = o.info?.state ?? "unknown";
  const req = o.info?.batch;
  const seed = o.seed ?? req?.seed ?? null;
  const replay = (f: GenerateForm): GenerateForm => {
    const images = req?.images ?? (f.perRequest && f.perRequest > 1 ? f.perRequest : 1);
    return seed == null ? f : { ...f, seed: { mode: "fixed", value: seed }, count: Math.max(1, images), perRequest: images > 1 ? images : f.perRequest };
  };
  // A request of one image, said so: an unset images-per-request ran as the
  // setting then said, which may have been several.
  const exact = (f: GenerateForm) => seed != null && (req?.images != null || f.perRequest === 1);
  const own = o.turns.find(t => t.batch?.outputs?.includes(o.baseline))?.batch?.recipe;
  if (own) return { form: replay(own), from: "turn", state, exact: exact(own) };
  if (req && o.fromBatch) {
    const f = o.fromBatch(req);
    return { form: replay(f), from: "batch", state, exact: exact(f) };
  }
  if (o.metadata) return { form: o.metadata, from: "metadata", state, exact: false };
  return { from: "none", state, exact: false };
}
