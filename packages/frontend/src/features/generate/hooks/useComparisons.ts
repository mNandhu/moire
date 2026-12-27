import { llmKeys } from "@/features/llm/lib/llmKeys";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemory } from "@/features/llm/lib/memoryApi";
import type { Thread } from "../lib/conversationState";
import type { ThreadPatch } from "./useThreads";
import { judged, judgmentOf, sendable, type CompareCard, type Judgment } from "../lib/compare";
import { mayBeHeld, validKey, withComparison, withoutComparison, type Comparison } from "../lib/trials";
import { clearComparisonKept, comparisonOf, fetchThreadTrials, pendingClears, sameClear, sendComparison, type PairClear } from "../lib/trialsApi";

const pairKey = (thread: string | undefined, c: { branch: number; first: string; second: string }) => [thread, c.branch, ...[c.first, c.second].sort()].join("\n");

const eventIds = (c: Comparison | undefined) => c && mayBeHeld(c) ? [...(c.heldIds ?? []), c.id] : [];

export type CardState = {
  judgment: Judgment;
  comparison?: Comparison;
  /** The last send failed (or never finished, before a reload): Retry
   * sends it again under its own id. */
  unsent: boolean;
};

/** The compare cards' judgments: each edit kept on the thread at once and
 * sent whole under a new event id, one send at a time per pair (the
 * server keeps the latest to arrive), and one already replaced by a newer
 * edit skipped. A failed send stays on the thread for Retry, which sends
 * it again under the same id. What the server kept of a judgment since
 * cleared, or replaced by one it doesn't keep, is deleted there, and a
 * delete that fails is tried again with the next one and on the next load.
 * Also the thread's kept trials and their
 * observations, read while trial history is on. */
export function useComparisons(thread: Thread, updateThread: (id: number, patch: ThreadPatch) => void, privateTurn: boolean) {
  const chains = useRef(new Map<string, Promise<unknown>>());
  /** The event each pair should end on: one replaced before its turn is skipped. */
  const wanted = useRef(new Map<string, string>());
  const [sending, setSending] = useState<Set<string>>(() => new Set());
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const qc = useQueryClient();
  const history = !!useMemory().data?.settings?.trial_history;
  const key = validKey(thread.key);
  const kept = useQuery({
    queryKey: llmKeys.trials(key),
    queryFn: () => fetchThreadTrials(key!),
    enabled: history && !!key,
    staleTime: 30_000,
  });

  const mark = (set: typeof setSending, id: string, on: boolean) =>
    set(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });

  /** `run` once what is already on its way for the pair has landed. */
  function chain(pair: string, run: () => Promise<void>) {
    chains.current.set(pair, (chains.current.get(pair) ?? Promise.resolve()).then(run));
  }
  const refresh = (of: string) => void qc.invalidateQueries({ queryKey: llmKeys.trials(of) });
  /** Tries the clears that failed before again, each in its pair's turn
   * and only while still to do: a judgment kept since then stands. */
  const retryClears = () => pendingClears().forEach(c => chain(pairKey(c.thread, c), async () => {
    const due = pendingClears().some(x => sameClear(x, c));
    if (due && await clearComparisonKept(c)) refresh(c.thread);
  }));
  const retryRef = useRef(retryClears);
  useEffect(() => retryRef.current(), []);

  function send(c: Comparison) {
    const owner = thread;
    const at = validKey(owner.key);
    const pair = pairKey(at, c);
    const clear = at ? { thread: at, first: c.first, second: c.second, branch: c.branch, ids: eventIds(c) } satisfies PairClear : undefined;
    const change = (fn: (x: Comparison) => Partial<Comparison>) => updateThread(owner.id, t => ({
      comparisons: t.comparisons?.map(x => x.id === c.id ? { ...x, ...fn(x) } : x),
    }));
    /** Those in `ids` were taken back: one another device added since wasn't. */
    const cleared = (ids: string[]) => change(x => {
      const left = x.heldIds?.filter(id => !ids.includes(id));
      return left?.length ? { heldIds: left } : { held: undefined, heldIds: undefined };
    });
    wanted.current.set(pair, c.id);
    mark(setSending, c.id, true);
    mark(setFailed, c.id, false);
    const run = async () => {
      // Replaced by a newer edit while waiting its turn (that one goes
      // instead), or cleared.
      if (wanted.current.get(pair) !== c.id) { mark(setSending, c.id, false); return; }
      let stored = false;
      try {
        stored = !!(await sendComparison(owner, c, updateThread)).stored;
      } catch {
        mark(setFailed, c.id, true);
        // It may have arrived all the same, unless it is never kept.
        if (!c.private) { change(() => ({ held: true })); return; }
      } finally {
        mark(setSending, c.id, false);
      }
      if (!clear) return;
      if (!stored) {
        // A retry may succeed with history now off after an earlier send was stored.
        if (!c.held) return;
        if (await clearComparisonKept(clear)) cleared(clear.ids);
      }
      refresh(clear.thread);
    };
    chain(pair, run);
  }

  /** The card's judgment now set to `j`; empty, it is cleared: off the
   * thread, and what the server kept of it taken back once any send
   * already on its way for the pair has landed. */
  function judge(card: CompareCard, j: Judgment) {
    if (!j.preference && !j.effect) {
      const pair = pairKey(key, card);
      const was = judged(thread.comparisons, card);
      wanted.current.delete(pair);
      updateThread(thread.id, t => ({ comparisons: withoutComparison(t.comparisons, card) }));
      // Whatever history says now: it may have been on when it was sent.
      if (key && mayBeHeld(was)) {
        const clear = { thread: key, first: card.first, second: card.second, branch: card.branch, ids: eventIds(was) };
        chain(pair, async () => { if (await clearComparisonKept(clear)) refresh(key); });
        retryClears();
      }
      return;
    }
    if (!sendable(j)) return;
    const was = judged(thread.comparisons, card);
    const c = comparisonOf({
      thread, branch: card.branch, first: card.first, second: card.second, ...j,
      private: privateTurn || !!was?.private,
    });
    // Until the server answers, the last assessment of the same trial
    // stands: its caveats don't flicker, and a send that fails keeps them.
    const same = was?.evidence && was.batch === c.batch && was.created === c.created;
    const ids = eventIds(was);
    const next: Comparison = ids.length ? { ...c, held: true, heldIds: ids } : c;
    const kept: Comparison = same
      ? { ...next, evidence: was.evidence, ...(was.checkpoint ? { checkpoint: was.checkpoint } : {}), ...(was.workflow ? { workflow: was.workflow } : {}) }
      : next;
    updateThread(thread.id, t => {
      // With what another device's judgment added to the one it replaces.
      const all = [...new Set([...ids, ...eventIds(judged(t.comparisons, card))])].filter(id => id !== kept.id);
      return { comparisons: withComparison(t.comparisons, all.length ? { ...kept, held: true, heldIds: all } : kept) };
    });
    send(kept);
  }

  /** Send the card's kept judgment again, under its own id. */
  function retry(card: CompareCard) {
    const c = judged(thread.comparisons, card);
    // Sent before with no answer back: it may have arrived.
    if (c) send(mayBeHeld(c) ? { ...c, held: true } : c);
  }

  function state(card: CompareCard): CardState {
    const comparison = judged(thread.comparisons, card);
    const unsent = !!comparison && !sending.has(comparison.id) && (failed.has(comparison.id) || comparison.stored === undefined);
    return { judgment: judgmentOf(comparison, card), comparison, unsent };
  }

  return { judge, retry, state, kept: history ? kept.data : undefined };
}
