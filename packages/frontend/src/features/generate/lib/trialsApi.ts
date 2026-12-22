import { api, apiJson } from "@/lib/api";
import type { Thread } from "../components/conversationState";
import { outcomeBody, randomKey, trialOf, validKey, withComparison, withEvidence, type BaselineInfo, type Comparison, type Effect, type Evidence, type Preference, type Side, type Trial } from "./trials";

/** Trials and comparisons on the server (`/api/v1/llm/trials`,
 * services/llm/trial_store.py). Every write answers the same whether trial
 * history is on or off (`stored` says which): the thread keeps the answer
 * either way. */

const BASE = "/api/v1/llm/trials";

type ThreadUpdate = (id: number, patch: Partial<Thread> | ((t: Thread) => Partial<Thread>)) => void;

/** Snapshot the batch just queued as a trial of `baseline`, and keep the
 * answer on its turn. Never fails the queue: a trial the server can't read
 * is simply not one. `proposed`, the changes applied from proposals since
 * the baseline (`trials.appliedChanges`); `private`, when any came from a
 * private turn (the trial, and every judgment of it, stays off the server). */
export async function recordTrial(o: {
  thread: Thread; batch: { id: number; created: number }; baseline: string; branch: number;
  proposed: { field: string; before: string | null; after: string | null }[]; private?: boolean;
  update: ThreadUpdate;
}): Promise<Trial | undefined> {
  const key = validKey(o.thread.key);
  if (!key) return undefined;
  let trial: Trial;
  try {
    trial = await apiJson<Trial>(BASE, "POST", {
      thread: key, baseline: o.baseline, batch: o.batch.id, created: o.batch.created, branch: o.branch,
      proposed: o.proposed, private: !!o.private,
    });
  } catch { return undefined; }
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
export async function recordComparison(o: {
  thread: Thread; branch: number; first: string; second: string;
  preference?: Preference; aspects?: Record<string, Side>; effect?: Effect; aspect?: string; note?: string;
  /** Pass the event id to send it again (a retry). */
  id?: string;
  private?: boolean;
  update: ThreadUpdate;
}): Promise<Comparison> {
  const run = trialOf(o.thread.turns.map(t => t.batch), o.first, o.second);
  const c: Comparison = {
    id: o.id ?? randomKey(), branch: o.branch, first: o.first, second: o.second, at: Date.now(),
    ...(o.preference ? { preference: o.preference } : {}),
    ...(o.preference === "split" && o.aspects ? { aspects: o.aspects } : {}),
    ...(o.effect ? { effect: o.effect } : {}),
    ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.note?.trim() ? { note: o.note.trim().slice(0, 300) } : {}),
    ...(run ? { batch: run.id, created: run.created } : {}),
    ...(o.private || run?.trial?.private ? { private: true } : {}),
  };
  o.update(o.thread.id, t => ({ comparisons: withComparison(t.comparisons, c) }));
  const key = validKey(o.thread.key);
  if (!key) return c;
  const res = await apiJson<OutcomeAnswer>(`${BASE}/outcomes`, "POST", outcomeBody(c, key, run?.trial, run?.outputs));
  const done = withEvidence(c, res, run?.trial);
  o.update(o.thread.id, t => ({ comparisons: (t.comparisons ?? []).map(x => x.id === c.id ? done : x) }));
  return done;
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
