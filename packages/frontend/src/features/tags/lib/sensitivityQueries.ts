// The Global Sensitivity Filter's setting and this library's tag levels.
// Changing either changes what every list holds, so both refetch everything.

import { notifyManager, useQuery, type Query, type QueryClient } from "@tanstack/react-query";
import { api, apiJson, ApiError } from "@/lib/api";
import type { Rating } from "@/lib/rating";
import { isStricter, mayHide, type FilterLevel, type SensitivityState, type TagLevels } from "./sensitivity";

export const SENSITIVITY_KEY = ["sensitivity"] as const;
const TAG_LEVELS_KEY = [...SENSITIVITY_KEY, "tags"] as const;

/** `poll`: refetch every few seconds (an AI job is giving hidden images a
 * level, so the counts move). The server's count follows a job in steps of
 * about 15 s, so asking more often than this gains nothing. */
export function useSensitivity({ poll = false }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: SENSITIVITY_KEY,
    queryFn: ({ signal }) => api<SensitivityState>("/api/v1/sensitivity", { signal }),
    staleTime: 30_000,
    refetchInterval: poll ? 5000 : false,
  });
}

export function useTagLevels() {
  return useQuery({
    queryKey: TAG_LEVELS_KEY,
    queryFn: ({ signal }) => api<TagLevels>("/api/v1/sensitivity/tags", { signal }),
  });
}

/** Whether a query's data puts an image on screen: an image's URL is
 * somewhere in it. */
function holdsImages(data: unknown): boolean {
  if (typeof data === "string") return data.startsWith("/api/v1/images/");
  if (!data || typeof data !== "object") return false;
  return (Array.isArray(data) ? data : Object.values(data)).some(holdsImages);
}

/** Every cached list was read under the old levels, so all of it refetches.
 * Not waited for: on a big library that takes seconds, and the pickers wait on
 * the save. A fetch still running was asked under the old levels, so it is
 * cancelled first rather than left to land as fresh. `hides`: what holds
 * images is dropped at once, since any of them may be hidden now; else the
 * old rows stay until the new ones are in. */
async function rereadLists(qc: QueryClient, hides: boolean): Promise<void> {
  const lists = { predicate: (q: Query) => q.queryKey[0] !== SENSITIVITY_KEY[0] };
  await Promise.all([qc.cancelQueries(lists), qc.cancelQueries({ queryKey: TAG_LEVELS_KEY })]);
  if (hides) {
    notifyManager.batch(() => {
      for (const q of qc.getQueryCache().findAll(lists)) if (holdsImages(q.state.data)) q.reset();
    });
  }
  void qc.invalidateQueries(lists);
  void qc.invalidateQueries({ queryKey: TAG_LEVELS_KEY });
}

/** Set the filter's maximum (null: off). Resolves once the setting is saved.
 * A looser level hides nothing more. */
export async function setFilterLevel(qc: QueryClient, max: FilterLevel | null): Promise<void> {
  const before = qc.getQueryData<SensitivityState>(SENSITIVITY_KEY);
  const state = await apiJson<SensitivityState>("/api/v1/sensitivity", "POST", { max_level: max });
  qc.setQueryData(SENSITIVITY_KEY, state);
  await rereadLists(qc, max !== null && (!before || isStricter(max, before.max_level)));
}

/** Turn the viewer's blur on prompt words above the level on or off. Image
 * documents carry the blurred ranges, so those refetch. */
export async function setPromptBlur(qc: QueryClient, on: boolean): Promise<void> {
  const state = await apiJson<SensitivityState>("/api/v1/sensitivity/prompt-blur", "POST", { on });
  qc.setQueryData(SENSITIVITY_KEY, state);
  await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== SENSITIVITY_KEY[0] });
}

/** Set (or with null, drop) this library's level for a tag. Images change
 * level with it. Resolves once it is saved. */
export async function setTagLevel(qc: QueryClient, tag: string, level: Rating | null): Promise<void> {
  const { changed, max_level: max } = await apiJson<{ changed: number; max_level: FilterLevel | null }>(
    "/api/v1/sensitivity/tags", "POST", { tag, level });
  await rereadLists(qc, changed > 0 && mayHide(level, max));
  void qc.invalidateQueries({ queryKey: SENSITIVITY_KEY, exact: true });
}

/** An image route's answer for an image the filter hides. */
export const isHiddenBySensitivity = (e: unknown): boolean => e instanceof ApiError && e.status === 403;
