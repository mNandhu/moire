import { useCallback, useEffect, useRef, useState } from "react";
import type { GenerateForm } from "../lib/generateForm";
import { browserStorage, MAX_THREADS, readThreads, saveThreads, withTurnIds, type SaveResult, type Thread } from "../components/conversationState";
import { prunedBriefs } from "../lib/brief";
import { forgetTrials } from "../lib/trialsApi";

const SAVE_DELAY = 500;

export type ThreadPatch = Partial<Thread> | ((t: Thread) => Partial<Thread>);

/** Why saving failed, or how many old conversations went to make room
 * (kept until a reload: the user may not look at once). */
export type StorageNote = "full" | "unavailable" | { dropped: number };

/** Conversation's threads, most recently used first: the first is the one
 * shown, its draft the form Generate owns (inactive threads keep their own
 * copies). Saved a moment after the last change, and at once when the page
 * hides or Conversation closes, and while hidden too (an answer arriving
 * after a switch to Manual). `storage`, why saving failed. */
export function useThreads(form: GenerateForm, visible: boolean) {
  const [threads, setThreads] = useState(() => readThreads(form));
  const thread = threads[0];
  const [storage, setStorage] = useState<StorageNote>();

  const unsaved = useRef<Thread[] | null>(null);
  const timer = useRef<number>(undefined);
  const mounted = useRef(true);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const save = unsaved.current;
    unsaved.current = null;
    if (!save) return;
    const store = browserStorage();
    const { dropped, problem }: SaveResult = store ? saveThreads(store, save) : { dropped: [], problem: "unavailable" };
    if (!mounted.current) return;
    setStorage(prev => problem ?? (dropped.length
      ? { dropped: (typeof prev === "object" ? prev.dropped : 0) + dropped.length }
      : typeof prev === "object" ? prev : undefined));
    // What didn't fit goes from memory too, as it would on a reload. Never
    // the one shown, and only once the rest were written.
    if (dropped.length) {
      void forgetTrials(save.filter(t => dropped.includes(t.id)).map(t => t.key));
      setThreads(prev => prev.filter((t, i) => i === 0 || !dropped.includes(t.id)));
    }
  }, []);
  // Hidden, the form is Manual's: the shown thread keeps the draft it had
  // when Conversation was last shown, and only thread changes are saved.
  const shownForm = visible ? form : null;
  const lastShown = useRef<GenerateForm | null>(null);
  useEffect(() => {
    if (shownForm) lastShown.current = shownForm;
    unsaved.current = [{ ...threads[0], draft: lastShown.current ?? threads[0].draft }, ...threads.slice(1)];
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY);
  }, [threads, shownForm, flush]);
  useEffect(() => { if (!visible) flush(); }, [visible, flush]);
  // Deletes of gone threads' trials that failed before: tried again.
  useEffect(() => { void forgetTrials(); }, []);
  // The threads as last rendered, for a removal to find the one going.
  const current = useRef(threads);
  useEffect(() => { current.current = threads; }, [threads]);
  useEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      mounted.current = false;
      flush();
    };
  }, [flush]);

  /** Changes thread `id` from its latest state; a turn added gets its id
   * and times it. What the model added to a brief goes with its turn (a
   * message taken back, an answer asked again). */
  const updateThread = useCallback((id: number, patch: ThreadPatch) => setThreads(prev =>
    prev.map(t => {
      if (t.id !== id) return t;
      const changed = { ...t, ...(typeof patch === "function" ? patch(t) : patch) };
      const next = prunedBriefs({ ...changed, turns: withTurnIds(changed.turns) });
      return next.turns.length > t.turns.length ? { ...next, last: Date.now() } : next;
    })), []);
  /** Puts `target` first; the one shown keeps `form` as its draft unless
   * `discard`ed (deleted, its server evidence too). */
  const switchThread = (target: Thread, discard = false) => {
    const all = [target, ...(discard ? [] : [{ ...threads[0], draft: form }]), ...threads.slice(1).filter(t => t.id !== target.id)];
    // The one discarded (deleted), and past the most kept the oldest, go
    // with their server evidence.
    const gone = [...(discard && threads[0].id !== target.id ? [threads[0]] : []), ...all.slice(MAX_THREADS)];
    if (gone.length) void forgetTrials(gone.map(t => t.key));
    setThreads(prev => [
      target, ...(discard ? [] : [{ ...prev[0], draft: form }]), ...prev.slice(1).filter(t => t.id !== target.id),
    ].slice(0, MAX_THREADS));
  };
  /** Drops a conversation that isn't the one shown, and the trials the
   * server keeps for it. */
  const removeThread = useCallback((id: number) => {
    const gone = current.current.find((t, i) => i > 0 && t.id === id);
    if (gone) void forgetTrials([gone.key]);
    setThreads(prev => prev.filter((t, i) => i === 0 || t.id !== id));
  }, []);
  return { threads, thread, updateThread, switchThread, removeThread, storage };
}
