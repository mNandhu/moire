import { useQuery } from "@tanstack/react-query";
import { fetchLikenessModel, LIKENESS_MODEL_KEY } from "@/features/ai/lib/ai";

/** Poll `/api/v1/ai/likeness`: every second while the likeness model
 * downloads, otherwise once. */
export function useLikenessModel() {
  return useQuery({
    queryKey: LIKENESS_MODEL_KEY,
    queryFn: ({ signal }) => fetchLikenessModel(signal),
    refetchInterval: (q) => (q.state.data?.download.status === "downloading" ? 1000 : false),
  });
}
