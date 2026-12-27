import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Boxes, ChevronDown } from "lucide-react";
import { Button, EmptyState, Picker } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useReturnScroll } from "@/hooks/useReturnScroll";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/api";
import { TILES } from "@/features/generate/components/models/ModelTile";
import { useModelProfiles } from "@/features/generate/lib/generate";
import { useCatalogue, useLinks, type CatalogueSort, type CivitaiKind } from "../lib/civitai";
import { CivitaiTile } from "./CivitaiTile";
import { PageEnd } from "./PageEnd";

const SORTS: { value: CatalogueSort; label: string }[] = [
  { value: "downloads", label: "Most downloaded" },
  { value: "rating", label: "Highest rated" },
  { value: "newest", label: "Newest" },
];
/** Every base model; and how many of the user's own are listed before Other. */
const ANY = "all", OWN = 4;

/** CivitAI's models of one kind, for the base models the user's checkpoints
 * are of first. */
export function Catalogue({ kind, search }: { kind: CivitaiKind; search: string }) {
  const [params, setParams] = useSearchParams();
  const { data: profiles } = useModelProfiles();
  useLinks();
  const q = useDebouncedValue(search.trim(), 400);
  const own = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of profiles?.checkpoints ?? []) if (c.base) count.set(c.base, (count.get(c.base) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([b]) => b).slice(0, OWN);
  }, [profiles]);
  const base = params.get("base") ?? own[0] ?? ANY;
  const sort = SORTS.find((s) => s.value === params.get("sort"))?.value ?? "downloads";
  const put = (key: string, value: string) => setParams((p) => { p.set(key, value); return p; }, { replace: true });
  const query = useCatalogue({ kind, base: base === ANY ? null : base, q, sort }, !!profiles);
  // Pages can overlap when figures move between them.
  const items = useMemo(() => [...new Map((query.data?.pages ?? []).flatMap((p) => p.items).map((m) => [m.id, m])).values()], [query.data]);
  const top = useReturnScroll(items.length > 0);
  const others = (profiles?.bases ?? []).map((b) => b.name).filter((b) => !own.includes(b));
  const other = base !== ANY && !own.includes(base) ? base : "";

  return (
    <>
      <div className="mb-3 flex min-h-8 flex-wrap items-center gap-x-5 gap-y-1 text-sm">
        {[ANY, ...own].map((b) => (
          <button key={b} type="button" aria-pressed={base === b} onClick={() => put("base", b)}
            className={cn("transition-colors max-md:min-h-10 [@media(pointer:coarse)]:min-h-10", base === b ? "text-neutral-50" : "text-muted hover:text-neutral-100")}>
            {b === ANY ? "All" : b}
          </button>
        ))}
        <Picker value={other} aria-label="Other base model" searchable options={others.map((b) => ({ value: b, label: b }))} onChange={(b) => put("base", b)}
          trigger={() => <Quiet on={!!other}>{other || "Other"}</Quiet>} />
        <div className="ml-auto">
          <Picker value={sort} aria-label="Sort" align="right" options={SORTS} onChange={(s) => put("sort", s)}
            trigger={({ label }) => <Quiet>{label}</Quiet>} />
        </div>
      </div>
      {query.isError && !items.length ? (
        <EmptyState icon={Boxes} title={errorText(query.error)} actions={<Button onClick={() => void query.refetch()}>Try again</Button>} />
      ) : query.isPending ? (
        <div className={TILES} aria-busy="true" aria-label="Loading">
          {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-none" />)}
        </div>
      ) : (
        <>
          {items.length > 0 ? <div ref={top} className={TILES}>{items.map((m) => <CivitaiTile key={m.id} model={m} />)}</div>
            : !query.hasNextPage && <p className="py-10 text-center text-sm text-faint">No match</p>}
          <PageEnd query={query} />
        </>
      )}
    </>
  );
}

const Quiet = ({ on, children }: { on?: boolean; children: React.ReactNode }) => (
  <span className={cn("inline-flex items-center gap-1 transition-colors hover:text-neutral-100", on ? "text-neutral-50" : "text-muted")}>{children}<ChevronDown size={14} /></span>
);
