import { useEffect, useState } from "react";
import type { Location } from "react-router-dom";
import { useToast } from "@/components/ui/Toasts";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";
import { SaveBar } from "@/features/settings/components/SaveBar";
import { PromptTagsPart } from "./PromptTagsSection";
import { PromptGuessPart, useGuessKeywordsDraft } from "./PromptGuessSection";
import { BoilerplatePart, useBoilerplateDraft } from "./BoilerplateSection";

/**
 * What Moiré reads out of an image's prompt: which side its tags come from,
 * how a prompt is guessed when the workflow hides it, and the boilerplate
 * folded away. Three stores behind one Save, which saves those changed.
 */
const FIELDS = ["prompt_positive_only"] as const;

/** Leaving the Prompts page, not jumping between its parts (a hash). */
const leavesPage = (from: Location, to: Location) =>
  from.pathname !== to.pathname ||
  new URLSearchParams(from.search).get("section") !== new URLSearchParams(to.search).get("section");

export function PromptsSection() {
  const { push } = useToast();
  const confirm = useConfirm();
  const ai = useAiSettingsForm();
  const guess = useGuessKeywordsDraft();
  const boilerplate = useBoilerplateDraft();

  const aiDirty =
    !!ai.settings && !!ai.saved && ai.settings.prompt_positive_only !== ai.saved.prompt_positive_only;
  const dirty = aiDirty || guess.dirty || boilerplate.dirty;
  useUnsavedChangesGuard(dirty, confirm, leavesPage);

  // The AI draft outlives this page (Tagging shares it): left without saving,
  // the field goes back, as the leave dialog said it would.
  const { revertFields } = ai;
  useEffect(() => () => revertFields(FIELDS), [revertFields]);

  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const results = await Promise.allSettled([
      aiDirty && ai.saveFields(FIELDS),
      guess.dirty && guess.save(),
      boilerplate.dirty && boilerplate.save(),
    ]);
    setSaving(false);
    // A failed save has said so itself; the rest stand.
    if (results.every((r) => r.status === "fulfilled"))
      push(guess.dirty ? "Saved. Prompts are being re-read in the background." : "Saved", "success");
  };

  // A part scrolls into view once what's above it has drawn or failed.
  const aiSettled = !!ai.settings || ai.loadFailed;
  return (
    <div className="space-y-8">
      <PromptTagsPart />
      <PromptGuessPart draft={guess} ready={aiSettled} />
      <BoilerplatePart form={boilerplate} ready={aiSettled && guess.settled} />
      {/* One AI write at a time: Tagging's may still be on its way. */}
      <SaveBar dirty={dirty} saving={saving || ai.saving} onSave={() => void save()} />
    </div>
  );
}
