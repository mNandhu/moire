import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useModelProfiles } from "@/features/generate/lib/generate";
import { PERIODS, PURPOSES, SORTS, type CatalogueQuery, type CivitaiKind } from "../lib/civitai";

/** Every base model; and how many of the user's own are listed before Other. */
export const ANY = "all";
const OWN = 4;

/** What the catalogue shows, kept in the address: the base model (the one most
 * of the user's checkpoints are of first), what a LoRA is for, since when and
 * in which order. */
export function useCatalogueState(kind: CivitaiKind, search: string) {
  const [params, setParams] = useSearchParams();
  const { data: profiles } = useModelProfiles();
  const settled = useDebouncedValue(search.trim(), 400);
  // Emptied, it is so at once.
  const q = search.trim() && settled;
  const own = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of profiles?.checkpoints ?? []) if (c.base) count.set(c.base, (count.get(c.base) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([b]) => b).slice(0, OWN);
  }, [profiles]);
  const base = params.get("base") ?? own[0] ?? ANY;
  const purpose = kind === "lora" ? PURPOSES.find((p) => p.value === params.get("for"))?.value : undefined;
  const period = PERIODS.find((p) => p.value === params.get("period"))?.value;
  const asked = params.get("sort");
  // Only words can be matched.
  const sorts = q ? SORTS : SORTS.filter((s) => s.value !== "match");
  const sort = sorts.find((s) => s.value === asked)?.value ?? (q ? "match" : "downloads");
  /** `step`: Back undoes it. */
  const put = (change: Record<string, string | null>, step = false) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(change)) if (v) p.set(k, v); else p.delete(k);
      return p;
    }, { replace: !step });
  const query: CatalogueQuery = { kind, base: base === ANY ? null : base, q, sort, purpose, period };
  return {
    base, purpose, period, sort, sorts, own, put, query,
    others: (profiles?.bases ?? []).map((b) => b.name).filter((b) => !own.includes(b)),
    ready: !!profiles,
    /** Nothing looked for or narrowed down yet. */
    browsing: !search.trim() && !purpose && !period && !asked,
    browse: () => put({ for: null, period: null, sort: null }),
  };
}
export type CatalogueState = ReturnType<typeof useCatalogueState>;
