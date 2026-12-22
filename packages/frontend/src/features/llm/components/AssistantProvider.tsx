import { createContext, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { TURN_DEADLINE } from "@/features/generate/hooks/useConversationAsk";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useFeedbackReady, useLlmSettings, withCall, type LiveCall, type LlmSettings } from "../lib/llmApi";
import { EMPTY_DESK, readDesks, saveDesks, type AskKind, type Desk } from "../lib/describe";
import { llmErrorText } from "../lib/llmErrors";

type Draft = {
  form: GenerateForm;
  setForm: Dispatch<SetStateAction<GenerateForm>>;
  layers: BoardLayer[];
};

/** How Generate is told to attach a library image for the prompt assistant
 * (the viewer's Use as reference): router state, read once. */
export type ReferenceState = { reference: string };

export const AssistantContext = createContext<(Draft & {
  latest?: string;
  setLatest: (id?: string) => void;
  reference?: string;
  attach: (id: string | null | undefined) => void;
  settings?: LlmSettings;
}) | null>(null);

/** Where the prompt assistant (DescribeBox) stands for the draft in the
 * form, whatever the model can do. */
export const ProposalsContext = createContext<{
  desk: Desk;
  /** Changes the desk of the draft shown when this was read. */
  patch: (patch: Partial<Desk>) => void;
  /** Runs `job`, one at a time a draft; its answer lands on the desk it was
   * asked from. */
  ask: (kind: AskKind, job: Job) => void;
  stop: () => void;
} | null>(null);

/** Names the draft in the form (a Conversation thread's id): each has its
 * own desk. Apart from the desk, so who only names it isn't drawn again on
 * every key typed. */
export const SetDraftContext = createContext<((id: number) => void) | null>(null);

type Job = (wait: { signal: AbortSignal; onCall: (call: LiveCall) => void }) => Promise<(desk: Desk) => Partial<Desk>>;

/** Whether the assistant is folded to a line (this device). */
export const FOLDED_KEY = "moire.generate.assistantFolded";

function useDesks() {
  const [desks, setDesks] = useState(readDesks);
  useEffect(() => saveDesks(desks), [desks]);
  const [id, setId] = useState(0);
  // The draft shown, for effects that run before the next render.
  const at = useRef(0);
  const setDraft = useCallback((next: number) => {
    at.current = next;
    setId(next);
  }, []);
  const change = useCallback((id: number, fn: (desk: Desk) => Partial<Desk>) => setDesks((all) => {
    const desk = all[id] ?? EMPTY_DESK;
    return { ...all, [id]: { ...desk, ...fn(desk) } };
  }), []);
  const running = useRef(new Map<number, AbortController>());
  useEffect(() => {
    const all = running.current;
    return () => all.forEach((control) => control.abort("gone"));
  }, []);
  const ask = useCallback(async (id: number, kind: AskKind, job: Job) => {
    if (running.current.has(id)) return;
    const control = new AbortController();
    running.current.set(id, control);
    const deadline = window.setTimeout(() => control.abort("late"), TURN_DEADLINE);
    change(id, () => ({ asking: { kind, calls: [] }, error: undefined, note: undefined }));
    try {
      const land = await job({
        signal: control.signal,
        onCall: (call) => change(id, (d) => d.asking ? { asking: { ...d.asking, calls: withCall(d.asking.calls, call) } } : {}),
      });
      change(id, (d) => ({ ...land(d), asking: undefined }));
    } catch (e) {
      const why = control.signal.aborted ? control.signal.reason : null;
      const error = why === "stop" || why === "gone" ? undefined
        : why === "late" ? `No answer after ${TURN_DEADLINE / 60_000} minutes. Try again.` : llmErrorText(e);
      change(id, () => ({ asking: undefined, error }));
    } finally {
      window.clearTimeout(deadline);
      running.current.delete(id);
    }
  }, [change]);
  const desk = desks[id] ?? EMPTY_DESK;
  const value = useMemo(() => ({
    desk,
    patch: (patch: Partial<Desk>) => change(id, () => patch),
    ask: (kind: AskKind, job: Job) => void ask(id, kind, job),
    stop: () => running.current.get(id)?.abort("stop"),
  }), [desk, id, change, ask]);
  return { value, at, change, setDraft };
}

export function AssistantProvider({ children, ...draft }: Draft & { children: ReactNode }) {
  const ready = useFeedbackReady();
  const { data: settings } = useLlmSettings();
  const [latest, setLatest] = useState<string>();
  // Undefined follows Settings, null explicitly detaches, an ID pins that output.
  const [choice, attach] = useState<string | null>();
  const location = useLocation();
  const navigate = useNavigate();
  const asked = (location.state as ReferenceState | null)?.reference;
  const { setForm } = draft;
  const { value: desk, at, change, setDraft } = useDesks();
  const [, setFolded] = useLocalPref(FOLDED_KEY, false);
  useEffect(() => {
    if (!asked) return;
    attach(asked);
    // It came to be written from: the assistant opens on that.
    change(at.current, () => ({ mode: "write" }));
    setFolded(false);
    // A reference is for writing a new prompt: a remix would hide it.
    setForm((f) => (f.remix ? { ...f, remix: null } : f));
    navigate(".", { replace: true, state: null });
  }, [asked, setForm, navigate, at, change, setFolded]);
  const reference = choice === undefined ? (settings?.attach_latest ? latest : undefined) : choice ?? undefined;
  const { form, layers } = draft;
  const value = useMemo(
    () => (ready ? { form, setForm, layers, settings, latest, setLatest, attach, reference: form.remix ? undefined : reference } : null),
    [ready, form, setForm, layers, settings, latest, reference],
  );
  return (
    <AssistantContext.Provider value={value}>
      <SetDraftContext.Provider value={setDraft}>
        <ProposalsContext.Provider value={desk}>{children}</ProposalsContext.Provider>
      </SetDraftContext.Provider>
    </AssistantContext.Provider>
  );
}
