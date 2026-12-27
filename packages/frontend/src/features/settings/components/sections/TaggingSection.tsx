import { Section } from "@/components/ui/Card";
import { ModelSection } from "./ModelSection";
import { FaceDetectionPart } from "./FaceDetectionSection";
import { CharacterLikenessPart } from "./CharacterLikenessSection";
import { InsightOutlinesPart } from "./InsightOutlinesSection";
import { AiControllerProvider } from "@/features/ai/hooks/useAiController";
import { SaveBar } from "@/features/settings/components/SaveBar";
import { Input, Field } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { useAiController } from "@/features/ai/hooks/useAiController";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";

/** Save changes: off while the model card is busy (a load would read the
 * settings being replaced). */
function SaveButton() {
  const { settings, saved, saving, save } = useAiSettingsForm();
  const { running, isModelLoading } = useAiController();
  const dirty = !!settings && !!saved && JSON.stringify(settings) !== JSON.stringify(saved);
  return <SaveBar dirty={dirty && !running && !isModelLoading} saving={saving} onSave={save} />;
}

export function TaggingSection() {
  return (
    <AiControllerProvider>
      <TaggingForm />
    </AiControllerProvider>
  );
}

function TaggingForm() {
  const { settings, setSettings } = useAiSettingsForm();

  return (
    <div className="space-y-5">
      {settings ? (
        <>
          <Section title="New images">
            <Checkbox
              id="ai_auto_tag"
              checked={settings.auto_tag}
              onChange={(v) => setSettings({ ...settings, auto_tag: v })}
              label="Auto-tag new images"
            />
          </Section>

          <Section
            title="Thresholds"
            description="Minimum confidence for a tag to be kept, and a cap per image."
          >
            <div className="space-y-4">
            {/* Four short numbers: one row of compact fields, not four
                half-page-wide inputs holding "0.35". */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
              <Field label="General threshold" htmlFor="ai_general_thresh">
                <Input
                  id="ai_general_thresh"
                  type="number"
                  step="0.01"
                  value={settings.general_thresh}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      general_thresh: Number(e.target.value),
                    })
                  }
                />
              </Field>
              <Field label="Character threshold" htmlFor="ai_character_thresh">
                <Input
                  id="ai_character_thresh"
                  type="number"
                  step="0.01"
                  value={settings.character_thresh}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      character_thresh: Number(e.target.value),
                    })
                  }
                />
              </Field>
              <Field label="Max general tags" htmlFor="ai_max_general">
                <Input
                  id="ai_max_general"
                  type="number"
                  min={0}
                  value={settings.max_general}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      max_general: Number(e.target.value),
                    })
                  }
                />
              </Field>
              <Field label="Max character tags" htmlFor="ai_max_character">
                <Input
                  id="ai_max_character"
                  type="number"
                  min={0}
                  value={settings.max_character}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      max_character: Number(e.target.value),
                    })
                  }
                />
              </Field>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3 pt-1">
              <Checkbox
                id="general_mcut"
                checked={settings.general_mcut}
                onChange={(v) => setSettings({ ...settings, general_mcut: v })}
                label="Auto threshold for general tags (MCut)"
                hint="Cut at the biggest drop between sorted tag scores instead of a fixed value."
              />
              <Checkbox
                id="character_mcut"
                checked={settings.character_mcut}
                onChange={(v) =>
                  setSettings({ ...settings, character_mcut: v })
                }
                label="Auto threshold for character tags (MCut)"
                hint="The same, applied to character tags."
              />
            </div>
            </div>
          </Section>

          <Section title="Model">
            <div className="space-y-5">
            <ModelSection />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3 pt-4 border-t border-line">
              <Field
                label="Model (Hugging Face repo)"
                htmlFor="ai_model_repo"
                hint={
                  <a
                    href="https://huggingface.co/SmilingWolf/models"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-neutral-300 underline underline-offset-2"
                  >
                    Browse available models ↗
                  </a>
                }
              >
                <Input
                  id="ai_model_repo"
                  value={settings.model_repo}
                  onChange={(e) =>
                    setSettings({ ...settings, model_repo: e.target.value })
                  }
                  placeholder="SmilingWolf/wd-vit-tagger-v3"
                />
              </Field>
              <Field
                label="Unload after idle (seconds)"
                htmlFor="ai_idle_unload"
                hint="0 disables auto-unload."
              >
                <Input
                  id="ai_idle_unload"
                  type="number"
                  min={0}
                  value={settings.idle_unload_s}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      idle_unload_s: Number(e.target.value),
                    })
                  }
                />
              </Field>
              <Field
                label="Download folder"
                htmlFor="ai_cache_dir"
                hint="Relative paths resolve from the repo root."
                className="md:col-span-2"
              >
                <Input
                  id="ai_cache_dir"
                  value={settings.cache_dir}
                  onChange={(e) =>
                    setSettings({ ...settings, cache_dir: e.target.value })
                  }
                />
              </Field>
            </div>
            </div>
          </Section>

          <FaceDetectionPart />
          <InsightOutlinesPart />
          <CharacterLikenessPart />
        </>
      ) : (
        <div className="text-sm text-faint">Loading settings…</div>
      )}

      <SaveButton />
    </div>
  );
}
