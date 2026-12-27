import { useModelName } from "@/features/civitai/hooks/useModelName";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui";
import { generatorFor } from "@/features/generate/components/InGenerate";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import type { Filters } from "@/features/images/lib/imageFilter";
import { useCharacters } from "@/features/characters/lib/queries";
import { useLibraries } from "@/features/library/lib/libraries";
import { formatTag } from "@/features/tags/lib/tags";
import type { SearchCharacter, SearchLibrary } from "@/features/images/lib/gallerySearch";
import { outfitsQuery, useGenerators, useStarterOutfits } from "@/features/generate/lib/generate";
import {
  imageEmbeddingsQueryIn,
  imageLorasQueryIn,
  imageModelsQueryIn,
  imageWorkflowsQueryIn,
} from "@/features/images/lib/queries";
import { mergedTagsQuery } from "@/features/tags/lib/queries";
import { useSignatures } from "@/features/metadata/lib/rules";
import { RESOURCE_PREFIXES, type SearchContext } from "@/features/tags/lib/searchTerms";
import { workflowPickerOptions as buildWorkflowPickerOptions, workflowPickerValue } from "@/features/metadata/lib/workflowPicker";
import { groupWorkflows, searchWorkflows, workflowFilterName } from "@/features/metadata/lib/workflows";

// Stable empties so the query defaults don't hand children a new array on
// every render.
const NO_TAGS: TagSuggestion[] = [];
const NO_MODELS: { model: string; count: number }[] = [];
const NO_LORAS: { name: string; count: number }[] = [];
const NO_WORKFLOW_COUNTS: { workflow_sig: string; count: number }[] = [];

// A workflow set up to run in Generate says so beside its count.
const countHint = (n: number, inGenerate: boolean) =>
  inGenerate ? (
    <span className="inline-flex items-center gap-2">
      <Badge tone="brand" className="px-1.5 text-2xs">
        In Generate
      </Badge>
      {n.toLocaleString()}
    </span>
  ) : (
    n.toLocaleString()
  );

/**
 * What the gallery's search box and filter panel offer: known tags, models,
 * loras, embeddings, outfits and workflows. With `ready` false (until the
 * gallery's first page is in) none is fetched: at boot they took the
 * browser's connections ahead of the feed. Cached answers still show.
 */
