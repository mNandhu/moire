import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MODELS_KEY, PROFILES_KEY, refreshModels } from "../lib/generate";

/**
 * Asks ComfyUI again what it has when a page about models opens, or is come
 * back to: a file added or removed since shows by itself. The list as last
 * known stays up meanwhile, and where ComfyUI doesn't answer. `refetch` asks
 * at once. `enabled` off: only that.
 */
export function useFreshModels(enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["models-refresh"],
    queryFn: async () => {
      qc.setQueryData(MODELS_KEY, await refreshModels());
      void qc.invalidateQueries({ queryKey: PROFILES_KEY });
      return true;
    },
    // Going from one model's page to the next is one visit.
    staleTime: 30_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    retry: false,
    enabled,
  });
}
