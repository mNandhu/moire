import { useEffect } from "react";
import { useConversationBatches } from "../lib/generate";
import { resultSlots, shownImages } from "../lib/batches";
import type { StepItem } from "@/lib/stepList";
import { isNotFound } from "@/lib/api";
import { newNumbers, type Thread, type Turn } from "../components/conversationState";
import type { ThreadPatch } from "./useThreads";

export type Run = NonNullable<Turn["batch"]>;
/** One output of a conversation's batch, with the run that made it. */
export type Shot = { image: StepItem; run: Run };

/** The batches a thread queued, live while shown: each one's outputs
 * (`groups`, in turn order; `shots`, all of them), each output's own seed,
 * and its number in the conversation, kept on the thread once given. */
export function useConversationRuns(thread: Thread, visible: boolean, updateThread: (id: number, patch: ThreadPatch) => void) {
  const runs = thread.turns.flatMap(t => t.batch ? [t.batch] : []);
  const queries = useConversationBatches(visible ? runs.map(r => r.id) : []);
  // Only the batch the turn queued: same id, same creation time.
  const batches = queries.map((q, i) => q.data?.created_at === runs[i].created ? q.data : undefined);
  const seeds = new Map(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => [o.image_id, r.seed] as const)) ?? []));

  // Every output counts, shown or not (hidden, not imported yet): a gap
  // where one isn't shown. A batch that's gone (or another under its id)
  // counts none; one loading, or failing for another reason, is waited for.
  const outputs = runs.map((_, i) => {
    const b = batches[i];
    if (b) return resultSlots(b).flatMap(s => s.kind === "image" ? [s.out.image_id] : []);
    const q = queries[i];
    return q?.data || (q?.isError && isNotFound(q.error)) ? [] : null;
  });
  const added = visible ? newNumbers(thread.numbers, outputs) : {};
  const numbers = { ...thread.numbers, ...added };
  const addedKey = Object.keys(added).join("\n");
  const id = thread.id;
  useEffect(() => {
    if (!addedKey) return;
    updateThread(id, t => {
      const more = newNumbers(t.numbers, outputs);
      return Object.keys(more).length ? { numbers: { ...t.numbers, ...more } } : {};
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `outputs` is new each render; `addedKey` says when it matters
  }, [addedKey, id, updateThread]);

  // An output shows once it has its number: one behind a batch still
  // loading waits with it.
  const groups: Shot[][] = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].filter(image => numbers[image._id] != null).map(image => ({ image, run: runs[i] }));
  });
  const shots = groups.flat();

  /** An output's number in the conversation (from 1). */
  const number = (shot: Shot) => numbers[shot.image._id];
  /** The output numbered `n`, if shown. */
  const numbered = (n: number) => shots.find(s => numbers[s.image._id] === n);
  return { runs, queries, batches, groups, shots, seeds, number, numbered };
}
