import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button, Picker } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Carousel, rowHeight, rowItem } from "@/features/generate/components/models/Carousel";
import { shapeOf } from "@/features/generate/lib/modelPage";
import { useCivitaiImages, type CivitaiImage, type CivitaiModel, type CivitaiVersion, type ImageSort } from "../../lib/civitai";
import { ImageDialog } from "../ImageDialog";
import { PageEnd } from "../PageEnd";
import { Reactions } from "../parts";

type ImagesQuery = ReturnType<typeof useCivitaiImages>;
const useImageList = ({ data }: ImagesQuery) =>
  useMemo(() => [...new Map((data?.pages ?? []).flatMap((p) => p.items).map((i) => [i.id, i])).values()], [data]);

/** One of `items` opened large, stepped through with more loaded ahead. */
function useImageDialog(items: CivitaiImage[], version: number, { hasNextPage, isFetchingNextPage, fetchNextPage }: ImagesQuery) {
  const [at, show] = useState<number | null>(null);
  const index = items.findIndex((i) => i.id === at);
  const step = useCallback((by: 1 | -1) => {
    const next = items[index + by];
    if (next) show(next.id);
    if (by > 0 && index + 6 > items.length && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [items, index, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const dialog = index >= 0 && <ImageDialog image={items[index]} version={version} first={!index} last={index === items.length - 1} onClose={() => show(null)} onStep={step} />;
  return { show, dialog };
}

/** How many pages of its images are looked at for one that may show. */
const SEEK = 5;
const NOTHING_SAID = { likes: 0, hearts: 0, prompt: null, negative: null, hidden_spans: { prompt: [], negative: [] }, resources: [], settings: { sampler: null, steps: null, cfg: null, seed: null, size: null } };

/** The images its maker shows a version with, then those people made with it,
 * for as long as it is scrolled. */
export function Showcase({ model, version, strip }: { model: CivitaiModel; version: CivitaiVersion; /** Lower, one of the page's rows. */ strip?: boolean }) {
  const by = model.creator?.name ?? null;
  // The version's own don't say what they were made with; these do.
  const makers = useImageList(useCivitaiImages(version.id, "newest", by));
  const query = useCivitaiImages(version.id, "reactions");
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const people = useImageList(query);
  const items = useMemo(() => {
    const said = new Map([...people, ...makers].map((i) => [i.id, i]));
    // One whose address doesn't say which it is only shows: below zero.
    const own = version.images.map((p, n): CivitaiImage => (p.id != null && said.get(p.id)) || { ...NOTHING_SAID, ...p, id: p.id ?? -1 - n, by, page: `${model.url.replace(/\/models\/.*/, "")}/images/${p.id}` });
    return [...new Map([...own, ...(own.length ? makers : []), ...people].map((i) => [i.id, i])).values()];
  }, [version.images, makers, people, by, model.url]);
  const { show, dialog } = useImageDialog(useMemo(() => items.filter((i) => i.id > 0), [items]), version.id, query);
  // Nothing on its first pages may show: a few more are looked at.
  const seeking = !items.length && !!strip && hasNextPage && !isFetchNextPageError && (query.data?.pages.length ?? 0) < SEEK;
  useEffect(() => { if (seeking && !isFetchingNextPage) void fetchNextPage(); }, [seeking, isFetchingNextPage, fetchNextPage]);
  if (!items.length) {
    if (!strip) return null;
    if (query.isError) return <p className="flex items-center gap-3 text-sm text-muted">{errorText(query.error)} <Button size="sm" onClick={() => void (isFetchNextPageError ? fetchNextPage() : query.refetch())}>Try again</Button></p>;
    return query.isPending || seeking ? <Skeleton className={cn("w-full rounded-xl", rowHeight(strip))} /> : <p className="text-sm text-muted">No images to show</p>;
  }
  return (
    <>
      <Carousel label="Images of this version" strip={strip} count={items.length} onNearEnd={() => { if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage(); }}>
        {items.map((i, n) => {
          const img = <img src={i.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />;
          const as = { style: { aspectRatio: shapeOf(i) }, className: rowItem(strip) };
          return i.id > 0 ? <button key={i.id} type="button" aria-label={`Open image ${n + 1}`} onClick={() => show(i.id)} {...as}>{img}</button> : <div key={i.id} {...as}>{img}</div>;
        })}
        {isFetchNextPageError && <div className="grid w-40 shrink-0 place-items-center"><Button size="sm" onClick={() => void fetchNextPage()}>Load more</Button></div>}
      </Carousel>
      {dialog}
    </>
  );
}

/** The grid of them, until they are there. */
export const ImagesLoading = () => <div className={GRID} aria-busy="true">{Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-lg" />)}</div>;

const IMAGE_SORTS: { value: ImageSort; label: string }[] = [{ value: "reactions", label: "Most reactions" }, { value: "newest", label: "Newest" }];

/** What people made with a version. */
export function PeopleImages({ version, heading }: { version: number; /** In place of its title. */ heading?: ReactNode }) {
  const [sort, setSort] = useState<ImageSort>("reactions");
  const query = useCivitaiImages(version, sort);
  const { hasNextPage } = query;
  const items = useImageList(query);
  const { show, dialog } = useImageDialog(items, version, query);
  return (
    <section aria-label="Images">
      <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {heading ?? <h2 className="font-semibold text-neutral-100">Images</h2>}
        <Picker value={sort} aria-label="Sort images" align="right" options={IMAGE_SORTS} onChange={(s) => setSort(s as ImageSort)}
          trigger={({ label }) => <span className="flex items-center gap-1 text-sm text-muted hover:text-neutral-100">{label}<ChevronDown size={14} /></span>} />
      </div>
      {query.isError && !items.length ? <p className="py-10 text-center text-sm text-muted">{errorText(query.error)}</p>
        : query.isPending ? <ImagesLoading />
        : !items.length && !hasNextPage ? <p className="py-10 text-center text-sm text-faint">No images to show</p>
        : (
          <div className={GRID}>
            {items.map((i) => (
              <button key={i.id} type="button" aria-label={i.by ? `Image by ${i.by}` : "Image"} onClick={() => show(i.id)}
                className="group relative aspect-[2/3] overflow-hidden rounded-lg bg-surface outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
                <img src={i.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover transition-[filter] group-hover:brightness-110" />
                <span className="absolute inset-x-0 bottom-0 flex bg-gradient-to-t from-black/80 to-transparent px-2.5 pb-2 pt-10 text-neutral-200"><Reactions likes={i.likes} hearts={i.hearts} /></span>
              </button>
            ))}
          </div>
        )}
      <PageEnd query={query} />
      {dialog}
    </section>
  );
}

const GRID = "grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(17rem,1fr))]";
