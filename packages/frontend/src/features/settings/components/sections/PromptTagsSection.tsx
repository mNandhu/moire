import { Section } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Skeleton } from "@/components/ui/Skeleton";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";
import { SettingsPart } from "@/features/settings/components/SettingsPart";

/** Which side of the prompt `prompt:` tags come from. Part of the AI
 * settings draft, saved with the Prompts page. */
export function PromptTagsPart() {
  const { settings, setSettings } = useAiSettingsForm();
  return (
    <SettingsPart id="prompt-tags">
      <Section title="Prompt tags">
        {settings ? (
          <Checkbox
            id="prompt_positive_only"
            checked={settings.prompt_positive_only}
            onChange={(v) => setSettings({ ...settings, prompt_positive_only: v })}
            label="Positive prompt only"
            hint="Derive prompt: tags from the positive prompt only, so negative-prompt words don't pollute search."
          />
        ) : (
          <Skeleton className="h-10 w-full" />
        )}
      </Section>
    </SettingsPart>
  );
}
