import { createContext, useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import {
  useFeedbackReady,
  useLlmSettings,
  type EditRequest,
  type EditResult,
  type LlmSettings,
  type WriteRequest,
  type WriteResult,
} from "../lib/llmApi";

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

/** The Describe box's last proposals for a draft, each with the request it
 * answered: kept across a Write / Edit switch and leaving Manual. */
export type Proposals = {
  write?: { sent: WriteRequest; result: WriteResult };
  edit?: { sent: EditRequest; result: EditResult };
};

/** The Describe box's proposals, kept per draft whatever the model can do.
 * `keep` changes the draft shown when it was read; `setDraft` names the
 * draft now in the form (a Conversation thread's id). */
export const ProposalsContext = createContext<{
  proposals: Proposals;
  keep: (patch: Proposals) => void;
  setDraft: (id: number) => void;
} | null>(null);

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
  useEffect(() => {
    if (!asked) return;
    attach(asked);
    // A reference is for writing a new prompt: a remix would hide it.
    setForm((f) => (f.remix ? { ...f, remix: null } : f));
    navigate(".", { replace: true, state: null });
  }, [asked, setForm, navigate]);
  const reference = choice === undefined ? (settings?.attach_latest ? latest : undefined) : choice ?? undefined;
  const { form, layers } = draft;
  const value = useMemo(
    () => (ready ? { form, setForm, layers, settings, latest, setLatest, attach, reference: form.remix ? undefined : reference } : null),
    [ready, form, setForm, layers, settings, latest, reference],
  );
  const [draftId, setDraft] = useState(0);
  const [kept, setKept] = useState<Record<number, Proposals>>({});
  const keepFor = useCallback(
    (id: number) => (patch: Proposals) => setKept((k) => ({ ...k, [id]: { ...k[id], ...patch } })),
    [],
  );
  const proposals = useMemo(
    () => ({ proposals: kept[draftId] ?? {}, keep: keepFor(draftId), setDraft }),
    [kept, draftId, keepFor],
  );
  return (
    <AssistantContext.Provider value={value}>
      <ProposalsContext.Provider value={proposals}>{children}</ProposalsContext.Provider>
    </AssistantContext.Provider>
  );
}
