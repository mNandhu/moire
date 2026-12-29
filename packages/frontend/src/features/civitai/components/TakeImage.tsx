import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { startFromImage, withPromptOf } from "@/features/generate/lib/composerEdits";
import { PROFILES_KEY, splitPrompt, useComfyModels, useGenerators, useModelProfiles, usePresets, type ModelProfiles } from "@/features/generate/lib/generate";
import { loadDraft, replaceDraft, saveDraft } from "@/features/generate/lib/generateDraft";
import { useImageRecipe, type CivitaiImage } from "../lib/civitai";

/** An image's prompt, models and settings in Generate, or its prompt alone. */
export function TakeImage({ image, version }: { image: CivitaiImage; version: number }) {
  const { push } = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const recipeOf = useImageRecipe();
  const [busy, setBusy] = useState(false);
  const { data: profiles } = useModelProfiles();
  const { data: presets } = usePresets();
  const { data: generators } = useGenerators();
  const { data: models } = useComfyModels();
  const from = { page: image.page, thumb: image.thumb, by: image.by };
  const all = async () => {
    setBusy(true);
    try {
      const recipe = await recipeOf(image, version);
      const book = { profiles: qc.getQueryData<ModelProfiles>(PROFILES_KEY) ?? profiles, presets };
      const { form, to } = startFromImage(recipe, from, loadDraft(), generators ?? [], models?.checkpoints ?? [], book);
      replaceDraft(form, false);
      if (recipe.lost.length) push(`Left out, as CivitAI doesn't have it: ${recipe.lost.join(", ")}`, "info");
      if (to) push(`Switched to ${to.name}: the last workflow can't run its models`, "info");
      navigate("/generate");
    } catch (e) {
      push(e instanceof Error ? e.message : "Couldn't reach CivitAI", "error");
      setBusy(false);
    }
  };
  const prompt = async () => {
    setBusy(true);
    try {
      const split = await splitPrompt(image.prompt ?? "");
      saveDraft(withPromptOf({ ...split, negative: image.negative }, from, loadDraft()));
      navigate("/generate");
    } catch (e) {
      push(e instanceof Error ? e.message : "Couldn't read the prompt", "error");
      setBusy(false);
    }
  };
  // Without either there is nothing to take.
  const whole = image.resources.length > 0 || image.settings.sampler != null;
  if (!whole && !image.prompt) return null;
  return (
    <div className="space-y-2 p-4">
      {whole && <Button variant="primary" className="h-11 w-full" disabled={busy || !profiles || !presets || !generators} onClick={() => void all()}><Wand2 size={17} /> Use everything</Button>}
      {image.prompt && <Button className="h-10 w-full" disabled={busy} onClick={() => void prompt()}>Use prompt only</Button>}
    </div>
  );
}
