import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Section } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { WorkflowFile } from "@/features/generate/components/WorkflowFile";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { CIVITAI_KEY, putCivitai, useCivitaiOn } from "../lib/civitai";

/** The one switch for CivitAI. */
export function CivitaiPart() {
  const qc = useQueryClient();
  const { push } = useToast();
  const on = useCivitaiOn();
  const [busy, setBusy] = useState(false);
  const change = async (to: boolean) => {
    setBusy(true);
    try {
      qc.setQueryData(CIVITAI_KEY, await putCivitai(to));
      void qc.invalidateQueries({ queryKey: ["civitai", "links"] });
    } catch (e) {
      push(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsPart id="civitai">
      <Section title="Browse CivitAI in Models">
        <div className="flex h-full items-center justify-end">
          <Switch on={!!on} disabled={on === undefined || busy} onChange={(v) => void change(v)} aria-label="Browse CivitAI in Models" />
        </div>
      </Section>
      {on && <WorkflowFile title="Download workflow" path="/api/v1/civitai/workflow" without="Built-in" clear="Use built-in"
        hint="ComfyUI's Export (API) file. {air}, {version_id} or {url} in it becomes the model to download, {file_name} and {folder} where it goes." />}
    </SettingsPart>
  );
}
