import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemory } from "@/features/llm/lib/memoryApi";
import type { Thread } from "../components/conversationState";
import type { ThreadPatch } from "./useThreads";
import { judged, judgmentOf, sendable, type CompareCard, type Judgment } from "../lib/compare";
import { validKey, withComparison, withoutComparison, type Comparison } from "../lib/trials";
import { clearComparisonKept, comparisonOf, fetchThreadTrials, sendComparison } from "../lib/trialsApi";

const pairKey = (c: { branch: number; first: string; second: string }) => [c.branch, ...[c.first, c.second].sort()].join("\n");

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
 * it again under the same id. Also the thread's kept trials and their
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
    queryKey: ["llm", "trials", key],
    queryFn: () => fetchThreadTrials(key!),
    enabled: history && !!key,
    staleTime: 30_000,
  });

  const mark = (set: typeof setSending, id: string, on: boolean) =>
    set(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });

  function send(c: Comparison) {
    const owner = thread;
    const pair = pairKey(c);
    wanted.current.set(pair, c.id);
    mark(setSending, c.id, true);
    mark(setFailed, c.id, false);
    const run = async () => {
      // Replaced by a newer edit while waiting its turn (that one goes
      // instead), or cleared.
      if (wanted.current.get(pair) !== c.id) { mark(setSending, c.id, false); return; }
      try {
        const done = await sendComparison(owner, c, updateThread);
        if (done.stored) void qc.invalidateQueries({ queryKey: ["llm", "trials", validKey(owner.key)] });
      } catch {
        mark(setFailed, c.id, true);
      } finally {
        mark(setSending, c.id, false);
      }
    };
    const next = (chains.current.get(pair) ?? Promise.resolve()).then(run);
    chains.current.set(pair, next);
  }

  /** The card's judgment now set to `j`; empty, it is cleared: off the
   * thread, and what the server kept of it taken back once any send
   * already on its way for the pair has landed. */
  function judge(card: CompareCard, j: Judgment) {
    if (!j.preference && !j.effect) {
      const pair = pairKey(card);
      wanted.current.delete(pair);
      updateThread(thread.id, t => ({ comparisons: withoutComparison(t.comparisons, card) }));
      if (history && key) {
        const clear = async () => {
          // Judged again meanwhile: that judgment stands.
          if (wanted.current.has(pair)) return;
          try {
            await clearComparisonKept(key, card.first, card.second);
            void qc.invalidateQueries({ queryKey: ["llm", "trials", key] });
          } catch { /* Kept on the server; the thread no longer sends it. */ }
        };
        chains.current.set(pair, (chains.current.get(pair) ?? Promise.resolve()).then(clear));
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
    const kept: Comparison = same
      ? { ...c, evidence: was.evidence, ...(was.checkpoint ? { checkpoint: was.checkpoint } : {}), ...(was.workflow ? { workflow: was.workflow } : {}) }
      : c;
    updateThread(thread.id, t => ({ comparisons: withComparison(t.comparisons, kept) }));
    send(kept);
  }

  /** Send the card's kept judgment again, under its own id. */
  function retry(card: CompareCard) {
    const c = judged(thread.comparisons, card);
    if (c) send(c);
  }

  function state(card: CompareCard): CardState {
    const comparison = judged(thread.comparisons, card);
    const unsent = !!comparison && !sending.has(comparison.id) && (failed.has(comparison.id) || comparison.stored === undefined);
    return { judgment: judgmentOf(comparison, card), comparison, unsent };
  }

  return { judge, retry, state, kept: history ? kept.data : undefined };
}
