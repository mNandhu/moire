import { useQueryClient } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/Checkbox";
import { LIKENESS_MODEL_KEY, postLikenessModel } from "@/features/ai/lib/ai";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";
import { useLikenessModel } from "@/features/ai/hooks/useLikenessModel";
import { OptionalModelPart } from "./OptionalModelPart";

/**
 * The optional model that says how alike two anime characters are: it breaks
 * a tie between two images an experiment holds against a reference. Offered
 * and switched like face detection.
 */
export function CharacterLikenessPart() {
  const qc = useQueryClient();
  const { settings, setSettings } = useAiSettingsForm();
  const { data: model } = useLikenessModel();

  return (
    <OptionalModelPart
      id="character-likeness"
      title="Character likeness"
      description="Tells which of two close images looks more like a character you want to match in an experiment. Uses a model for anime characters (about 150 MB) that runs on this computer."
      name="likeness model"
      without="Experiments go by the LLM and the tagger until then."
      status={model}
      run={async (command) => qc.setQueryData(LIKENESS_MODEL_KEY, await postLikenessModel(command))}
    >
      {settings && (
        <Checkbox
          id="character_likeness"
          checked={settings.character_likeness}
          onChange={(v) => setSettings({ ...settings, character_likeness: v })}
          label="Compare characters in experiments"
          hint="Off: experiments go by the LLM and the tagger."
        />
      )}
    </OptionalModelPart>
  );
}
