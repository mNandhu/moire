import { useConversationBatches } from "../lib/generate";
import { shownImages } from "../lib/batches";
import type { StepItem } from "@/lib/stepList";
import type { Turn } from "../components/conversationState";

export type Run = NonNullable<Turn["batch"]>;
/** One output of a conversation's batch, with the run that made it. */
export type Shot = { image: StepItem; run: Run };

/** The batches a thread queued, live while shown: each one's outputs
 * (`groups`, in turn order; `shots`, all of them, numbered from 1 by
 * position) and each output's own seed. */
export function useConversationRuns(turns: Turn[], visible: boolean) {
  const runs = turns.flatMap(t => t.batch ? [t.batch] : []);
  const queries = useConversationBatches(visible ? runs.map(r => r.id) : []);
  // Only the batch the turn queued: same id, same creation time.
  const batches = queries.map((q, i) => q.data?.created_at === runs[i].created ? q.data : undefined);
  const groups: Shot[][] = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].map(image => ({ image, run: runs[i] }));
  });
  const shots = groups.flat();
  const seeds = new Map(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => [o.image_id, r.seed] as const)) ?? []));
  /** An output's number in the conversation (from 1). */
  const number = (shot: Shot) => shots.indexOf(shot) + 1;
  return { runs, queries, batches, groups, shots, seeds, number };
}
