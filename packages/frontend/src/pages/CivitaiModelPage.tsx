import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Boxes, Check, ChevronDown, Copy, ExternalLink } from "lucide-react";
import { PageHeader } from "@/app/components/PageHeader";
import { Button, ButtonLink, EmptyState, Picker, Tooltip } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCopy } from "@/hooks/useCopy";
import { isNotFound, errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useAmbientTint } from "@/lib/ambient";
import { ambientPalette } from "@/lib/blurhash";
import { formatBytes } from "@/lib/format";
import { catalogueHref, useCivitaiImages, useCivitaiModel, useCivitaiOn, useLinks, makerHref, type CivitaiImage, type CivitaiModel, type CivitaiVersion, type FromList, type ImageSort, type RichNode } from "@/features/civitai/lib/civitai";
import { Creator, Metrics, Reactions, Rich } from "@/features/civitai/components/parts";
import { ImageDialog } from "@/features/civitai/components/ImageDialog";
import { LinkingBar, LinkVersion } from "@/features/civitai/components/Linking";
import { useLinking } from "@/features/civitai/hooks/useLinking";
import { DownloadModel } from "@/features/civitai/components/DownloadModel";
import { useDownloads } from "@/features/generate/lib/downloads";
import { PageEnd } from "@/features/civitai/components/PageEnd";
import { Carousel, ROW_ITEM } from "@/features/generate/components/models/Carousel";
import { PanelSection, Row, Rows } from "@/features/generate/components/models/PanelSection";
import { UseInGenerate } from "@/features/generate/components/models/UseInGenerate";
import { useModelPage } from "@/features/generate/lib/generate";
import { modelHref, shapeOf } from "@/features/generate/lib/modelPage";

/** From this many versions, they are also in a list that can be searched. */
const MANY = 7;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** One of CivitAI's models: a version at a time, its images, what its maker
 * says of it, and what people made with it. */
export default function CivitaiModelPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const on = useCivitaiOn();
  useLinks();
  const { data: model, error } = useCivitaiModel(id, on);
  const wanted = Number(params.get("version"));
  const version = model?.versions.find((v) => v.id === wanted) ?? model?.versions[0];
  const kind = model?.kind ?? "checkpoint";
  // Opened from the list, it leads back to it: the search and how far down.
  const from = useLocation().state as FromList | null;
  const navigate = useNavigate();
  const back = from?.list ?? catalogueHref(kind);
  const goBack = (e: React.MouseEvent) => {
    if (!from?.list || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void navigate(-1);
  };
  return (
    <>
      <PageHeader title={model?.name ?? "CivitAI"} width="wide" back={{ to: back, label: "Models", onClick: goBack }}
        actions={model && <a href={version ? `${model.url}?modelVersionId=${version.id}` : model.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 text-sm text-muted hover:text-neutral-100"><ExternalLink size={14} /> <span className="max-md:sr-only">Open on CivitAI</span></a>} />
      <div className="mx-auto max-w-screen-2xl px-4 py-6 md:px-6">
        {on === false ? <EmptyState icon={Boxes} title="CivitAI is turned off" actions={<ButtonLink to="/settings?section=comfyui#civitai">CivitAI settings</ButtonLink>} />
          : error ? <EmptyState icon={Boxes} title={isNotFound(error) ? "CivitAI no longer has this model" : errorText(error)} actions={<ButtonLink to={back}>Back to CivitAI</ButtonLink>} />
          : !model ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-64" /><Skeleton className="h-[26rem] w-full rounded-xl sm:h-[clamp(26rem,64vh,42rem)]" /></div>
          : (
            <>
              <LinkingBar />
              <Intro model={model} version={version} />
              {version ? <>
                <Versions versions={model.versions} at={version} onPick={(v) => setParams((p) => { p.set("version", String(v)); return p; }, { replace: true, state: from })} />
                <Version key={version.id} model={model} version={version} />
              </> : <EmptyState icon={Boxes} title="No versions to show" />}
            </>
          )}
      </div>
    </>
  );
}

function Intro({ model, version }: { model: CivitaiModel; version?: CivitaiVersion }) {
  const newest = model.versions.map((v) => v.published).filter((d): d is string => !!d).sort().pop();
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <h2 className="text-3xl font-semibold leading-tight tracking-tight text-neutral-50 [overflow-wrap:anywhere]">{model.name}</h2>
        <Metrics stats={model.stats} large />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted">
        {[model.creator && <Link key="by" to={makerHref(model.kind ?? "checkpoint", model.creator.name)} className="flex text-neutral-200 hover:text-white"><Creator creator={model.creator} size={24} /></Link>, version?.base, newest && `Updated ${day(newest)}`]
          .filter(Boolean).map((part, i) => <span key={i} className="inline-flex items-center gap-2">{i > 0 && <span aria-hidden>·</span>}{part}</span>)}
      </p>
    </div>
  );
}

function Versions({ versions, at, onPick }: { versions: CivitaiVersion[]; at: CivitaiVersion; onPick: (id: number) => void }) {
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = current.current, row = el?.parentElement;
    if (el && row) row.scrollLeft = Math.max(0, el.offsetLeft - row.offsetLeft - row.clientWidth / 3);
  }, [at.id]);
  return (
    <div className="mb-5 mt-3 flex items-stretch gap-6 border-b border-line">
      <div role="tablist" aria-label="Versions" className="-mb-px flex min-w-0 flex-1 gap-6 overflow-x-auto [scrollbar-width:none]">
        {versions.map((v) => {
          const on = v.id === at.id;
          return (
            <button key={v.id} ref={on ? current : undefined} type="button" role="tab" aria-selected={on} onClick={() => onPick(v.id)}
              className={cn("flex h-11 shrink-0 items-center gap-1.5 border-b-2 text-sm transition-colors", on ? "border-brand-500 font-medium text-neutral-50" : "border-transparent text-muted hover:text-neutral-100")}>
              <span className="max-w-56 truncate">{v.name}</span>
              {v.file && <><Check size={13} aria-hidden /><span className="sr-only">Installed</span></>}
            </button>
          );
        })}
      </div>
      {versions.length >= MANY && (
        <Picker value={String(at.id)} aria-label="All versions" align="right" searchable onChange={(v) => onPick(Number(v))}
          options={versions.map((v) => ({ value: String(v.id), label: v.name, detail: v.base ?? undefined, hint: v.file ? <Check size={13} aria-label="Installed" /> : undefined }))}
          trigger={() => <span className="flex h-11 items-center gap-1 text-sm text-muted hover:text-neutral-100">{versions.length} versions<ChevronDown size={14} /></span>} />
      )}
    </div>
  );
}