export function useFilterOptions(filters: Filters, filtersOpen: boolean, ready: boolean, searchUsed = false) {
  // Workflows for the filter picker and the chip's name, grouped as the Rules
  // page groups them. Fetched once the panel opens or a workflow is filtered.
  // The search box offers them too, once it is first focused.
  const { data: signatures } = useSignatures({
    enabled: (ready && searchUsed) || filtersOpen || !!filters.workflow || !!filters.workflowSig,
  });
  const workflowFamilies = useMemo(() => groupWorkflows(signatures ?? []), [signatures]);
  // The search's workflow rows count what the gallery shows (the Rules
  // counts see past quarantine and the sensitivity filter).
  const { data: workflowCounts = NO_WORKFLOW_COUNTS } = useQuery({
    ...imageWorkflowsQueryIn(filters.quarantined),
    enabled: ready && searchUsed,
  });
  const searchWorkflowList = useMemo(
    () => searchWorkflows(workflowFamilies, new Map(workflowCounts.map((w) => [w.workflow_sig, w.count]))),
    [workflowFamilies, workflowCounts],
  );

  // Known tags (with image counts) powering the search autocomplete.
  // merge_sources collapses the three sources of each tag (AI / manual /
  // prompt) into one cross-source `any:<base>` suggestion so the dropdown
  // shows a single "tag1" row instead of three near-duplicates; the count is
  // distinct images (a tag applied from two sources isn't double-counted).
  // Selecting it matches images tagged from any source (the backend expands
  // `any:`).
  const { data: tagOptions = NO_TAGS } = useQuery({ ...mergedTagsQuery, enabled: ready });
  // Facets count over the view shown (default feed or Quarantined).
  // Distinct checkpoints (with counts) for the model filter dropdown.
  const { data: modelOptions = NO_MODELS } = useQuery({ ...imageModelsQueryIn(filters.quarantined), enabled: ready });
  // Distinct embeddings (with counts) for the embedding filter dropdown.
  const { data: embeddingOptions = NO_LORAS } = useQuery({ ...imageEmbeddingsQueryIn(filters.quarantined), enabled: ready });
  // Distinct loras (with counts) for the LoRA filter dropdown.
  const { data: loraOptions = NO_LORAS } = useQuery({ ...imageLorasQueryIn(filters.quarantined), enabled: ready });
  // Loras and embeddings as search terms: suggested in the search box, and
  // typed names resolved to the library's spelling (matching is exact).
  // Saved outfits too: typing a name offers them, and a plain name that is
  // an outfit (and not a tag) becomes the outfit filter.
  // Starter outfits after them, so a saved outfit wins a name they share.
  const { data: outfitList } = useQuery({ ...outfitsQuery(), enabled: ready });
  const { data: starterList } = useStarterOutfits(null, ready);
  const knownOutfits = useMemo(
    () => [...(outfitList ?? []), ...(starterList ?? [])].map((o) => ({ id: o._id, name: o.name })),
    [outfitList, starterList],
  );
  const tagNames = useMemo(() => new Set(tagOptions.map((t) => t._id.slice(t._id.indexOf(":") + 1))), [tagOptions]);
  const nameOf = useModelName();
  const resourceSuggestions = useMemo(
    () => [
      ...loraOptions.map((o) => ({ _id: RESOURCE_PREFIXES.lora + o.name, label: nameOf("lora", o.name), count: o.count })),
      ...embeddingOptions.map((o) => ({ _id: RESOURCE_PREFIXES.embedding + o.name, label: nameOf("embedding", o.name), count: o.count })),
      ...knownOutfits.map((o) => ({ _id: RESOURCE_PREFIXES.outfit + o.name, count: 0 })),
      ...modelOptions.map((o) => ({ _id: RESOURCE_PREFIXES.model + o.model, label: nameOf("checkpoint", o.model), count: o.count })),
      // By id (two families may share a name); the row shows the name.
      ...searchWorkflowList.map((w) => ({ _id: RESOURCE_PREFIXES.workflow + w.id, label: w.name, count: w.count })),
    ],
    [loraOptions, embeddingOptions, knownOutfits, modelOptions, searchWorkflowList, nameOf],
  );
  // Characters and libraries the search box offers, by every name they go by.
  const { data: characterList } = useCharacters({ enabled: ready });
  const searchCharacters = useMemo<SearchCharacter[]>(
    () =>
      (characterList ?? []).map((c) => ({
        tag: c.tag,
        names: [c.tag, ...c.aliases, ...(c.name ? [c.name] : [])],
        label: c.name || formatTag(c.tag),
        count: c.count,
      })),
    [characterList],
  );
  const { data: libraryList } = useLibraries({ poll: false });
  const searchLibraries = useMemo<SearchLibrary[]>(
    () => (libraryList ?? []).map((l) => ({ id: l._id, name: l.name || l.path, count: l.indexed_count ?? 0 })),
    [libraryList],
  );
  // What typed names resolve against (matching is exact on the server).
  const searchContext = useMemo<SearchContext>(
    () => ({
      lora: loraOptions.map((o) => o.name),
      embedding: embeddingOptions.map((o) => o.name),
      model: modelOptions.map((o) => o.model),
      libraries: searchLibraries,
      characters: searchCharacters,
      outfits: knownOutfits,
      workflows: searchWorkflowList,
      tags: tagNames,
    }),
    [loraOptions, embeddingOptions, modelOptions, searchLibraries, searchCharacters, knownOutfits, searchWorkflowList, tagNames],
  );
  const { data: generators } = useGenerators({ enabled: ready });
  const { generator } = filters;
  const workflowPickerOptions = useMemo(
    () => {
      const options = buildWorkflowPickerOptions(workflowFamilies, (key) => !!generatorFor(generators, key), countHint);
      // A link can narrow the gallery to one Generator: the picker says so.
      if (generator) {
        const label = workflowFilterName([], { generator }, generators) ?? "Selected workflow";
        options.splice(1, 0, { value: workflowPickerValue({ generator }), label });
      }
      return options;
    },
    [workflowFamilies, generators, generator],
  );

  return useMemo(
    () => ({
      generators,
      workflowFamilies,
    tagOptions,
    modelOptions,
    embeddingOptions,
    loraOptions,
    knownOutfits,
    resourceSuggestions,
    searchCharacters,
    searchLibraries,
    searchContext,
      workflowPickerOptions,
    }),
    [
      generators,
      workflowFamilies,
      tagOptions,
      modelOptions,
      embeddingOptions,
      loraOptions,
      knownOutfits,
      resourceSuggestions,
      searchCharacters,
      searchLibraries,
      searchContext,
      workflowPickerOptions,
    ],
  );
}

export type FilterOptions = ReturnType<typeof useFilterOptions>;
