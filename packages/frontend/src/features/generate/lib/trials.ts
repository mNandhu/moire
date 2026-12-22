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

import type { GenerateForm } from "./generateForm";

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

type AppliedTurn = {
  batch?: { outputs?: string[] }; recipe?: boolean; dismissed?: boolean; private?: boolean;
  changes?: { field: string; before: string; after: string }[];
};

/** What the user applied from proposals since the baseline was made (the
 * turn of the batch holding it; the whole thread when it isn't one of
 * this thread's): what a trial's diff from the baseline tells the user's
 * own edits apart from. `private`, whether any of it came from a private
 * turn: then the trial is kept off the server too. */
export function appliedChanges(turns: AppliedTurn[], baseline: string | undefined) {
  const at = baseline ? turns.findIndex(t => t.batch?.outputs?.includes(baseline)) : -1;
  const applied = turns.slice(at + 1).filter(t => t.recipe && !t.dismissed && t.changes);
  return {
    changes: applied.flatMap(t => t.changes!.map(c => ({ field: c.field, before: c.before || null, after: c.after || null }))),
    private: applied.some(t => t.private),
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
    ...c, stored: res.stored,
    ...(ev ? { evidence: ev } : {}),
    ...(trial?.trial.checkpoint ? { checkpoint: trial.trial.checkpoint } : {}),
    ...(trial?.trial.workflow ? { workflow: trial.trial.workflow } : {}),
  };
}

/** The outcome as `POST /llm/trials/outcomes` takes it. */
export function outcomeBody(c: Comparison, thread: string, trial?: Trial, outputs?: string[]) {
  return {
    thread, id: c.id, first: c.first, second: c.second,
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
const readChanges = (x: unknown) => Array.isArray(x) ? x.map(readChange).filter((c): c is TrialChange => !!c).slice(0, 40) : [];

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
    ...(r.private === true ? { private: true } : {}),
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
    ...(Array.isArray(r.proposed) ? { proposed: readChanges(r.proposed) } : r.proposed === null ? { proposed: null } : {}),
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
export function comparisonsPayload(list: Comparison[] | undefined, branch: number, label: (image: string) => string | undefined) {
  const images: Record<string, string> = {};
  const comparisons: ComparisonPayload[] = [];
  for (const c of (list ?? []).filter(x => x.branch === branch).slice(-MAX_SENT)) {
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

type TurnLike = { batch?: { id: number; recipe: GenerateForm; outputs?: string[]; trial?: Trial } };

/** The most a baseline's prompt is sent at: a prompt's own limit. Longer,
 * it isn't sent, never cut (going back to it needs every tag). */
const MAX_BASELINE_PROMPT = 4000;

/** The prompt `baseline` actually ran with: its own batch's on this thread,
 * else a trial snapshot's of it. Undefined when not known or too long. */
export function baselinePrompt(turns: TurnLike[], baseline: string | undefined): string | undefined {
  if (!baseline) return undefined;
  const own = turns.find(t => t.batch?.outputs?.includes(baseline))?.batch?.recipe.prompt?.trim();
  const snap = [...turns].reverse().find(t => t.batch?.trial?.baseline_image === baseline)?.batch?.trial?.baseline.prompt;
  const prompt = own || (snap?.length ? snap.join(", ") : undefined);
  return prompt && prompt.length <= MAX_BASELINE_PROMPT ? prompt : undefined;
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
