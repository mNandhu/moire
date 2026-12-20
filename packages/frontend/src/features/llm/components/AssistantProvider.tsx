import { createContext, useEffect, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { useFeedbackReady, useLlmSettings, type LlmSettings } from "../lib/llmApi";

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
  return (
    <AssistantContext.Provider value={ready ? {
      ...draft, settings, latest, setLatest, attach, reference: draft.form.remix ? undefined : reference,
    } : null}>
      {children}
    </AssistantContext.Provider>
  );
}
