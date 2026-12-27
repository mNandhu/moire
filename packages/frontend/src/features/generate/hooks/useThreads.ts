import { llmKeys } from "@/features/llm/lib/llmKeys";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GenerateForm } from "../lib/generateForm";
import type { Thread } from "../lib/conversationState";
import { ThreadSession } from "../lib/threadSession";
import { fetchThreads } from "../lib/threadsApi";

export type { ThreadPatch } from "../lib/threadSession";

/** How often the server's list is read while Conversation shows. */
const LIST_EVERY = 5000;

/** Whether `a` and `b` differ in the message being typed at most. */
function sameButText(a: Thread, b: Thread) {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Thread)[]);
  return [...keys].every(k => k === "text" || a[k] === b[k]);
}

/** The message being typed in the thread shown. Apart from `useThreads`, so
 * that a key pressed draws the message box and nothing else. */
export function useThreadText(session: ThreadSession) {
  const [text, setText] = useState(session.shownText);
  useEffect(() => {
    const read = () => setText(session.shownText());
    read();
    return session.subscribe(read);
  }, [session]);
  return text;
}

/** Conversation's threads, the one shown first, its draft the form Generate
 * owns (the others keep their own copies). Saved in the browser and on the
 * server a moment after the last change, and at once when the page hides or
 * Conversation closes, and while hidden too (an answer arriving after a
 * switch to Manual). What other devices add comes in while it shows.
 *
 * Typing alone draws nothing here, so a thread's `text` can be behind: read
 * it from `session.shownText()`, or in an update. */
export function useThreads(form: GenerateForm, visible: boolean, secret: boolean) {
  const [session] = useState(() => new ThreadSession(form));
  // Layout effects throughout: the view is a child (`ConversationView`), and
  // its own effects must find the session as this render left it.
  // Plain state, not useSyncExternalStore: that renders ahead of the state
  // set beside a thread's change, and an effect would run on half of it.
  const [{ threads, storage }, setSnapshot] = useState(session.getSnapshot);
  useLayoutEffect(() => {
    const read = () => setSnapshot(was => {
      const now = session.getSnapshot();
      return was.storage === now.storage && was.threads.length === now.threads.length && was.threads.every((t, i) => sameButText(t, now.threads[i])) ? was : now;
    });
    read();
    return session.subscribe(read);
  }, [session]);
  // Hidden, the form is Manual's: the shown thread keeps the draft it had
  // when Conversation was last shown, and only thread changes are saved.
  useLayoutEffect(() => { if (visible) session.setForm(form); }, [session, form, visible]);
  useLayoutEffect(() => { if (!visible) session.leave(); }, [session, visible]);
  useLayoutEffect(() => { session.start(); return () => session.stop(); }, [session]);
  // The draft is stored with whose it is as either changes, and again as the
  // tab is left when another tab stored its own since.
  const key = threads[0].key;
  useLayoutEffect(() => { session.holdDraft(form, secret); }, [session, form, secret, key]);
  const latest = useRef({ form, secret });
  useLayoutEffect(() => { latest.current = { form, secret }; });
  useLayoutEffect(() => {
    const leave = () => session.leaveDraft(latest.current.form, latest.current.secret);
    const hidden = () => { if (document.visibilityState === "hidden") leave(); };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      leave();
    };
  }, [session]);
  const list = useQuery({
    queryKey: llmKeys.conversations, queryFn: fetchThreads, enabled: visible,
    refetchInterval: LIST_EVERY, refetchOnWindowFocus: "always", staleTime: 0, retry: false,
  });
  // Each answer, the same list again too: what failed to send is tried then.
  useLayoutEffect(() => { if (list.data) session.rows(list.data); }, [session, list.data, list.dataUpdatedAt]);
  const switchThread = useCallback((target: Thread, discard = false) => session.switchTo(target, discard), [session]);
  return { threads, thread: threads[0], storage, session, updateThread: session.update, switchThread, removeThread: session.remove };
}
