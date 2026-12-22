/** The scores and quarantines made by hand, newest last, for Ctrl+Z: one list
 * for the gallery and the image view. Kept until the page reloads. */

import type { QueryClient } from "@tanstack/react-query";

export type TriageKind = "score" | "quarantine";

/** One image's change: the value it had on the server, and the one set (a
 * score, or 1 for quarantined and 0 for not). `docId` is the id its document
 * is cached under. */
export type TriageChange = { id: string; docId: string; from: number; to: number };

export type TriageStep = {
  kind: TriageKind;
  /** Order of making. */
  seq: number;
  /** What it changed, once written: empty when nothing (it failed, or set
   * what was there already). */
  changes: Promise<TriageChange[]>;
};

/** Most steps kept. */
export const TRIAGE_LIMIT = 100;

const histories = new WeakMap<QueryClient, TriageStep[]>();
let made = 0;

function stepsOf(qc: QueryClient): TriageStep[] {
  let steps = histories.get(qc);
  if (!steps) histories.set(qc, (steps = []));
  return steps;
}

/** Make a change as one step: it has its place among the others from now,
 * and is dropped if it comes to nothing. Resolves (or throws) as `run`. */
export async function recordTriage(qc: QueryClient, kind: TriageKind, run: () => Promise<TriageChange[]>): Promise<void> {
  const steps = stepsOf(qc);
  const running = run();
  const step: TriageStep = {
    kind,
    seq: ++made,
    changes: running.then(
      (all) => all.filter((c) => c.from !== c.to),
      () => [],
    ),
  };
  steps.push(step);
  if (steps.length > TRIAGE_LIMIT) steps.shift();
  void step.changes.then((changes) => {
    const at = changes.length ? -1 : steps.indexOf(step);
    if (at >= 0) steps.splice(at, 1);
  });
  await running;
}

/** Take the newest step off the list; with `before`, the newest older than
 * that one. */
export function takeTriage(qc: QueryClient, before = Infinity): TriageStep | undefined {
  const steps = stepsOf(qc);
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].seq < before) return steps.splice(i, 1)[0];
  }
  return undefined;
}

/** Put (what is left of) a taken step back in its place, to be tried again. */
export function returnTriage(qc: QueryClient, step: TriageStep, changes: TriageChange[]): void {
  const steps = stepsOf(qc);
  const at = steps.findIndex((s) => s.seq > step.seq);
  steps.splice(at < 0 ? steps.length : at, 0, { ...step, changes: Promise.resolve(changes) });
}
