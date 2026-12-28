import { useState } from "react";
import { Boxes } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { useReturnScroll } from "@/hooks/useReturnScroll";
import { errorText } from "@/lib/api";
import { TILES } from "@/features/generate/components/models/ModelTile";
import { useCatalogueList, useLinks, type CivitaiKind } from "../lib/civitai";
import { useCatalogueState, type CatalogueState } from "../hooks/useCatalogueState";
import { CatalogueFilters } from "./CatalogueFilters";
import { CatalogueSearch } from "./CatalogueSearch";
import { CivitaiTile } from "./CivitaiTile";
import { LinkingBar } from "./Linking";
import { PageEnd } from "./PageEnd";
import { Shelves } from "./Shelves";

/** CivitAI's models of one kind: rows to browse, and once something is looked
 * for or narrowed down, what was found with its filters beside it. */
export function Catalogue({ kind, search, onSearch }: { kind: CivitaiKind; search: string; onSearch: (v: string) => void }) {
  const s = useCatalogueState(kind, search);
  useLinks();
  const [filters, setFilters] = useState(false);
  return (
    <>
      <LinkingBar />
      {/* One box over both, so typing its first letter keeps it. */}
      <div className="mb-4 flex gap-2">
        <CatalogueSearch kind={kind} base={s.query.base} value={search} onChange={onSearch} />
        {!s.browsing && <Button className="h-11 lg:hidden" aria-expanded={filters} onClick={() => setFilters(!filters)}>Filters</Button>}
      </div>
      {s.browsing ? <Shelves s={s} /> : (
        <div className="gap-6 lg:flex">
          <CatalogueFilters s={s} open={filters} onBrowse={() => { onSearch(""); s.browse(); }} />
          <div className="min-w-0 flex-1"><Results s={s} /></div>
        </div>
      )}
    </>
  );
}

function Results({ s }: { s: CatalogueState }) {
  const { query, items } = useCatalogueList(s.query, s.ready);
  const top = useReturnScroll(items.length > 0);
  if (query.isError && !items.length) return <EmptyState icon={Boxes} title={errorText(query.error)} actions={<Button onClick={() => void query.refetch()}>Try again</Button>} />;
  if (query.isPending) {
    return (
      <div className={TILES} aria-busy="true" aria-label="Loading">
        {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-none" />)}
      </div>
    );
  }
  return (
    <>
      {items.length > 0 ? <div ref={top} className={TILES}>{items.map((m) => <CivitaiTile key={m.id} model={m} />)}</div>
        : !query.hasNextPage && <p className="py-10 text-center text-sm text-faint">No match</p>}
      <PageEnd query={query} />
    </>
  );
}