function Version({ model, version }: { model: CivitaiModel; version: CivitaiVersion }) {
  const copy = useCopy();
  const { file } = version;
  const downloads = useDownloads(!file);
  // Lit by its first image, as an installed model's page is.
  const light = version.images[0]?.blurhash;
  useAmbientTint(useMemo(() => (light ? ambientPalette([light]) : []), [light]));
  const linking = useLinking();
  const main = !model.kind ? null
    : linking?.kind === model.kind ? <LinkVersion target={linking} version={version.id} />
    : file ? <UseInstalled kind={model.kind} file={file} />
    : version.save_as ? <DownloadModel key={version.id} kind={model.kind} version={version} file={version.save_as} download={downloads?.find((d) => d.version_id === version.id)} />
    : null;
  return (
    <>
      <div className="flex flex-col gap-8 lg:flex-row">
        <div className="min-w-0 flex-1 space-y-8">
          <Showcase model={model} version={version} />
          {main && <div className="lg:hidden">{main}</div>}
          {version.description.length > 0 && <About title="About this version" nodes={version.description} />}
          {model.description.length > 0 && <About title="About this model" nodes={model.description} />}
        </div>
        <aside aria-label="Details" className="h-max divide-y divide-line rounded-xl border border-white/5 bg-surface shadow-panel lg:w-80 lg:shrink-0">
          {main && <div className="hidden p-4 lg:block">{main}</div>}
          <PanelSection title="Details">
            <Rows>
              {file && model.kind && <Row label="Installed"><Link to={modelHref(model.kind, file)} className="hover:text-white hover:underline">See its page</Link></Row>}
              {version.size && <Row label="Size">{formatBytes(version.size)}</Row>}
              {version.base && <Row label="Base model">{version.base}</Row>}
              {version.early_until && <Row label="Early access"><span className="text-amber-300">Until {day(version.early_until)}</span></Row>}
              {version.published && <Row label="Published">{day(version.published)}</Row>}
              <Row label="Downloads">{version.stats.downloads.toLocaleString()}</Row>
              <Row label="Likes">{version.stats.likes.toLocaleString()}</Row>
            </Rows>
          </PanelSection>
          {version.words.length > 0 && (
            <PanelSection title="Trigger words" action={<Tooltip content="Copy" bubble><Button size="iconSm" variant="ghost" aria-label="Copy trigger words" onClick={() => void copy(version.words.join(", "), "Copied")}><Copy size={14} /></Button></Tooltip>}>
              <p className="p-4 text-sm text-neutral-200 [overflow-wrap:anywhere]">{version.words.join(", ")}</p>
            </PanelSection>
          )}
        </aside>
      </div>
      <Images version={version.id} />
    </>
  );
}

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

