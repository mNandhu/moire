import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useToast } from "@/components/ui/Toasts";
import { fetchAiSettings, OUTLINE_MODEL_KEY, saveAiSettings, type AISettings } from "@/features/ai/lib/ai";
import { INSIGHT_OUTLINES_KEY } from "@/features/llm/lib/outlines";
import { errorText } from "@/lib/api";

type Field = keyof AISettings;

type AiSettingsForm = {
  settings: AISettings | null;
  setSettings: React.Dispatch<React.SetStateAction<AISettings | null>>;
  /** What the server holds, to tell an edited field from a saved one. */
  saved: AISettings | null;
  /** The first read failed: the form will not fill in. */
  loadFailed: boolean;
  /** A save is on its way; another waits for it (the controls say so). */
  saving: boolean;
  /** Save the whole draft and say so. */
  save: () => void;
  /** Save only `fields` of the draft, on top of what the server holds, so a
   * page never writes another page's unsaved edits; no toast (a page saving
   * several stores says it once). Rejects when it fails, which still toasts. */
  saveFields: (fields: readonly Field[]) => Promise<unknown>;
  /** Put `fields` back to what the server holds (a page left without saving). */
  revertFields: (fields: readonly Field[]) => void;
};

const pick = (from: AISettings, fields: readonly Field[]) =>
  Object.fromEntries(fields.map((f) => [f, from[f]])) as Partial<AISettings>;

function useAiSettingsFormState(): AiSettingsForm {
  const { push } = useToast();
  const qc = useQueryClient();
  const [settings, setSettings] = useState<AISettings | null>(null);
  const [saved, setSaved] = useState<AISettings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const savedRef = useRef<AISettings | null>(null);
  savedRef.current = saved;

  // Loaded once per visit, before the form shows, so it never overwrites an
  // edit.
  useEffect(() => {
    fetchAiSettings()
      .then((s) => {
        setSettings(s);
        setSaved(s);
      })
      .catch((e) => {
        setLoadFailed(true);
        push(`Failed to load AI settings: ${errorText(e)}`, "error");
      });
  }, [push]);

  const mutation = useMutation({
    mutationFn: saveAiSettings,
    onSuccess: () => {
      // The switch, or the folder the model is in, may have changed.
      void qc.invalidateQueries({ queryKey: OUTLINE_MODEL_KEY });
      void qc.invalidateQueries({ queryKey: INSIGHT_OUTLINES_KEY });
    },
    onError: (e) => push(`Failed to save: ${errorText(e)}`, "error"),
  });

  /** Write `body`; then take the server's answer as saved, and into the draft
   * only where the draft still holds what was sent (an edit made while the
   * save was on its way stays). One write at a time, so an older answer
   * never lands over a newer one. */
  const commit = async (body: AISettings, fields?: readonly Field[]) => {
    if (mutation.isPending) throw new Error("A save is already on its way");
    const next = await mutation.mutateAsync(body);
    setSaved(next);
    setSettings((cur) => {
      if (!cur) return next;
      const out = { ...cur };
      for (const f of fields ?? (Object.keys(next) as Field[]))
        if (cur[f] === body[f]) (out as Record<Field, unknown>)[f] = next[f];
      return out;
    });
    return next;
  };

  const save = () => {
    if (!settings) return;
    commit(settings).then(
      () => push("Saved AI settings", "success"),
      () => {},
    );
  };
  const saveFields = (fields: readonly Field[]) =>
    settings && saved ? commit({ ...saved, ...pick(settings, fields) }, fields) : Promise.resolve();
  const revertFields = useCallback((fields: readonly Field[]) => {
    const base = savedRef.current;
    if (base) setSettings((cur) => (cur ? { ...cur, ...pick(base, fields) } : cur));
  }, []);

  return { settings, setSettings, saved, loadFailed, saving: mutation.isPending, save, saveFields, revertFields };
}

const AiSettingsFormContext = createContext<AiSettingsForm | null>(null);

/** One draft of the AI settings for the whole Settings page, so an unsaved
 * edit survives switching tabs. */
export function AiSettingsFormProvider({ children }: { children: ReactNode }) {
  const form = useAiSettingsFormState();
  return <AiSettingsFormContext.Provider value={form}>{children}</AiSettingsFormContext.Provider>;
}

/** The editable AI settings form a settings section reads and saves. */
export function useAiSettingsForm(): AiSettingsForm {
  const form = useContext(AiSettingsFormContext);
  if (!form) throw new Error("useAiSettingsForm needs an AiSettingsFormProvider");
  return form;
}
