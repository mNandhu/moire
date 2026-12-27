import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Section } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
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
    </SettingsPart>
  );
}