const NOTHING_SAID = { likes: 0, hearts: 0, prompt: null, negative: null, hidden_spans: { prompt: [], negative: [] }, resources: [], settings: { sampler: null, steps: null, cfg: null, seed: null, size: null } };

/** The images its maker shows a version with, then those people made with it,
 * for as long as it is scrolled. */
function Showcase({ model, version }: { model: CivitaiModel; version: CivitaiVersion }) {
  const by = model.creator?.name ?? null;
  // The version's own don't say what they were made with; these do.
  const makers = useImageList(useCivitaiImages(version.id, "newest", by));
  const query = useCivitaiImages(version.id, "reactions");
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const people = useImageList(query);
  const items = useMemo(() => {
    const said = new Map([...people, ...makers].map((i) => [i.id, i]));
    const own = version.images.flatMap((p): CivitaiImage[] => (p.id == null ? [] : [said.get(p.id) ?? { ...NOTHING_SAID, ...p, id: p.id, by, page: `${model.url.replace(/\/models\/.*/, "")}/images/${p.id}` }]));
    return [...new Map([...own, ...(own.length ? makers : []), ...people].map((i) => [i.id, i])).values()];
  }, [version.images, makers, people, by, model.url]);
  const { show, dialog } = useImageDialog(items, version.id, query);
  if (!items.length) return null;
  return (
    <>
      <Carousel label="Images of this version" count={items.length} onNearEnd={() => { if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage(); }}>
        {items.map((i, n) => (
          <button key={i.id} type="button" aria-label={`Open image ${n + 1}`} onClick={() => show(i.id)} style={{ aspectRatio: shapeOf(i) }} className={ROW_ITEM}>
            <img src={i.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
          </button>
        ))}
        {isFetchNextPageError && <div className="grid w-40 shrink-0 place-items-center"><Button size="sm" onClick={() => void fetchNextPage()}>Load more</Button></div>}
      </Carousel>
      {dialog}
    </>
  );
}

function UseInstalled({ kind, file }: { kind: NonNullable<CivitaiModel["kind"]>; file: string }) {
  const { data: page } = useModelPage(kind, file);
  return page ? <UseInGenerate kind={kind} file={file} page={page} /> : <Skeleton className="h-11 w-full rounded-lg" />;
}

/** What its maker wrote, folded when it is long. */
function About({ title, nodes }: { title: string; nodes: RichNode[] }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > 340);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [nodes]);
  const folded = long && !open;
  return (
    <section aria-label={title}>
      <h2 className="mb-3 font-semibold text-neutral-100">{title}</h2>
      <div className={cn(folded && "max-h-72 overflow-hidden [mask-image:linear-gradient(black_75%,transparent)]")}
        // A link tabbed to under the fold opens it.
        onFocus={(e) => { if (folded && (e.target as HTMLElement).offsetTop > 250) setOpen(true); }}>
        <div ref={body} className="relative max-w-3xl text-sm leading-relaxed text-neutral-300 [overflow-wrap:anywhere]"><Rich nodes={nodes} /></div>
      </div>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 inline-flex min-h-8 items-center gap-1 text-sm text-muted hover:text-neutral-100">{open ? "Show less" : "Show more"}<ChevronDown size={14} className={cn(open && "rotate-180")} /></button>}
    </section>
  );
}

const IMAGE_SORTS: { value: ImageSort; label: string }[] = [{ value: "reactions", label: "Most reactions" }, { value: "newest", label: "Newest" }];

/** What people made with a version. */
function Images({ version }: { version: number }) {
  const [sort, setSort] = useState<ImageSort>("reactions");
  const query = useCivitaiImages(version, sort);
  const { hasNextPage } = query;
  const items = useImageList(query);
  const { show, dialog } = useImageDialog(items, version, query);
  return (
    <section aria-label="Images" className="mt-9">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold text-neutral-100">Images</h2>
        <Picker value={sort} aria-label="Sort images" align="right" options={IMAGE_SORTS} onChange={(s) => setSort(s as ImageSort)}
          trigger={({ label }) => <span className="flex items-center gap-1 text-sm text-muted hover:text-neutral-100">{label}<ChevronDown size={14} /></span>} />
      </div>
      {query.isError && !items.length ? <p className="py-10 text-center text-sm text-muted">{errorText(query.error)}</p>
        : query.isPending ? <div className={GRID} aria-busy="true">{Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-lg" />)}</div>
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
