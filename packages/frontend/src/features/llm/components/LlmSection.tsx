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
      <Section title="Generate">
        {settings && ([
          ["check_generated", "Analyze the last image of each completed request"],
          ["check_all", "Analyze every image in multi-image requests"],
          ["show_insights", "Show insights beneath generated images"],
          ["suggest_fixes", "Offer prompt corrections in insights"],
          ["attach_latest", "Include the latest output in assistant requests by default"],
        ] as const).map(([key, label]) => (
          <Checkbox key={key} id={`llm_${key}`} checked={settings[key]} label={label}
            disabled={!vision || save.isPending || (key === "check_all" && !settings.check_generated)
              || (key === "suggest_fixes" && !settings.show_insights)}
            onChange={(v) => save.mutate({ ...settings, [key]: v })} />
        ))}
        <p className="text-xs text-muted">Analysis and attachments send a thumbnail and prompt to your configured model.</p>
      </Section>
    </div>
  );
}
