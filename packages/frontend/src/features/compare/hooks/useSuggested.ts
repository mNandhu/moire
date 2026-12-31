import { useQuery } from "@tanstack/react-query";
import { imageDocKey } from "@/features/images/lib/feedCache";
import { fetchImage } from "@/features/images/lib/imageApi";
import { stripOf } from "@/features/images/lib/batchStrip";
import { useBatchMembers } from "@/features/images/hooks/useBatchMembers";
import { useRemix } from "@/features/generate/lib/generate";
import type { StepItem } from "@/lib/stepList";
import { usePinned } from "../lib/pin";

export type Suggested = { label: string; images: { id: string; thumb?: string }[] };

/** How many of the images around it are offered. */
const NEARBY = 8;
const NONE: readonly StepItem[] = [];

/** The images someone looking at `imageId` most likely wants beside it: the
 * pinned one, the one it was remixed from, the rest of its batch, the ones
 * around it in the `list` it is walked in. Without
 * those of `taken`, and each once. */
export function useSuggested(imageId: string, taken: readonly string[], enabled: boolean, list: readonly StepItem[] = NONE): Suggested[] {
  const [pin] = usePinned();
  const { data: doc } = useQuery({
    queryKey: imageDocKey(imageId),
    queryFn: ({ signal }) => fetchImage(imageId, { signal }),
    staleTime: 30_000,
    enabled,
  });
  const { data: info } = useRemix(imageId, enabled && !!doc?.gen?.source);
  const { members } = useBatchMembers(enabled && doc ? stripOf(doc.gen_batch, doc.gen?.group_id) : null, "");
  const remix = info?.batch?.inputs.composer?.remix as { image?: unknown } | null | undefined;
  const at = list.findIndex((x) => x._id === imageId);
  // The nearest ones, in the list's order.
  const from = Math.max(0, Math.min(at - NEARBY / 2, list.length - NEARBY - 1));
  const around = at < 0 ? [] : list.slice(from, from + NEARBY + 1);
  const seen = new Set<string>([imageId, ...taken]);
  const fresh = (images: Suggested["images"]) => images.filter(({ id }) => !seen.has(id) && !!seen.add(id));
  return [
    { label: "Pinned", images: fresh(pin ? [{ id: pin.id }] : []) },
    { label: "Remixed from", images: fresh(typeof remix?.image === "string" ? [{ id: remix.image }] : []) },
    { label: "This batch", images: fresh((members ?? []).map((m) => ({ id: m._id, thumb: m.thumb_url }))) },
    { label: "Nearby", images: fresh(around.map((x) => ({ id: x._id, thumb: x.thumb_url ?? undefined }))) },
  ].filter((s) => s.images.length > 0);
}
