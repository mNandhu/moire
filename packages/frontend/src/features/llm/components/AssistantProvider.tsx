import { createContext, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { useFeedbackReady, useLlmSettings, type LlmSettings } from "../lib/llmApi";

type Draft = {
  form: GenerateForm;
  setForm: Dispatch<SetStateAction<GenerateForm>>;
  layers: BoardLayer[];
};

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
  const reference = choice === undefined ? (settings?.attach_latest ? latest : undefined) : choice ?? undefined;
  return (
    <AssistantContext.Provider value={ready ? {
      ...draft, settings, latest, setLatest, attach, reference: draft.form.remix ? undefined : reference,
    } : null}>
      {children}
    </AssistantContext.Provider>
  );
}
