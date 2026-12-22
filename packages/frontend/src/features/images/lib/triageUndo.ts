/** Taking back the last score or quarantine made by hand (triageHistory). */

import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { runBulk } from "./bulk";
import { IMAGE_DOC_PREFIX } from "./imageApi";
import { returnTriage, takeTriage, type TriageChange, type TriageKind } from "./triageHistory";
import { putTriage, sendTriage } from "./triageImage";

export type TriageUndone = {
  kind: TriageKind;
  /** Put back as they were. */
  undone: TriageChange[];
  /** Left alone: changed again since by other means, or gone. */
  skipped: TriageChange[];
  /** Not written; the step stays, to be tried again. */
  failed: TriageChange[];
  error?: unknown;
};

const leftAlone = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status === 404);

const running = new WeakMap<QueryClient, Promise<unknown>>();

/**
 * Undo the newest step, all its images: each goes back to exactly what it
 * was, unless something else has changed it since (the server refuses the
 * write then). Which step is settled at the press; presses are carried out
 * one after the other. Null with nothing to undo.
 */
export function undoTriage(qc: QueryClient): Promise<TriageUndone | null> {
  const newest = takeTriage(qc);
  if (!newest) return Promise.resolve(null);
  const run = (running.get(qc) ?? Promise.resolve()).then(async () => {
    let step: typeof newest | undefined = newest;
    let changes = await step.changes;
    // One that came to nothing (its write failed) is no step.
    while (!changes.length) {
      step = takeTriage(qc, step.seq);
      if (!step) return null;
      changes = await step.changes;
    }
    return undoStep(qc, step.kind, changes, (left) => returnTriage(qc, step!, left));
  });
  running.set(qc, run.catch(() => {}));
  return run;
}

async function undoStep(
  qc: QueryClient,
  kind: TriageKind,
  changes: TriageChange[],
  giveBack: (left: TriageChange[]) => void,
): Promise<TriageUndone> {
  const byId = new Map(changes.map((c) => [c.id, c]));
  // One image shows at once. Patching the caches per image is too much for
  // many: they are read again after.
  const put = changes.length === 1 ? putTriage : sendTriage;
  const res = await runBulk([...byId.keys()], (id) => {
    const c = byId.get(id)!;
    return put(qc, kind, id, c.from, { docId: c.docId, expected: c.to });
  });
  if (changes.length > 1) {
    const docs = new Set(changes.map((c) => c.docId));
    void qc.invalidateQueries({ queryKey: IMAGE_DOC_PREFIX, predicate: (q) => docs.has(q.queryKey[1] as string) });
  }
  const of = (ids: { id: string }[]) => ids.map((x) => byId.get(x.id)!);
  const failures = res.failed.filter((f) => !leftAlone(f.error));
  const failed = of(failures);
  if (failed.length) giveBack(failed);
  return {
    kind,
    undone: res.ok.map((id) => byId.get(id)!),
    skipped: of(res.failed.filter((f) => leftAlone(f.error))),
    failed,
    error: failures[0]?.error,
  };
}

/** An image's file name, off its id (`{library}:{relative path}`). */
export const imageName = (id: string) => id.slice(id.indexOf(":") + 1).split(/[\\/]/).pop() ?? id;

/** What an undo did, in the words of its toast. */
export function undoneText({ kind, undone, skipped }: Pick<TriageUndone, "kind" | "undone" | "skipped">): string {
  const what = (list: TriageChange[]) =>
    list.length === 1 ? imageName(list[0].id) : `${list.length.toLocaleString()} images`;
  if (!undone.length) return `Not undone: ${what(skipped)} changed since`;
  const { from } = undone[0];
  const back =
    kind === "score" ? (from ? `back to score ${from}` : "back to no score") : from ? "back in quarantine" : "out of quarantine";
  const rest = skipped.length ? `, ${skipped.length.toLocaleString()} changed since` : "";
  return `Undone: ${what(undone)} ${back}${rest}`;
}
