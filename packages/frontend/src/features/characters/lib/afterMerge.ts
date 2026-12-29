import type { QueryClient } from "@tanstack/react-query";
import { invalidateFeeds } from "@/features/images/lib/feedCache";
import { MERGE_SUGGESTIONS_KEY, TAG_RULES_KEY } from "@/features/tags/lib/queries";
import { TAG_SAMPLES_KEY } from "@/features/tags/lib/tagSamples";
import { GEN_KEY, OUTFITS_KEY } from "@/features/generate/lib/generate";

/** What a merge or an unmerge changes: which page lists which images, the
 * tag views, and outfits that moved. */
export function afterMerge(qc: QueryClient) {
  invalidateFeeds(qc);
  for (const queryKey of [TAG_SAMPLES_KEY, TAG_RULES_KEY, MERGE_SUGGESTIONS_KEY, [...GEN_KEY, "recipe"], OUTFITS_KEY])
    void qc.invalidateQueries({ queryKey });
}
