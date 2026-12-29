import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { ckptKey } from "@/features/metadata/lib/modelNames";
import type { Book } from "../../lib/baseModels";
import { startOnCheckpoint, startWithLora } from "../../lib/composerEdits";
import { PROFILES_KEY, loraPresetsQuery, useComfyModels, useGenerators, useModelProfiles, usePresets, type Generator, type ModelPageData, type ModelProfiles } from "../../lib/generate";
import { usePickVersion } from "@/features/civitai/lib/civitai";
import { loadDraft, saveDraft } from "../../lib/generateDraft";
import { withEmbedding } from "../../lib/embeddings";
import type { GenerateForm } from "../../lib/generateForm";

const LORA_STRENGTH = 0.7;

/** Generate's draft on this checkpoint, or with this LoRA or embedding. */
export function UseInGenerate({ kind, file, page, pick, second }: {
  kind: "checkpoint" | "lora" | "embedding";
  file: string;
  /** How it was used here; none for one that isn't installed. */
  page?: ModelPageData;
  /** The CivitAI version it is, not downloaded yet. */
  pick?: { version: number };
  /** Beside a button that comes first. */
  second?: boolean;
}) {
  const qc = useQueryClient();
  const pickVersion = usePickVersion();
  const [busy, setBusy] = useState(false);
  const { push } = useToast();
  const nameOf = useModelName();
  const navigate = useNavigate();
  const { data: profiles } = useModelProfiles();
  const { data: presets } = usePresets();
  const { data: generators } = useGenerators();
  const { data: models } = useComfyModels();
  const go = async () => {
    if (pick) {
      setBusy(true);
      try {
        await pickVersion(pick.version);
      } catch (e) {
        push(e instanceof Error ? e.message : "Couldn't reach CivitAI", "error");
        setBusy(false);
        return;
      }
    }
    // The words it wants may be just made, with the pick.
    const loraPresets = kind === "lora" ? await qc.fetchQuery(loraPresetsQuery).catch(() => undefined) : undefined;
    const draft = loadDraft();
    const book: Book = { profiles: qc.getQueryData<ModelProfiles>(PROFILES_KEY) ?? profiles, presets, loraPresets };
    const all = generators ?? [], installed = models?.checkpoints ?? [];
    const used = (page?.checkpoints ?? []).flatMap((c) => models?.checkpoints.find((n) => ckptKey(n) === c.key) ?? []);
    const next: Record<typeof kind, () => { form: GenerateForm; to?: Generator }> = {
      checkpoint: () => startOnCheckpoint(draft, file, all, installed, book),
      lora: () => startWithLora(draft, file, page?.strength?.usual ?? LORA_STRENGTH, used, all, installed, book),
      embedding: () => ({ form: withEmbedding(draft, file, page?.sides && page.sides.negative > page.sides.positive ? "negative" : "positive") }),
    };
    const { form, to } = next[kind]();
    saveDraft(form);
    if (to) push(`Switched to ${to.name}: the last workflow can't run ${nameOf(kind, file)}`, "info");
    navigate("/generate");
  };
  return (
    <Button variant={second ? "secondary" : "primary"} className="h-11 w-full" disabled={busy || !profiles || !presets || !generators} onClick={() => void go()}>
      <Wand2 size={17} /> Use in Generate
    </Button>
  );
}
