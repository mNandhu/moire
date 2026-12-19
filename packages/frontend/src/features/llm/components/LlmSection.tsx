import { Section } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { useLlmSettings, useLlmStatus, useSaveLlmSettings } from "../lib/llmApi";

/** Settings: the LLM Moiré talks to, and what it does on its own. */
export function LlmSection() {
  const { data: status } = useLlmStatus();
  const { data: settings } = useLlmSettings();
  const save = useSaveLlmSettings();
  const vision = !!status?.configured && status.ok && status.vision;
  return (
    <div className="space-y-4">
      <Section title="Model">
        {!status ? (
          <div className="text-sm text-faint">Loading…</div>
        ) : !status.configured ? (
          <div className="text-sm text-muted">Not set up</div>
        ) : !status.ok ? (
          <div className="text-sm text-red-300">{status.error}</div>
        ) : (
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate text-neutral-100">{status.model}</span>
            <span className={vision ? "text-emerald-300" : "text-muted"}>{vision ? "Sees images" : "Text only"}</span>
          </div>
        )}
      </Section>
      <Section title="Feedback">
        {settings && (
          <Checkbox
            id="llm_check_generated"
            checked={settings.check_generated}
            disabled={!vision || save.isPending}
            onChange={(v) => save.mutate({ ...settings, check_generated: v })}
            label="Check images from Generate as they arrive"
          />
        )}
      </Section>
    </div>
  );
}
