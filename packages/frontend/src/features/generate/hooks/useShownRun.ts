import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Thread } from "../lib/conversationState";
import { runAt } from "../lib/runs";
import type { useConversationRuns } from "./useConversationRuns";

/** The run scrolled to and outlined a moment: one just started, or the one
 * the address asks for (`?run=`, with `thread` where it is another's). */
export function useShownRun({ visible, busy, threads, thread, auto, recovering, from, showFrom, switchTo }: {
  visible: boolean;
  busy: boolean;
  threads: Thread[];
  thread: Thread;
  /** The first turn shown, and showing from an earlier one. */
  from: number;
  showFrom: (at: number) => void;
  switchTo: (target: Thread) => Promise<void>;
} & Pick<ReturnType<typeof useConversationRuns>, "auto" | "recovering">) {
  const { turns } = thread;
  const [shownRun, setShownRun] = useState<string>();
  // ?run=: a notice, or another place, asked for it.
  const [params, setParams] = useSearchParams();
  const askedRun = visible ? params.get("run") : null;
  const askedThread = params.get("thread");
  const askedRef = auto.find(a => a.ref.id === askedRun)?.ref;
  const askedAt = askedRef ? runAt(askedRef, turns) : undefined;
  useEffect(() => {
    if (!askedRun || busy) return;
    const target = askedThread ? threads.find(t => t.key === askedThread) : thread;
    // Not listed yet: the threads are still on their way.
    if (!target) return;
    if (target.id !== thread.id) { void switchTo(target); return; }
    if (recovering && askedAt == null) return;
    if (askedAt != null && askedAt < from) showFrom(Math.max(0, askedAt));
    setShownRun(askedRun);
    setParams(p => { p.delete("run"); p.delete("thread"); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it is asked, and once its thread is here
  }, [askedRun, askedThread, thread.id, threads.length, busy, askedAt, recovering]);
  const runHere = !!shownRun && !!auto.find(a => a.ref.id === shownRun)?.run;
  useEffect(() => {
    if (!shownRun || !runHere) return;
    const el = document.getElementById(`run-${shownRun}`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el?.focus({ preventScroll: true });
    const t = window.setTimeout(() => setShownRun(undefined), 1600);
    return () => window.clearTimeout(t);
  }, [shownRun, runHere]);

  return { shownRun, setShownRun };
}
