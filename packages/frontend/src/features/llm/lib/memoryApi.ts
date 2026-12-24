import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiJson } from "@/lib/api";
import type { Observation } from "./advice";

/** LLM memory (`/api/v1/llm/memory`, services/llm/memory.py): notes and
 * visual examples the user saved, and what may leave the device. */

export type MemoryScope = "global" | "style" | "checkpoint" | "character";
export type MemoryFacet = "" | "light" | "framing" | "texture" | "colour" | "proportions" | "mood" | "subject" | "other";

export interface Memory {
  id: string;
  kind: "note" | "example";
  scope: MemoryScope;
  scope_key: string;
  facet: MemoryFacet;
  text: string;
  image_id: string | null;
  source: { kind: "settings" | "chat" | "image"; thread?: string; message?: string; image?: string };
  revision: number;
  created_at: number;
  updated_at: number;
  /** An example's image: there, hidden (quarantine or the sensitivity
   * filter: no thumbnail) or gone. */
  image?: { state: "ok"; thumb_url: string } | { state: "hidden" | "missing" };
}

export interface MemorySettings {
  paused: boolean;
  text_local: boolean;
  text_hosted: boolean;
  pixels_local: boolean;
  pixels_hosted: boolean;
  /** Keep Conversation trials and comparisons on the server (off by
   * default): off, they live only in the thread. */
  trial_history: boolean;
  /** Whether the connection in use is a hosted API. */
  hosted: boolean;
  configured: boolean;
}

/** What a new memory or an edit sets. */
export type MemoryFields = Pick<Memory, "text" | "scope" | "scope_key" | "facet">;

const KEY = ["llm", "memory"] as const;
const BASE = "/api/v1/llm/memory";

export function useMemory() {
  return useQuery({ queryKey: KEY, queryFn: () => api<{ items: Memory[]; settings: MemorySettings }>(BASE) });
}

function useMemoryWrite<A, R>(fn: (arg: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: KEY }) });
}

export const useAddMemory = () =>
  useMemoryWrite((body: MemoryFields) => apiJson<Memory>(BASE, "POST", { kind: "note", ...body }));

export const useEditMemory = () =>
  useMemoryWrite(({ id, revision, ...body }: MemoryFields & { id: string; revision: number }) =>
    apiJson<Memory>(`${BASE}/${encodeURIComponent(id)}`, "PATCH", { ...body, revision }));

export const useForgetMemory = () =>
  useMemoryWrite((id: string) => apiJson<{ ok: true }>(`${BASE}/${encodeURIComponent(id)}`, "DELETE"));

export const useClearMemory = () => useMemoryWrite(() => apiJson<{ forgotten: number }>(BASE, "DELETE"));

export const useSaveMemorySettings = () =>
  useMemoryWrite((patch: Partial<Omit<MemorySettings, "hosted" | "configured">>) =>
    apiJson<MemorySettings>(`${BASE}/settings`, "PUT", patch));

export const useChatMemorySave = () =>
  useMemoryWrite((body: { message: string; thread: string; private: boolean }) =>
    apiJson<Memory & { created: boolean }>(`${BASE}/chat`, "POST", body));

export const useExampleSave = () =>
  useMemoryWrite((body: { image_id: string; text: string; facet: MemoryFacet }) =>
    apiJson<Memory & { created: boolean }>(`${BASE}/example`, "POST", body));

/** What a message would carry: the notes, and what earlier trials showed. */
export type MemoryPreview = { notes: { text: string }[]; examples: { text: string }[]; attach: string[]; hosted: boolean; withheld?: string; observations?: Observation[] };

export function previewTurnMemory(body: {
  text: string; characters: string[]; checkpoint: string; workflow: string;
  private: boolean; attach: string[]; ignore_memories?: string[]; thread?: string;
}) {
  return apiJson<MemoryPreview>(
    `${BASE}/preview`, "POST", body,
  );
}
