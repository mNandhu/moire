import { llmKeys } from "./llmKeys";
import { useQuery } from "@tanstack/react-query";
import { api, apiJson } from "@/lib/api";
import { MEMORY_BASE, useMemoryWrite, type Memory, type MemoryFields, type MemoryScope } from "./memoryApi";

/** Notes offered from what the user said in several conversations
 * (`/api/v1/llm/memory/patterns`, services/llm/patterns.py). Never saved by
 * itself. */
export interface PatternOffer {
  id: string;
  text: string;
  scope: MemoryScope;
  scope_key: string;
  /** The saved note it goes against, which saving it replaces. */
  replaces: ({ id: string; revision: number } & MemoryFields) | null;
  /** The conversations (keys) it was said in, and what was said. */
  threads: string[];
  said: { thread: string; name: string; text: string }[];
}

type Looked = { result: string; items: PatternOffer[] };
const BASE = `${MEMORY_BASE}/patterns`;

/** What is on offer now, newest first. A memory's change reads it again. */
export function usePatterns(enabled = true) {
  return useQuery({
    queryKey: [...llmKeys.memory, "patterns"], enabled,
    queryFn: () => api<{ items: PatternOffer[] }>(BASE).then((r) => r.items),
  });
}

/** Look now: after something said in conversation `thread`, or (null)
 * because the user asked. */
export const useLook = () =>
  useMemoryWrite((thread: string | null) => apiJson<Looked>(`${BASE}/look`, "POST", { thread }));

export const useSavePattern = () =>
  useMemoryWrite(({ id, ...body }: MemoryFields & { id: string }) =>
    apiJson<Memory & { created: boolean }>(`${BASE}/${encodeURIComponent(id)}/save`, "POST", body));

export const useDismissPattern = () =>
  useMemoryWrite((id: string) => apiJson<{ ok: true }>(`${BASE}/${encodeURIComponent(id)}/dismiss`, "POST"));

/** What a look that offers nothing says. Pure. */
export const lookText = (result: string) =>
  result === "looked" || result === "nothing" ? "Nothing you keep saying that isn’t saved already" : "Couldn’t look just now";

/** Where it was said: "Said in 2 conversations". Pure. */
export const saidIn = (offer: Pick<PatternOffer, "threads">) => `Said in ${offer.threads.length} conversations`;
