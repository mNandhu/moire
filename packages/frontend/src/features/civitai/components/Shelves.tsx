import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronLeft, ChevronRight, Download, Flame, Sparkles, Star, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { useReturnScroll } from "@/hooks/useReturnScroll";
import { errorText } from "@/lib/api";
import { scrollParent } from "@/lib/dom";
import { useCatalogueList, type CatalogueQuery, type CivitaiKind } from "../lib/civitai";
import { CATEGORY_ICONS } from "../lib/categoryIcons";
import type { CatalogueState } from "../hooks/useCatalogueState";
import { CivitaiTile } from "./CivitaiTile";

/** A row of the catalogue: what it asks for, and `put`, the same in the
 * address for all of it. */
type Row = { title: string; Icon?: LucideIcon; put: Record<string, string>; query: Partial<CatalogueQuery> };
const WEEK: Row = { title: "Popular this week", Icon: Flame, put: { period: "week" }, query: { period: "week" } };
const MOST: Row = { title: "Most downloaded", Icon: Download, put: { sort: "downloads" }, query: {} };
const NEW: Row = { title: "New", Icon: Sparkles, put: { sort: "newest" }, query: { sort: "newest" } };
const forA = (tag: string, title: string): Row => ({ title, Icon: CATEGORY_ICONS[tag], put: { tag }, query: { tag } });
const ROWS: Record<CivitaiKind, Row[]> = {
  lora: [WEEK, forA("style", "Styles"), forA("character", "Characters"), forA("clothing", "Clothing"), forA("poses", "Poses"), forA("background", "Backgrounds"), NEW],
  checkpoint: [WEEK, MOST, { title: "Highest rated this month", Icon: Star, put: { sort: "rating", period: "month" }, query: { sort: "rating", period: "month" } }, NEW],
  embedding: [MOST, NEW],
};
/** Where the catalogue starts: a row of each kind of thing there is. */
export function Shelves({ s }: { s: CatalogueState }) {
  const top = useReturnScroll(s.ready);
  return (
    <div ref={top} className="space-y-8">{ROWS[s.query.kind].map((r) => <Shelf key={`${s.base} ${r.title}`} s={s} row={r} />)}</div>
  );
}

/** How far along each row was left, by history entry. */
const lefts = new Map<string, number>();

function Shelf({ s, row }: { s: CatalogueState; row: Row }) {
  const box = useRef<HTMLElement>(null), tiles = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    // The margin only widens the root, so the root has to be what scrolls.
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setNear(true); }, { root: scrollParent(box.current), rootMargin: "800px 0px" });
    if (box.current) io.observe(box.current);
    return () => io.disconnect();
  }, []);
  const { query, items } = useCatalogueList({ ...s.query, q: "", sort: "downloads", ...row.query }, s.ready && near);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const at = `${useLocation().key} ${row.title}`;
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = tiles.current;
    if (!el) return;
    const left = el.scrollLeft > 4, right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    // Scrolled along, it goes on.
    if (el.scrollLeft > 4 && el.scrollWidth - el.scrollLeft < 3 * el.clientWidth && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const filled = items.length > 0;
  // Once: set while it is scrolling, it would stop there.
  useLayoutEffect(() => {
    if (filled && tiles.current) tiles.current.scrollLeft = lefts.get(at) ?? tiles.current.scrollLeft;
  }, [filled, at]);
  useLayoutEffect(() => {
    const el = tiles.current;
    if (!filled || !el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [filled, at, measure]);
  if (query.isSuccess && !filled) return null;
  const move = (by: 1 | -1) => tiles.current?.scrollBy({ left: by * tiles.current.clientWidth * 0.85, behavior: "smooth" });
  return (
    <section ref={box} aria-label={row.title}>
      <div className="mb-2 flex min-h-8 items-center gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-neutral-100">{row.Icon && <row.Icon size={17} aria-hidden className="shrink-0 text-brand-300" />}{row.title}</h2>
        <button type="button" aria-label={`See all: ${row.title}`} onClick={() => s.put({ ...row.put, view: "all" }, true)} className="min-h-8 text-sm text-muted hover:text-neutral-100">See all</button>
        <span className="ml-auto flex [@media(hover:none)]:hidden">
          <Button size="iconSm" variant="ghost" aria-label={`${row.title}, back`} disabled={!more.left} onClick={() => move(-1)}><ChevronLeft size={16} /></Button>
          <Button size="iconSm" variant="ghost" aria-label={`${row.title}, further`} disabled={!more.right} onClick={() => move(1)}><ChevronRight size={16} /></Button>
        </span>
      </div>
      {query.isError && !filled ? (
        <p className="flex items-center gap-3 text-sm text-muted">{errorText(query.error)} <Button size="sm" onClick={() => void query.refetch()}>Try again</Button></p>
      ) : (
        <div ref={tiles} aria-busy={!filled} onScroll={(e) => { lefts.set(at, e.currentTarget.scrollLeft); measure(); }} className="flex gap-2 overflow-x-auto [scrollbar-width:none]">
          {filled ? [...items.map((m) => <div key={m.id} className="w-40 shrink-0 sm:w-56"><CivitaiTile model={m} /></div>),
            isFetchNextPageError && <div key="again" className="grid w-40 shrink-0 place-items-center"><Button size="sm" onClick={() => void fetchNextPage()}>Load more</Button></div>]
            : Array.from({ length: 8 }, (_, i) => <div key={i} className="w-40 shrink-0 sm:w-56"><Skeleton className="aspect-[2/3] rounded-none" /></div>)}
        </div>
      )}
    </section>
  );
}
