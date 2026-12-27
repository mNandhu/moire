import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Tooltip } from "@/components/ui";
import { Section } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { WorkflowFile } from "@/features/generate/components/WorkflowFile";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { CIVITAI_KEY, putCivitai, putCivitaiKey, useCivitaiOn, useCivitaiSettings } from "../lib/civitai";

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
      {on && <ApiKey />}
      {on && <WorkflowFile title="Download workflow" path="/api/v1/civitai/workflow" without="Built-in" clear="Use built-in"
        hint="ComfyUI's Export (API) file. {air}, {version_id}, {url} or {link} in it becomes the model to download, {file_name} and {folder} where it goes." />}
    </SettingsPart>
  );
}

/** The user's key, kept by Moiré's server: it never comes back here. */
function ApiKey() {
  const qc = useQueryClient();
  const { push } = useToast();
  const has = !!useCivitaiSettings()?.has_key;
  const [key, setKey] = useState("");
  const save = useMutation({
    mutationFn: putCivitaiKey,
    onSuccess: (got) => { qc.setQueryData(CIVITAI_KEY, got); setKey(""); },
    onError: (e) => push(errorText(e), "error"),
  });
  return (
    <Section title="API key">
      <form className="flex h-full flex-wrap items-center justify-end gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save.mutate(key); }}>
        <Tooltip className="min-w-0 flex-1" content="For a download workflow with {link} in it: Moiré asks CivitAI for the file's temporary link, and ComfyUI gets that, never the key.">
          <Input type="password" autoComplete="off" aria-label="CivitAI API key" value={key} placeholder={has ? "Saved" : "Not set"} onChange={(e) => setKey(e.target.value)} className="font-mono" />
        </Tooltip>
        {has && !key && <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate("")}>Remove</Button>}
        <Button size="sm" type="submit" disabled={!key.trim() || save.isPending}>Save</Button>
      </form>
    </Section>
  );
}
