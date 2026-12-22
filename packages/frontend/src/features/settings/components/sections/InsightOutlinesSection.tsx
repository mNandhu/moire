import { useQueryClient } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/Checkbox";
import { OUTLINE_MODEL_KEY, postOutlineModel } from "@/features/ai/lib/ai";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";
import { useOutlineModel } from "@/features/ai/hooks/useOutlineModel";
import { OptionalModelPart } from "./OptionalModelPart";

/**
 * The optional model that finds the outline of what an AI insight points at,
 * so it lifts off the picture. Offered and switched like face detection; open
 * insights pick it up when the download ends (useRefreshOnFinish).
 */
export function InsightOutlinesPart() {
  const qc = useQueryClient();
  const { settings, setSettings } = useAiSettingsForm();
  const { data: model } = useOutlineModel();

  return (
    <OptionalModelPart
      id="insight-outlines"
      title="Insight outlines"
      description="Lifts what an AI insight points at off the picture, along its real outline. Uses a small model (about 45 MB) that runs on this computer."
      name="outline model"
      without="Insights light up a soft window until then."
      status={model}
      run={async (command) => qc.setQueryData(OUTLINE_MODEL_KEY, await postOutlineModel(command))}
    >
      {settings && (
        <Checkbox
          id="insight_outlines"
          checked={settings.insight_outlines}
          onChange={(v) => setSettings({ ...settings, insight_outlines: v })}
          label="Lift insights off the picture"
          hint="Off: insights light up a soft window."
        />
      )}
    </OptionalModelPart>
  );
}
