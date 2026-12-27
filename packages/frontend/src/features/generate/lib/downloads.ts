// Models picked on CivitAI that ComfyUI doesn't have yet: which a draft needs,
// what the user agrees to before queueing it, and how far each one is.

import { apiJson } from "@/lib/api";
import { bytesOf } from "@/lib/format";
import { modelKey, savedVersion, type ModelKind } from "@/features/metadata/lib/modelNames";

export type ModelFile = { kind: ModelKind; name: string };
/** What the user agreed to download, and the name they gave it. */
export type AskedDownload = ModelFile & { save_as?: string };

type PlannedDownload = ModelFile & {
  size: number | null;
  thumb: string | null;
  /** CivitAI's name for it; empty when the sensitivity filter hides that. */
  save_as: string;
  /** Another batch waits for it already. */
  coming: boolean;
};
export type DownloadPlan = {
  items: PlannedDownload[];
  /** Nodes the download workflow uses that ComfyUI doesn't have. */
  missing_nodes: string[];
  /** Where CivitAI's node pack is, when it is the one missing. */
  pack: string | null;
};

export type BatchDownload = ModelFile & {
  _id: number;
  state: "pending" | "queued" | "running" | "done" | "failed" | "cancelled";
  size: number | null;
  /** Bytes; null while ComfyUI doesn't say. */
  done: number | null;
  total: number | null;
};

export const planDownloads = (files: readonly ModelFile[]) =>
  apiJson<DownloadPlan>("/api/v1/generate/downloads/plan", "POST", { files });

const EMBEDDING = /embedding:(civitai_\d+_[^\s,()[\]{}<>|:]+)/gi;

/** The files of a draft that were picked on CivitAI and aren't installed.
 * `text`: its prompts, which name embeddings. Pure. */
export function awaitedFiles(
  draft: { checkpoint: string | null; loras: readonly string[]; text: string },
  installed: { checkpoints: readonly string[]; loras: readonly string[]; embeddings: readonly string[] },
): ModelFile[] {
  const out = new Map<string, ModelFile>();
  const add = (kind: ModelKind, name: string, have: readonly string[]) => {
    const key = modelKey(kind, name);
    if (savedVersion(name) != null && !have.some((h) => modelKey(kind, h) === key)) out.set(`${kind}:${key}`, { kind, name });
  };
  if (draft.checkpoint) add("checkpoint", draft.checkpoint, installed.checkpoints);
  for (const name of draft.loras) add("lora", name, installed.loras);
  for (const m of draft.text.matchAll(EMBEDDING)) add("embedding", m[1], installed.embeddings);
  return [...out.values()];
}

/** "31 of 49 MB", or "Downloading" while ComfyUI doesn't say how far. */
export const downloadText = (d: Pick<BatchDownload, "done" | "total">) =>
  d.total ? bytesOf(d.done ?? 0, d.total) : "Downloading";
