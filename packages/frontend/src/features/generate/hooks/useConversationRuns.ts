import { useEffect, useState } from "react";
import { batchSettled, useConversationBatches } from "../lib/generate";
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
 * and its number in the conversation, kept on the thread once given.
 *
 * Only the batches the conversation needs are loaded: those of the turns
 * shown (from turn `from`), one not numbered yet, the one holding the
 * active image and one a jump asked for (`load`). A settled batch keeps
 * its output ids on its turn (`Run.outputs`), which is all the rest need.
 * The arrays stay one per run; a batch not loaded has none. */
export function useConversationRuns(thread: Thread, visible: boolean, updateThread: (id: number, patch: ThreadPatch) => void, from = 0) {
  const placed = thread.turns.flatMap((t, at) => t.batch ? [{ run: t.batch, at }] : []);
  const runs = placed.map(p => p.run);
  // Batches a jump asked for, by thread.
  const [asked, setAsked] = useState<{ thread: number; ids: number[] }>();
  const pinned = asked?.thread === thread.id ? asked.ids : [];
  const needed = placed.map(({ run, at }) => at >= from || !run.outputs
    || (!!thread.active && run.outputs.includes(thread.active)) || pinned.includes(run.id));
  const loaded = useConversationBatches(visible ? runs.filter((_, i) => needed[i]).map(r => r.id) : []);
  let next = 0;
  const queries = runs.map((_, i) => visible && needed[i] ? loaded[next++] : undefined);
  // Only the batch the turn queued: same id, same creation time.
  const batches = queries.map((q, i) => q?.data?.created_at === runs[i].created ? q.data : undefined);
  const seeds = new Map(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => [o.image_id, r.seed] as const)) ?? []));

  // Every output counts, shown or not (hidden, not imported yet): a gap
  // where one isn't shown. A batch that's gone (or another under its id)
  // counts none; one loading, or failing for another reason, is waited for.
  // One not loaded was numbered before.
  const outputs = runs.map((run, i) => {
    if (!needed[i] && run.outputs) return run.outputs;
    const b = batches[i];
    if (b) return resultSlots(b).flatMap(s => s.kind === "image" ? [s.out.image_id] : []);
    const q = queries[i];
    return q?.data || (q?.isError && isNotFound(q.error)) ? [] : null;
  });
  // Outputs final (settled, or gone) and not kept on the turn yet.
  const keep = runs.map((run, i) => !run.outputs && !!outputs[i] && (!batches[i] || batchSettled(batches[i]!)));
  const added = visible ? newNumbers(thread.numbers, outputs, thread.top) : {};
  const numbers = { ...thread.numbers, ...added };
  const changeKey = [...Object.keys(added), ...runs.filter((_, i) => keep[i]).map(r => r.id)].join("\n");
  const id = thread.id;
  useEffect(() => {
    if (!changeKey || !visible) return;
    updateThread(id, t => {
      const more = newNumbers(t.numbers, outputs, t.top);
      const all = { ...t.numbers, ...more };
      let i = -1;
      let kept = false;
      const turns = t.turns.map(turn => {
        if (!turn.batch) return turn;
        i++;
        const ids = outputs[i];
        if (turn.batch.outputs || !keep[i] || !ids || turn.batch.id !== runs[i]?.id || ids.some(x => all[x] == null)) return turn;
        kept = true;
        return { ...turn, batch: { ...turn.batch, outputs: ids } };
      });
      return { ...(Object.keys(more).length ? { numbers: all } : {}), ...(kept ? { turns } : {}) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `outputs` is new each render; `changeKey` says when it matters
  }, [changeKey, id, updateThread, visible]);

  // An output shows once it has its number: one behind a batch still
  // loading waits with it.
  const groups: Shot[][] = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].filter(image => numbers[image._id] != null).map(image => ({ image, run: runs[i] }));
  });
  const shots = groups.flat();

  /** An output's number in the conversation (from 1). */
  const number = (shot: Shot) => numbers[shot.image._id];
  /** The output numbered `n`, if loaded. */
  const numbered = (n: number) => shots.find(s => numbers[s.image._id] === n);
  /** Loads the batch holding output `n` when it isn't: whether there is one. */
  const load = (n: number) => {
    const image = Object.keys(numbers).find(k => numbers[k] === n);
    const run = image ? runs.find(r => r.outputs?.includes(image)) : undefined;
    if (!run) return false;
    if (!pinned.includes(run.id)) setAsked({ thread: thread.id, ids: [...pinned, run.id] });
    return true;
  };
  return { runs, queries, batches, groups, shots, seeds, number, numbered, load };
}
