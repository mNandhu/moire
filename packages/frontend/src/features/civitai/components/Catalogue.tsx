import { useState } from "react";
import { Boxes, ChevronDown, ChevronLeft, SlidersHorizontal } from "lucide-react";
import { Button, EmptyState, Picker } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useReturnScroll } from "@/hooks/useReturnScroll";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { TILES } from "@/features/generate/components/models/ModelTile";
import { PERIODS, useCatalogueList, useLinks, type CivitaiKind } from "../lib/civitai";
import { useCatalogueState, type CatalogueState } from "../hooks/useCatalogueState";
import { CatalogueFilters } from "./CatalogueFilters";
import { CatalogueSearch } from "./CatalogueSearch";
import { BasePicker } from "./Choice";
import { CivitaiTile } from "./CivitaiTile";
import { LinkingBar } from "./Linking";
import { PageEnd } from "./PageEnd";
import { Shelves } from "./Shelves";

/** CivitAI's models of one kind: rows to browse, and once something is looked
 * for or narrowed down, what was found with its filters beside it. */
export function Catalogue({ kind }: { kind: CivitaiKind }) {
  const s = useCatalogueState(kind);
  useLinks();
  // Beside the results where there is room, until it is closed there.
  const wide = useMediaQuery("(min-width: 1024px)");
  const [asked, setAsked] = useState<boolean | null>(null);
  const open = !s.browsing && (asked ?? wide);
  return (
    <>
      <LinkingBar />
      <div className="mb-4 flex gap-2">
        <Button className="h-11 max-sm:w-11 max-sm:px-0" aria-expanded={open} onClick={() => { setAsked(!open); if (s.browsing) s.search(""); }}>
          <SlidersHorizontal size={16} /> <span className="max-sm:sr-only">Filters</span>{s.narrowed > 0 && <span className="tabular-nums text-brand-300 max-sm:sr-only">{s.narrowed}</span>}
        </Button>
        {/* The panel has its own list of them. */}
        <CatalogueSearch s={s} end={!open && <BasePicker s={s} />} />
      </div>
      {s.browsing ? <Shelves s={s} /> : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            <button type="button" onClick={s.browse} className="-ml-1 inline-flex min-h-9 items-center gap-1 text-muted hover:text-neutral-100"><ChevronLeft size={16} /> Browse</button>
            {s.narrowed > 0 && <button type="button" onClick={s.clear} className="min-h-9 text-muted hover:text-neutral-100">Clear filters</button>}
            <span className="ml-auto flex items-center gap-5">
              <Pick label="Period" value={s.query.period ?? ""} options={[{ value: "", label: "All time" }, ...PERIODS]} onChange={(period) => s.put({ period: period || null, view: "all" })} />
              <Pick label="Sort" value={s.sort} options={s.sorts} onChange={(sort) => s.put({ sort })} />
            </span>
          </div>
          <div className="gap-6 lg:flex">
            {open && <CatalogueFilters s={s} />}
            <div className="min-w-0 flex-1"><Results s={s} /></div>
          </div>
        </>
      )}
    </>
  );
}

const Pick = ({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) => (
  <Picker value={value} aria-label={label} align="right" searchable={false} options={options} onChange={onChange}
    trigger={({ open, label: said }) => <span className="flex min-h-9 items-center gap-1 text-neutral-200 hover:text-white">{said}<ChevronDown size={14} className={cn("text-faint transition-transform", open && "rotate-180")} /></span>} />
);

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
