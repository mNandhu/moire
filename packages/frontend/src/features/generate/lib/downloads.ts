// Models picked on CivitAI that ComfyUI doesn't have yet: which a draft needs,
// what the user agrees to before queueing it, and how far each one is.

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiJson } from "@/lib/api";
import { bytesOf } from "@/lib/format";
import { modelKey, savedVersion, type ModelKind } from "@/features/metadata/lib/modelNames";
import { GEN_KEY } from "./generateKeys";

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

/** One on the CivitAI page of its version. */
export type VersionDownload = BatchDownload & {
  version_id: number;
  /** A batch waits for it: it stops with that. */
  for_batch: boolean;
  /** Cancelled, and ComfyUI hasn't let go of it yet. */
  stopping: boolean;
  error: { message: string } | null;
};

const DOWNLOADS = "/api/v1/generate/downloads";
export const DOWNLOADS_KEY = [...GEN_KEY, "downloads"] as const;
export const underWay = (d: Pick<BatchDownload, "state">) => d.state === "pending" || d.state === "queued" || d.state === "running";

/** Each version's last download, followed while one is under way; what shows
 * which models are installed is read again once one is done. */
export function useDownloads(enabled: boolean) {
  const qc = useQueryClient();
  const query = useQuery({
    enabled,
    queryKey: DOWNLOADS_KEY,
    queryFn: ({ signal }) => api<VersionDownload[]>(DOWNLOADS, { signal }),
    refetchInterval: (q) => (q.state.data?.some(underWay) ? 1000 : false),
    staleTime: 0,
  });
  const done = query.data?.filter((d) => d.state === "done").map((d) => d._id).join();
  const was = useRef(done);
  useEffect(() => {
    if (done === undefined || was.current === done) return;
    // What was done before the page opened is known already.
    if (was.current !== undefined && done) void qc.invalidateQueries({ queryKey: ["civitai"] });
    was.current = done;
  }, [done, qc]);
  return query.data;
}

export const startDownload = (file: AskedDownload) => apiJson<VersionDownload[]>(DOWNLOADS, "POST", file);
export const stopDownload = (id: number) => apiJson<VersionDownload[]>(`${DOWNLOADS}/${id}`, "DELETE");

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
