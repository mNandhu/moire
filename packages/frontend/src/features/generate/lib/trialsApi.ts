import { api, apiJson } from "@/lib/api";
import type { Thread } from "../components/conversationState";
import type { Observation } from "./compare";
import { outcomeBody, privateOutput, randomKey, readTrial, trialOf, validKey, withComparison, withEvidence, type BaselineInfo, type Comparison, type Effect, type Evidence, type Preference, type Side, type Trial } from "./trials";

/** Trials and comparisons on the server (`/api/v1/llm/trials`,
 * services/llm/trial_store.py). Every write answers the same whether trial
 * history is on or off (`stored` says which): the thread keeps the answer
 * either way. */

const BASE = "/api/v1/llm/trials";

type ThreadUpdate = (id: number, patch: Partial<Thread> | ((t: Thread) => Partial<Thread>)) => void;

/** Snapshot the batch just queued as a trial of `baseline`, and keep the
 * answer on its turn. Never fails the queue: a trial the server can't read
 * is simply not one. `proposed`, the changes applied from proposals since
 * the baseline (`trials.appliedChanges`); `private`, when the draft or the
 * baseline carries anything from a private turn (the trial, and every judgment of it, stays off the server). */
export async function recordTrial(o: {
  thread: Thread; batch: { id: number; created: number }; baseline: string; branch: number;
  proposed: { field: string; before: string | null; after: string | null }[]; private?: boolean;
  update: ThreadUpdate;
}): Promise<Trial | undefined> {
  const key = validKey(o.thread.key);
  if (!key) return undefined;
  let trial: Trial | undefined;
  try {
    // Read as a saved one is: a numeric change (CFG, steps) comes as a number.
    trial = readTrial(await apiJson<unknown>(BASE, "POST", {
      thread: key, baseline: o.baseline, batch: o.batch.id, created: o.batch.created, branch: o.branch,
      proposed: o.proposed, private: !!o.private,
    }));
  } catch { return undefined; }
  if (!trial) return undefined;
  if (o.private) trial = { ...trial, private: true };
  o.update(o.thread.id, t => ({
    turns: t.turns.map(turn => turn.batch?.id === o.batch.id && turn.batch.created === o.batch.created
      ? { ...turn, batch: { ...turn.batch, trial } } : turn),
  }));
  return trial;
}

type OutcomeAnswer = {
  outcome: { first: { role?: string }; second: { role?: string } };
  evidence: Omit<Evidence, "roles">;
  stored: boolean;
};

/** The user's judgment of two images, recorded: on the thread at once,
 * then sent with its own event id (a resend keeps it once), and the
 * server's evidence put on it when it answers. Only an explicit judgment
 * comes here: never an apply, a queue, a delete or the model's reading. */
export async function recordComparison(o: JudgmentInput & { update: ThreadUpdate }): Promise<Comparison> {
  const c = comparisonOf(o);
  o.update(o.thread.id, t => ({ comparisons: withComparison(t.comparisons, c) }));
  return sendComparison(o.thread, c, o.update);
}

type JudgmentInput = {
  thread: Thread; branch: number; first: string; second: string;
  preference?: Preference; aspects?: Record<string, Side>; effect?: Effect; aspect?: string; note?: string;
  /** Pass the event id to send it again (a retry). */
  id?: string;
  private?: boolean;
};

/** The judgment as the thread keeps it, not sent yet: its own event id
 * (`id` again for a retry), and the trial it is about. */
export function comparisonOf(o: JudgmentInput): Comparison {
  const run = trialOf(o.thread.turns.map(t => t.batch), o.first, o.second);
  return {
    id: o.id ?? randomKey(), branch: o.branch, first: o.first, second: o.second, at: Date.now(),
    ...(o.preference ? { preference: o.preference } : {}),
    ...(o.preference === "split" && o.aspects ? { aspects: o.aspects } : {}),
    ...(o.effect ? { effect: o.effect } : {}),
    ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.note?.trim() ? { note: o.note.trim().slice(0, 300) } : {}),
    ...(run ? { batch: run.id, created: run.created } : {}),
    ...(o.private || run?.trial?.private || [o.first, o.second].some(id => privateOutput(o.thread.turns, id)) ? { private: true } : {}),
  };
}

/** Send comparison `c` (already on the thread) and put the server's
 * evidence on it when it answers, if it is still the one kept. Throws when
 * the send fails: the thread keeps it, unsent, to try again with its id. */
