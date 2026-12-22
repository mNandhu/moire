import { useQuery } from "@tanstack/react-query";
import { fetchOutlineModel, OUTLINE_MODEL_KEY } from "@/features/ai/lib/ai";

/** Poll `/api/v1/ai/outlines`: every second while the outline model
 * downloads, otherwise once. */
export function useOutlineModel() {
  return useQuery({
    queryKey: OUTLINE_MODEL_KEY,
    queryFn: ({ signal }) => fetchOutlineModel(signal),
    refetchInterval: (q) => (q.state.data?.download.status === "downloading" ? 1000 : false),
  });
}
