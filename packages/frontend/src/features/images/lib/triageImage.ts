/** Scoring and quarantining one image by hand: what a pressed digit means,
 * writes that land in the order they were made, and each a step Ctrl+Z takes
 * back (triageHistory). Shared by the gallery's keys and the image view. */

import type { QueryClient } from "@tanstack/react-query";
import { RUN_VIEWS_KEY } from "@/features/generate/lib/generateKeys";
import { pendingField, setImageFields, writeImageFields } from "./feedCache";
import { fetchImage } from "./imageApi";
import { setQuarantine, setScore } from "./imageMutations";
import { recordTriage, type TriageChange, type TriageKind } from "./triageHistory";

/** The score a digit sets: the one the image has already clears it. */
export const pressedScore = (current: number | null | undefined, digit: number): number =>
  digit === (current ?? 0) ? 0 : digit;

// The last write of each image: the next waits for it, or a slow first
// answer could leave the earlier value on the server.
const turns = new WeakMap<QueryClient, Map<string, Promise<unknown>>>();

function inTurn<T>(qc: QueryClient, id: string, write: () => Promise<T>): Promise<T> {
  let of = turns.get(qc);
  if (!of) turns.set(qc, (of = new Map()));
  const run = (of.get(id) ?? Promise.resolve()).then(write);
  const settled = run.catch(() => {});
  of.set(id, settled);
  void settled.then(() => {
    if (of.get(id) === settled) of.delete(id);
  });
  return run;
}

/** Send one value in the image's turn, with nothing shown or recorded.
 * `expected`: only over that value, else the write is refused (a 409). */
export async function sendTriage(
  qc: QueryClient,
  kind: TriageKind,
  id: string,
  to: number,
  { docId = id, expected }: { docId?: string; expected?: number } = {},
): Promise<TriageChange> {
  const { previous } = await inTurn<{ previous: number | boolean }>(qc, id, () =>
    kind === "score"
      ? setScore(id, to, expected)
      : setQuarantine(id, !!to, expected === undefined ? undefined : !!expected),
  );
  return { id, docId, from: Number(previous), to };
}

/** `sendTriage`, shown at once everywhere the image is cached. On failure it
 * goes back to what the server has, and the error is rethrown. */
export async function putTriage(
  qc: QueryClient,
  kind: TriageKind,
  id: string,
  to: number,
  opts: { docId?: string; expected?: number } = {},
): Promise<TriageChange> {
  const docId = opts.docId ?? id;
  const field = kind === "score" ? "score" : "quarantined";
  let change: TriageChange | undefined;
  try {
    await writeImageFields(
      qc,
      id,
      kind === "score" ? { score: to } : { quarantined: !!to },
      async () => {
        change = await sendTriage(qc, kind, id, to, opts);
      },
      docId,
    );
  } catch (e) {
    // The value shown before may be old, or the write may have landed and
    // only its answer been lost.
    void fetchImage(id).then(
      (doc) => {
        if (pendingField(qc, id, field) === undefined) setImageFields(qc, id, docId, { [field]: doc[field] });
      },
      () => {},
    );
    throw e;
  }
  if (kind === "quarantine") void qc.invalidateQueries({ queryKey: RUN_VIEWS_KEY });
  return change!;
}

/** Press `digit` on an image showing `shown`: scores it, or clears the score
 * it has. Returns the score set, and the write. */
export function pressScore(
  qc: QueryClient,
  id: string,
  shown: number | null | undefined,
  digit: number,
  docId: string = id,
): { score: number; done: Promise<void> } {
  // A press before the last one shows still counts from it.
  const score = pressedScore(pendingField(qc, id, "score") ?? shown, digit);
  return { score, done: writeScore(qc, id, score, docId) };
}

/** Score an image, as a step of its own (see putTriage). */
export function writeScore(qc: QueryClient, id: string, score: number, docId: string = id): Promise<void> {
  return recordTriage(qc, "score", async () => [await putTriage(qc, "score", id, score, { docId })]);
}

/** Quarantine an image that isn't, or restore one that is, as a step of its
 * own. Returns which, and the write. */
export function toggleQuarantine(
  qc: QueryClient,
  id: string,
  shown: boolean | null | undefined,
  docId: string = id,
): { quarantined: boolean; done: Promise<void> } {
  const quarantined = !(pendingField(qc, id, "quarantined") ?? shown);
  return {
    quarantined,
    done: recordTriage(qc, "quarantine", async () => [await putTriage(qc, "quarantine", id, Number(quarantined), { docId })]),
  };
}
