/** Scoring one image from the keyboard: what a pressed digit means, and writes
 * that land in the order they were pressed. Shared by the gallery's keys and
 * the image view. */

import type { QueryClient } from "@tanstack/react-query";
import { pendingField, setImageFields, writeImageFields } from "./feedCache";
import { fetchImage } from "./imageApi";
import { setScore } from "./imageMutations";

/** The score a digit sets: the one the image has already clears it. */
export const pressedScore = (current: number | null | undefined, digit: number): number =>
  digit === (current ?? 0) ? 0 : digit;

// The last score write of each image: the next waits for it, or a slow first
// answer could leave the earlier score on the server.
const turns = new WeakMap<QueryClient, Map<string, Promise<unknown>>>();

function inTurn(qc: QueryClient, id: string, write: () => Promise<unknown>): Promise<unknown> {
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

/** Score an image, shown at once and written in turn. On failure it goes back
 * to what the server has, and the error is rethrown. */
export async function writeScore(qc: QueryClient, id: string, score: number, docId: string = id): Promise<void> {
  try {
    await writeImageFields(qc, id, { score }, () => inTurn(qc, id, () => setScore(id, score)), docId);
  } catch (e) {
    // The value shown before may be old, or the write may have landed and
    // only its answer been lost.
    void fetchImage(id).then(
      (doc) => {
        if (pendingField(qc, id, "score") === undefined) setImageFields(qc, id, docId, { score: doc.score });
      },
      () => {},
    );
    throw e;
  }
}
