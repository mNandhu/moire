import { useCallback, useEffect, useRef, useState } from "react";
import type { GenerateForm } from "../lib/generateForm";
import { MAX_THREADS, readThreads, saveThreads, type Thread } from "../components/conversationState";

const SAVE_DELAY = 500;

export type ThreadPatch = Partial<Thread> | ((t: Thread) => Partial<Thread>);

/** Conversation's threads, most recently used first: the first is the one
 * shown, its draft the form Generate owns (inactive threads keep their own
 * copies). Saved a moment after the last change, and at once when the page
 * hides or Conversation closes. `storage`, why saving failed. */
export function useThreads(form: GenerateForm, visible: boolean) {
  const [threads, setThreads] = useState(() => readThreads(form));
  const thread = threads[0];
  const [storage, setStorage] = useState<"full" | "unavailable">();

  const unsaved = useRef<Thread[] | null>(null);
  const timer = useRef<number>(undefined);
  const mounted = useRef(true);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const save = unsaved.current;
    unsaved.current = null;
    if (!save) return;
    const { kept, problem } = saveThreads(localStorage, save);
    if (!mounted.current) return;
    setStorage(problem);
    // What no longer fits goes from memory too, as it will on a reload.
    if (kept < save.length) setThreads(prev => prev.slice(0, Math.max(kept, 1)));
  }, []);
  // Only while shown: hidden, the form is Manual's, not this thread's draft.
  useEffect(() => {
    if (!visible) return;
    unsaved.current = [{ ...threads[0], draft: form }, ...threads.slice(1)];
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY);
  }, [threads, form, visible, flush]);
  useEffect(() => { if (!visible) flush(); }, [visible, flush]);
  useEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      mounted.current = false;
      flush();
    };
  }, [flush]);

  /** Changes thread `id` from its latest state; a turn added times it. */
  const updateThread = useCallback((id: number, patch: ThreadPatch) => setThreads(prev =>
    prev.map(t => {
      if (t.id !== id) return t;
      const next = { ...t, ...(typeof patch === "function" ? patch(t) : patch) };
      return next.turns.length > t.turns.length ? { ...next, last: Date.now() } : next;
    })), []);
  /** Puts `target` first; the one shown keeps `form` as its draft unless
   * `discard`ed. */
  const switchThread = (target: Thread, discard = false) => setThreads(prev => [
    target, ...(discard ? [] : [{ ...prev[0], draft: form }]), ...prev.slice(1).filter(t => t.id !== target.id),
  ].slice(0, MAX_THREADS));
  /** Drops a conversation that isn't the one shown. */
  const removeThread = useCallback((id: number) => setThreads(prev => prev.filter((t, i) => i === 0 || t.id !== id)), []);
  return { threads, thread, updateThread, switchThread, removeThread, storage };
}
