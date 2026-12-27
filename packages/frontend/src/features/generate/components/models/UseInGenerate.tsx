import { useNavigate } from "react-router-dom";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { ckptKey, shownName } from "@/features/metadata/lib/modelNames";
import type { Book } from "../../lib/baseModels";
import { startOnCheckpoint, startWithLora } from "../../lib/composerEdits";
import { useComfyModels, useGenerators, useModelProfiles, usePresets, type Generator, type ModelPageData } from "../../lib/generate";
import { loadDraft, saveDraft } from "../../lib/generateDraft";
import { withEmbedding, type GenerateForm } from "../../lib/generateForm";

const LORA_STRENGTH = 0.7;

/** Generate's draft on this checkpoint, or with this LoRA or embedding. */
export function UseInGenerate({ kind, file, page }: { kind: "checkpoint" | "lora" | "embedding"; file: string; page: ModelPageData }) {
  const { push } = useToast();
  const navigate = useNavigate();
  const { data: profiles } = useModelProfiles();
  const { data: presets } = usePresets();
  const { data: generators } = useGenerators();
  const { data: models } = useComfyModels();
  const go = () => {
    const draft = loadDraft();
    const book: Book = { profiles, presets };
    const all = generators ?? [], installed = models?.checkpoints ?? [];
    const used = page.checkpoints.flatMap((c) => models?.checkpoints.find((n) => ckptKey(n) === c.key) ?? []);
    const next: Record<typeof kind, () => { form: GenerateForm; to?: Generator }> = {
      checkpoint: () => startOnCheckpoint(draft, file, all, installed, book),
      lora: () => startWithLora(draft, file, page.strength?.usual ?? LORA_STRENGTH, used, all, installed, book),
      embedding: () => ({ form: withEmbedding(draft, file, !!page.sides && page.sides.negative > page.sides.positive) }),
    };
    const { form, to } = next[kind]();
    saveDraft(form);
    if (to) push(`Switched to ${to.name}: the last workflow can't run ${shownName(file)}`, "info");
    navigate("/generate");
  };
  return (
    <Button variant="primary" className="h-11 w-full" disabled={!profiles || !presets || !generators} onClick={go}>
      <Wand2 size={17} /> Use in Generate
    </Button>
  );
}
