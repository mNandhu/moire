import { llmKeys } from "./llmKeys";
import { ADVICE_PROMPT_MAX } from "./limits";
import { useQuery } from "@tanstack/react-query";
import { api, apiJson } from "@/lib/api";
import type { Listing, Observation } from "./advice";

const BASE = "/api/v1/llm/advice";

/** Every checkpoint ComfyUI lists against `ask.prompt`; nothing is asked
 * while `ask` is null (the list is closed). */
export function useAdvice(ask: { prompt: string; workflow: string } | null) {
  const prompt = ask?.prompt.slice(0, ADVICE_PROMPT_MAX) ?? "";
  return useQuery({
    queryKey: llmKeys.advice("list", prompt, ask?.workflow),
    queryFn: async () => {
      const got = await apiJson<Listing>(BASE, "POST", { prompt, workflow: ask?.workflow });
      if (!Array.isArray(got?.checkpoints)) throw new Error("No checkpoints came back");
      return got;
    },
    enabled: !!ask,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/** The tags a checkpoint clearly leaves out more than others do, by how often
 * it draws them when asked. */
export function useDropped(checkpoint: string, enabled: boolean) {
  return useQuery({
    queryKey: llmKeys.advice("dropped", checkpoint),
    queryFn: () => api<{ dropped?: { tag: string; rate: number; drawn: number | null; n: number }[] }>(`${BASE}/profile?${new URLSearchParams({ checkpoint })}`),
    select: (p) => p.dropped ?? [],
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

/** What was tried on one checkpoint in `workflow`, the latest first. */
export function useTried(checkpoint: string, workflow: string, enabled: boolean) {
  return useQuery({
    queryKey: llmKeys.advice("profile", checkpoint, workflow),
    queryFn: () => api<{ observations: Observation[] }>(`${BASE}/profile?${new URLSearchParams({ checkpoint, workflow })}`),
    select: (p) => (p.observations ?? []).filter((o) => o.workflow === workflow && o.total > 0),
    enabled,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/** What a turn's observations (`ids`) say now; one gone isn't there. */
export function useObservations(ids: string[], thread: string, enabled: boolean) {
  return useQuery({
    queryKey: llmKeys.advice("observations", thread, ids),
    queryFn: () => api<Observation[]>(`${BASE}/observations?${new URLSearchParams([...ids.map((id) => ["ids", id]), ["thread", thread]])}`),
    enabled: enabled && ids.length > 0,
    retry: false,
  });
}
