import { useEffect, useState } from "react";
import { batchSettled, useConversationBatches } from "../lib/generate";
import { runOutputs, useRuns, useThreadRuns, viewable, type RunRef } from "../lib/runs";
import { idSecond } from "../lib/ids";
import { formFromBatch } from "../lib/remixForm";
import { resultSlots, shownImages } from "../lib/batches";
import type { StepItem } from "@/lib/stepList";
import { isNotFound } from "@/lib/api";
import { newNumbers, type Thread, type Turn } from "../components/conversationState";
import type { ThreadPatch } from "./useThreads";

export type Run = NonNullable<Turn["batch"]>;
/** One output of a conversation's batch, with the run that made it. */
export type Shot = { image: StepItem; run: Run };

const NO_RUNS: RunRef[] = [];

/** The batches a thread queued, live while shown: each one's outputs
 * (`groups`, in turn order; `shots`, all of them), each output's own seed,
 * and its number in the conversation, kept on the thread once given.
 *
 * Only the batches the conversation needs are loaded: those of the turns
 * shown (from turn `from`), one not numbered yet, the one holding the
 * active image and one a jump asked for (`load`). A settled batch keeps
 * its output ids on its turn (`Run.outputs`), which is all the rest need.
 * The arrays stay one per run; a batch not loaded has none.
 *
 * The server's own runs (`auto`, the thread's experiments and calibrations)
 * are no turns: their images are numbered and in `shots` like any, each with
 * its batch's recipe, but in no group, so nothing takes one for the newest
 * batch. */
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
  // More seeds show the image they are of first: its batch too.
  const originals = batches.flatMap(b => {
    const of = b?.inputs.seeds?.of;
    const run = of ? runs.find((r, i) => !needed[i] && r.outputs?.includes(of)) : undefined;
    return run ? [run.id] : [];
  });
  const missing = originals.join(",");
  useEffect(() => {
    if (missing) setAsked(a => ({ thread: thread.id, ids: [...new Set([...(a?.thread === thread.id ? a.ids : []), ...missing.split(",").map(Number)])] }));
  }, [missing, thread.id]);
  const seeds = new Map(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => [o.image_id, r.seed] as const)) ?? []));

  const { data: recovered, isPending: recovering } = useThreadRuns(thread.key, visible);
  const saved = thread.runs ?? NO_RUNS;
  const refs = [...saved, ...(recovered ?? []).filter(r => !saved.some(s => s.id === r.id)).map(r => ({
    id: r.id, at: r.created_at * 1000,
    after: thread.turns.slice().reverse().find(t => t.id != null && idSecond(t.id) <= r.created_at)?.id,
  }))].sort((a, b) => a.at - b.at);
  const autoQueries = useRuns(visible ? refs.map(r => r.id) : []);
  const auto = refs.map((ref, i) => ({ ref, run: isNotFound(autoQueries[i]?.error) ? undefined : autoQueries[i]?.data, query: autoQueries[i] }));
  // An image it started from was made before: its own turn has it.
  const made = auto.flatMap(a => a.run?.steps.flatMap(s => viewable(s) && s.batch_id != null ? [{ step: s, id: s.batch_id, seed: a.run!.seed }] : []) ?? []);
  const batchIds = [...new Set(made.map(m => m.id))];
  const madeBatches = useConversationBatches(batchIds);
  const byBatch = new Map(batchIds.map((id, i) => [id, madeBatches[i]?.data]));
  for (const { step, seed } of made) seeds.set(step.image_id, seed);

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
  /** Those of the server's runs, numbered after the turns' own. One that is
   * gone gives none; one loading is waited for. */
  const all = [...outputs, ...auto.map(a => a.run ? runOutputs(a.run) : isNotFound(a.query?.error) ? [] : null)];
  // Outputs final (settled, or gone) and not kept on the turn yet.
  const keep = runs.map((run, i) => !run.outputs && !!outputs[i] && (!batches[i] || batchSettled(batches[i]!)));
  const added = visible ? newNumbers(thread.numbers, all, thread.top) : {};
  const numbers = { ...thread.numbers, ...added };
  const changeKey = [...Object.keys(added), ...runs.filter((_, i) => keep[i]).map(r => r.id)].join("\n");
  const id = thread.id;
  useEffect(() => {
    if (!changeKey || !visible) return;
    updateThread(id, t => {
      const more = newNumbers(t.numbers, all, t.top);
      const known = { ...t.numbers, ...more };
      let i = -1;
      let kept = false;
      const turns = t.turns.map(turn => {
        if (!turn.batch) return turn;
        i++;
        const ids = outputs[i];
        if (turn.batch.outputs || !keep[i] || !ids || turn.batch.id !== runs[i]?.id || ids.some(x => known[x] == null)) return turn;
        kept = true;
        return { ...turn, batch: { ...turn.batch, outputs: ids } };
      });
      return { ...(Object.keys(more).length ? { numbers: known } : {}), ...(kept ? { turns } : {}) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `outputs` is new each render; `changeKey` says when it matters
  }, [changeKey, id, updateThread, visible]);

  // An output shows once it has its number: one behind a batch still
  // loading waits with it.
  const groups: Shot[][] = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].filter(image => numbers[image._id] != null).map(image => ({ image, run: runs[i] }));
  });
  const own = groups.flat();
  const seen = new Set(own.map(s => s.image._id));
  const autoShots = made.flatMap(({ step, id }): Shot[] => {
    const b = byBatch.get(id);
    if (!b || seen.has(step.image_id) || numbers[step.image_id] == null) return [];
    seen.add(step.image_id);
    return [{
      image: { _id: step.image_id, thumb_url: step.thumb_url, width: step.width, height: step.height },
      run: { id: b._id, created: b.created_at, recipe: formFromBatch(b.inputs, null, b.generator._id), outputs: [step.image_id] },
    }];
  });
  const shots = autoShots.length ? [...own, ...autoShots].sort((a, b) => numbers[a.image._id] - numbers[b.image._id]) : own;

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
  const unavailable = new Set(auto.flatMap(a => a.run?.steps.flatMap(s => s.image_id && !viewable(s) ? [s.image_id] : []) ?? []));
  return { runs, queries, batches, groups, shots, seeds, numbers, number, numbered, load, recovering, auto: auto.filter(a => !("dismissed" in a.ref && a.ref.dismissed)), unavailable };
}
