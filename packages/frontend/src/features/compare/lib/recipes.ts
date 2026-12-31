import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useSensitivity } from "@/features/tags/lib/sensitivityQueries";

/** A tag or sentence of a prompt; `hidden`, one the sensitivity filter blurs. */
export type Term = { text: string; weight: number; hidden: boolean };

/** What an image was made with (services/generate/image_recipe.py). Null is
 * "neither its file nor its batch says", never a default. */
export type Recipe = {
  id: string;
  /** Whether anything about how it was made is known. */
  recorded: boolean;
  workflow: { name: string | null; sig: string | null } | null;
  checkpoint: string | null;
  loras: { name: string; strength: number | null }[] | null;
  width: number | null;
  height: number | null;
  seed: number | null;
  /** Its place in a request that made several images with one seed. */
  place: number | null;
  sampler: string | null;
  scheduler: string | null;
  steps: number | null;
  cfg: number | null;
  clip_skip: number | null;
  prompt: Term[] | null;
  negative: Term[] | null;
};

/** The recipes of `ids`, in their order; null for an image that is gone or
 * hidden. Read again under another filter level: what it hides is in them. */
export function useRecipes(ids: readonly string[]) {
  const filter = useSensitivity().data;
  return useQuery({
    queryKey: ["compare", ids, filter?.max_level ?? null, filter?.blur_prompts ?? true],
    queryFn: ({ signal }) =>
      api<(Recipe | null)[]>(`/api/v1/images/compare?${new URLSearchParams(ids.map((id) => ["image", id]))}`, { signal }),
    // Until the level is known, a cached answer could show what it hides.
    enabled: ids.length > 0 && !!filter,
    staleTime: 30_000,
    // Walking on, the last answer stands until the next one is in.
    placeholderData: keepPreviousData,
  });
}
