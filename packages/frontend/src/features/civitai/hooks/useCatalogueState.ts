import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useModelProfiles } from "@/features/generate/lib/generate";
import { FORMATS, HIDES, MADE, PERIODS, SORTS, type CatalogueQuery, type CivitaiKind } from "../lib/civitai";

/** Every base model; and how many of the user's own are listed before the rest. */
const ANY = "all";
const OWN = 5;

/** What the catalogue shows, kept in the address: the words looked for, the
 * base models (the one most of the user's checkpoints are of first), what
 * else narrows it, since when and in which order. */
export function useCatalogueState(kind: CivitaiKind) {
  const [params, setParams] = useSearchParams();
  const { data: profiles } = useModelProfiles();
  const own = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of profiles?.checkpoints ?? []) if (c.base) count.set(c.base, (count.get(c.base) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([b]) => b).slice(0, OWN);
  }, [profiles]);
  const one = <T extends string>(of: readonly { value: T }[], key: string) => of.find((o) => o.value === params.get(key))?.value;
  const base = params.get("base") === ANY ? [] : (params.get("base")?.split(",").filter(Boolean) ?? own.slice(0, 1));
  const q = params.get("q")?.trim() ?? "";
  const period = one(PERIODS, "period"), format = kind === "checkpoint" ? one(FORMATS, "format") : undefined;
  const made = kind === "checkpoint" ? one(MADE, "made") : undefined;
  const tag = params.get("tag")?.trim() || undefined, by = params.get("by")?.trim() || undefined;
  const hidden = params.get("hide")?.split(",") ?? [];
  const hide = HIDES.map((h) => h.value).filter((h) => hidden.includes(h));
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
  const query: CatalogueQuery = { kind, base, q, sort, tag, period, made, format, by, hide };
  /** What narrows the list, the base models aside. */
  const narrowed = [tag, made, format, by, ...hide].filter(Boolean).length;
  const none = { tag: null, made: null, format: null, by: null, hide: null };
  return {
    base, sort, sorts, own, put, query, narrowed,
    setBase: (b: readonly string[]) => put({ base: b.join(",") || ANY }),
    others: (profiles?.bases ?? []).map((b) => b.name).filter((b) => !own.includes(b)),
    ready: !!profiles,
    /** On the rows: nothing was looked for or narrowed down yet. */
    browsing: !q && !narrowed && !period && !asked && !params.has("view"),
    browse: () => put({ ...none, q: null, period: null, sort: null, view: null }, true),
    /** To the list of all there is, or of what these words find. */
    search: (words: string) => put({ q: words.trim() || null, view: "all" }, true),
    clear: () => put({ ...none, view: "all" }),
  };
}
export type CatalogueState = ReturnType<typeof useCatalogueState>;
