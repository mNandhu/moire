import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Region } from "./llmApi";

/** The real outline of one region: a white picture, see-through outside the
 * shape, and where it sits. No mask: the model found no clean outline. */
type Outline = { box: Region; bounds: Region | null; mask: string | null };
/** `ready`: the outline model is downloaded and switched on. */
type Outlines = { ready: boolean; outlines: Outline[] };

/** One opening in the veil: a real outline, or null for a soft window. */
export type Shape = { bounds: Region; mask: string } | null;

export const INSIGHT_OUTLINES_KEY = ["llm", "outlines"] as const;

/** The masks decoded before they are drawn, so none blinks in late. */
async function decoded(got: Outlines): Promise<Outlines> {
  await Promise.all(got.outlines.map(async ({ mask }) => {
    if (!mask) return;
    const img = new Image();
    img.src = mask;
    await img.decode?.().catch(() => {});
  }));
  return got;
}

/** The outlines of a check's regions. Asked for once `wanted`: a check from
 * before the model was there is traced on that first look, which takes a
 * second, and a long chat holds many checks nobody points at. */
export function useOutlines(id: string, at: number, wanted: boolean) {
  return useQuery({
    queryKey: [...INSIGHT_OUTLINES_KEY, id, at],
    queryFn: async ({ signal }) => decoded(await api<Outlines>(
      `/api/v1/llm/outlines/${id.split("/").map(encodeURIComponent).join("/")}`, { signal })),
    enabled: wanted,
    // The soft window does without: no retries, no error shown.
    retry: false,
    staleTime: (q) => (q.state.data?.ready ? Infinity : 0),
  }).data;
}

/** A finding's openings, matched by box: the answer may be older or newer
 * than the check on screen, or leave out what the filter hides. Pure. */
export function shapesOf(boxes: Region[], got: Outlines | undefined): Shape[] {
  return boxes.map((box) => {
    const found = got?.outlines.find((o) => o.box.every((v, i) => v === box[i]));
    return found?.mask && found.bounds ? { bounds: found.bounds, mask: found.mask } : null;
  });
}
