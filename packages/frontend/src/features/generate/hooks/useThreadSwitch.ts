import { useEffect, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { api } from "@/lib/api";
import { byRecency, newThread, nextThreadId, threadLabel, type Thread } from "../lib/conversationState";
import { restore } from "../lib/generateDraft";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { ACTIVE_RUN_KEY, type Run } from "../lib/runs";
import type { useThreads } from "./useThreads";

/** Going from one conversation to another: opened, started, deleted here or
 * elsewhere, each with the draft it was left with. */
export function useThreadSwitch({ threads, thread, session, switchThread, removeThread, form, switchDraft, visible, busy, setOpening, setError, latest, input, left }: Pick<
  ReturnType<typeof useThreads>, "threads" | "thread" | "session" | "switchThread" | "removeThread"
> & {
  form: GenerateForm;
  switchDraft: (draft: GenerateForm) => void;
  visible: boolean;
  busy: boolean;
  /** A conversation only listed so far is on its way. */
  setOpening: (on: boolean) => void;
  setError: (error: string) => void;
  /** What shows now, for what a wait finds when it ends. */
  latest: { current: { id: number; visible: boolean } };
  input: RefObject<HTMLTextAreaElement>;
  /** The one shown was left. */
  left: () => void;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  async function switchTo(target: Thread, discard = false) {
    if (busy || target.id === thread.id) return;
    if (target.stub) {
      setOpening(true);
      const got = await session.open(target.id).finally(() => setOpening(false));
      if (latest.current.id !== thread.id || !latest.current.visible) return;
      if (!got) { setError("That conversation couldn’t be opened. Try again."); return; }
      target = got;
    }
    show(target, discard);
    input.current?.focus();
  }
  function show(target: Thread, discard: boolean) {
    switchDraft(restore(switchThread(target, discard).draft));
    setError("");
    left();
  }
  function fresh() {
    return newThread(nextThreadId(threads), {
      ...DEFAULT_FORM, workflow: form.workflow, checkpoint: form.checkpoint, width: form.width, height: form.height,
      sampling: form.sampling, count: form.count, perRequest: form.perRequest,
    });
  }
  const newConversation = () => void switchTo(fresh());
  /** The one to show when the one shown goes: the latest that is here. */
  const nextThread = () => byRecency(threads.slice(1).filter(t => !t.stub && !t.gone))[0] ?? fresh();
  // Deleted on another device, and nothing here that was only here.
  const emptied = visible && !busy && thread.gone === "empty";
  useEffect(() => {
    if (emptied) show(nextThread(), false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it goes
  }, [emptied]);
  /** Goes on with the recipe another device left this conversation with. */
  const takeElsewhere = () => switchDraft(restore(session.takeElsewhere().draft));
  useEffect(() => {
    if (visible && !busy && thread.elsewhere && session.followsDesk()) takeElsewhere();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it comes
  }, [thread.elsewhere, visible, busy]);
  async function remove(target: Thread = thread) {
    // Only a conversation with runs can have one going.
    const going = target.stub || target.runs?.length
      ? await qc.fetchQuery({ queryKey: ACTIVE_RUN_KEY, queryFn: () => api<Run | null>("/api/v1/generate/runs/active"), staleTime: 0, retry: false }).catch(() => null) : null;
    const stops = !!going && going.thread === target.key;
    const ok = await confirm({ title: `Delete "${threadLabel(target)}"?`,
      message: `${stops ? `Its ${going.kind === "sweep" ? "calibration" : "experiment"} stops. ` : ""}Its messages, comparisons and added pictures are deleted on every device. Generated images are kept.`,
      confirmLabel: "Delete", tone: "danger" });
    if (!ok) return;
    if (target.id === thread.id) void switchTo(nextThread(), true);
    else removeThread(target.id);
  }

  return { switchTo, show, newConversation, nextThread, takeElsewhere, remove };
}