export async function sendComparison(thread: Thread, c: Comparison, update: ThreadUpdate): Promise<Comparison> {
  const run = c.batch != null ? thread.turns.map(t => t.batch).find(b => b?.id === c.batch && b?.created === c.created) : undefined;
  const key = validKey(thread.key);
  if (!key) return c;
  const res = await apiJson<OutcomeAnswer>(`${BASE}/outcomes`, "POST", outcomeBody(c, key, run?.trial, run?.outputs));
  const done = withEvidence(c, res, run?.trial);
  update(thread.id, t => ({ comparisons: t.comparisons?.map(x => x.id === c.id ? done : x) }));
  return done;
}

/** A thread's kept trials, their outcomes, and the observations derived
 * from them now (`GET /llm/trials?thread=`): empty with trial history off. */
export const fetchThreadTrials = (key: string) =>
  api<{ trials: { id: string; batch: number; batch_created: number | null }[]; observations: Observation[] }>(`${BASE}?thread=${encodeURIComponent(key)}`);

/** A pair's judgment on one branch of a thread (its key). */
export type PairClear = { thread: string; first: string; second: string; branch: number; ids: string[] };

const PENDING_CLEARS = "moire.generate.outcomeDeletes.v2";
export const sameClear = (a: PairClear, b: PairClear) => a.thread === b.thread && a.branch === b.branch
  && [a.first, a.second].sort().join("\n") === [b.first, b.second].sort().join("\n")
  && a.ids.length === b.ids.length && a.ids.every(id => b.ids.includes(id));

/** The clears that failed, still to do. */
export function pendingClears(): PairClear[] {
  try {
    const got = JSON.parse(window.localStorage.getItem(PENDING_CLEARS) ?? "[]");
    return Array.isArray(got) ? got.filter((c): c is PairClear => !!validKey(c?.thread)
      && typeof c.first === "string" && typeof c.second === "string" && typeof c.branch === "number"
      && Array.isArray(c.ids) && c.ids.length > 0 && c.ids.every(validKey)) : [];
  } catch { return []; }
}
function setPendingClears(list: PairClear[]) {
  try {
    if (list.length) window.localStorage.setItem(PENDING_CLEARS, JSON.stringify(list.slice(-200)));
    else window.localStorage.removeItem(PENDING_CLEARS);
  } catch { /* Storage unavailable: tried once, now. */ }
}

function dropClear(c: PairClear) {
  const list = pendingClears();
  if (list.some(x => sameClear(x, c))) setPendingClears(list.filter(x => !sameClear(x, c)));
}

/** Takes back what the server kept of a thread's judgments of two images
 * (either order) on a branch: they stop counting anywhere. Whether it did:
 * one that fails waits in the browser (`pendingClears`). */
export async function clearComparisonKept(c: PairClear): Promise<boolean> {
  dropClear(c);
  setPendingClears([...pendingClears(), c]);
  try {
    await apiJson(`${BASE}/outcomes?${new URLSearchParams({ thread: c.thread, first: c.first, second: c.second, branch: String(c.branch) })}`, "DELETE", c.ids);
  } catch { return false; }
  dropClear(c);
  return true;
}

/** What a baseline image ran with, for restoring it (`trials.restoreBaseline`). */
export const fetchBaseline = (imageId: string) => api<BaselineInfo>(`${BASE}/baseline/${encodeURIComponent(imageId)}`);

const PENDING = "moire.generate.trialDeletes.v1";

function pending(): string[] {
  try {
    const got = JSON.parse(window.localStorage.getItem(PENDING) ?? "[]");
    return Array.isArray(got) ? got.filter((k): k is string => !!validKey(k)) : [];
  } catch { return []; }
}
function setPending(keys: string[]) {
  try {
    if (keys.length) window.localStorage.setItem(PENDING, JSON.stringify(keys.slice(-200)));
    else window.localStorage.removeItem(PENDING);
  } catch { /* Storage unavailable: tried once, now. */ }
}

/** Deletes the server's evidence of threads that are gone (removed, or
 * dropped to make room), by their keys. A delete that fails waits in the
 * browser and is tried again with the next one (and on the next load). */
export async function forgetTrials(keys: (string | undefined)[] = []) {
  const all = [...new Set([...pending(), ...keys.filter((k): k is string => !!validKey(k))])];
  if (!all.length) return;
  setPending(all);
  const left: string[] = [];
  for (const key of all) {
    try { await apiJson(`${BASE}?thread=${encodeURIComponent(key)}`, "DELETE"); } catch { left.push(key); }
  }
  // Keys added meanwhile stay.
  setPending([...left, ...pending().filter(k => !all.includes(k))]);
}
