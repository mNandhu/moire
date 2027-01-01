import { useDeferredValue, useRef, useState, type DragEvent, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Columns2, ImagePlus, ImageUpscale, Replace, Sparkles, X } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button, Input } from "@/components/ui";
import { FieldHelp } from "@/components/ui/FieldHelp";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { compareHref } from "@/features/compare/lib/compareUrl";
import { ImageLink } from "@/features/images/components/ImageLink";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { useImageFeed } from "@/features/images/hooks/useImageFeed";
import { fetchImage, imageDocKey } from "@/features/images/lib/imageApi";
import { DEFAULT_FILTERS, imageHref } from "@/features/images/lib/imageFilter";
import { errorText } from "@/lib/api";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { cn } from "@/lib/cn";
import { useCancelBatch } from "../hooks/useBatchActions";
import { fetchStart, profilesQuery, remixKey, useBatchesFrom, useComfySettings, useComfyStatus, useGenerators, useLiveBatches, type Generator } from "../lib/generate";
import { loadDraft, replaceDraft } from "../lib/generateDraft";
import type { GenerateForm, StartImage } from "../lib/generateForm";
import { keepSetup } from "../lib/generateModes";
import { runBarOf } from "../lib/generatorRunBar";
import { MAKE_PART } from "../lib/makeBar";
import { madeInPrivate } from "../lib/madeInPrivate";
import { useBatchesInView } from "../lib/runInView";
import { givenImage } from "../lib/pictures";
import { canGrow, formFromStart, scalesOf, sizeAt, START_DENOISE, startNote, startsFor, startSize, startTarget, takesOf, withStart, type Size, type StartKind, type Take } from "../lib/startImage";
import { remixTarget, type RemixState } from "./Remix";

type Pick = { id: string; width?: number | null; height?: number | null };
type OnStart = (start: StartImage, size?: Size) => void;

const nameOf = (id: string) => id.split(/[/\\:]/).pop();

/** The library's images, newest first, or those a search finds. */
function Library({ pick }: { pick: (image: Pick) => void }) {
  const [q, setQ] = useState("");
  const asked = useDeferredValue(q.trim());
  const { items, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useImageFeed({ ...DEFAULT_FILTERS, q: asked }, 24);
  return (
    <div className="space-y-2">
      <Input aria-label="Search your images" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-80 overflow-y-auto">
        <div className="grid grid-cols-4 gap-1.5 p-0.5">
          {isLoading && Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="aspect-[3/4] rounded-lg" />)}
          {items.map((img) => (
            <button key={img._id} type="button" aria-label={`Start from ${nameOf(img._id)}`}
              onClick={() => pick({ id: img._id, width: img.width, height: img.height })}
              className="aspect-[3/4] overflow-hidden rounded-lg bg-canvas outline-none ring-brand-400 hover:ring-2 focus-visible:ring-2">
              <LibraryImage id={img._id} known={img.thumb_url} loading="lazy" className="object-cover" />
            </button>
          ))}
        </div>
        {!isLoading && !items.length && <p className="py-6 text-center text-muted">No images found</p>}
        {hasNextPage && <Button size="sm" variant="ghost" className="mt-1 w-full" pending={isFetchingNextPage} onClick={() => void fetchNextPage()}>More</Button>}
      </div>
    </div>
  );
}

/** The newest images, at hand before one is chosen. */
function Recent({ pick }: { pick: (image: Pick) => void }) {
  const { items } = useImageFeed(DEFAULT_FILTERS, 24);
  return (
    <div role="group" aria-label="Recent images" className="flex min-w-0 flex-1 gap-2 overflow-x-auto p-0.5 [mask-image:linear-gradient(to_right,#000_calc(100%-4rem),transparent)] [scrollbar-width:none]">
      {items.map((img) => (
        <button key={img._id} type="button" aria-label={`Start from ${nameOf(img._id)}`} onClick={() => pick({ id: img._id, width: img.width, height: img.height })}
          className="group h-[12.75rem] shrink-0 overflow-hidden rounded-xl bg-canvas outline-none ring-brand-400 hover:ring-2 focus-visible:ring-2"
          style={{ aspectRatio: img.width && img.height ? Math.min(1.5, Math.max(0.6, img.width / img.height)) : 0.75 }}>
          <LibraryImage id={img._id} known={img.thumb_url} loading="lazy" className="object-cover opacity-80 transition-opacity group-hover:opacity-100" />
        </button>
      ))}
      <span aria-hidden className="w-12 shrink-0" />
    </div>
  );
}

/** Choosing the starting image: the library in a panel at `anchor`, or one
 * dropped. Its shape is taken with it; the denoise stays. */
function useChooseStart(anchor: RefObject<HTMLElement | null>, denoise: number | undefined, onChange: OnStart) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const pick = (image: Pick) => {
    setOpen(false);
    onChange({ image: image.id, denoise: denoise ?? START_DENOISE }, startSize(image.width, image.height));
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("text/uri-list")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      setOver(false);
      const given = givenImage(e.dataTransfer);
      if (!given || given === "unreadable" || !("library" in given)) return;
      e.preventDefault();
      const id = given.library;
      // Its shape is asked for; without an answer the size stays.
      fetchImage(id).then((img) => pick({ id, width: img.width, height: img.height }), () => pick({ id }));
    },
  };
  const panel = (
    <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Choose a starting image" takeFocus className="w-96 p-2.5">
      <Library pick={pick} />
    </Popover>
  );
  return { open, over, drop, panel, pick, opens: { "aria-haspopup": "dialog", "aria-expanded": open, onClick: () => setOpen(!open) } as const };
}

const PILL = "inline-flex h-8 items-center gap-1.5 rounded-lg bg-black/60 px-2.5 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/80 [@media(pointer:coarse)]:h-10";

/** What came of the starting image, newest first, and what is being made of it
 * now. `shown`: the one in the New image's place, the newest until another is
 * picked, and again once there is a newer. */
function useTakes(of: string | undefined) {
  const { data: from = [] } = useBatchesFrom(of, TAKES);
  const { data: status } = useComfyStatus();
  const takes = takesOf(useLiveBatches(from.map((b) => b._id)).map((q) => q.data));
  const [picked, setPicked] = useState<{ id: string; newest: string } | null>(null);
  const newest = takes[0];
  const chosen = picked && newest?.out.image_id === picked.newest ? takes.find((t) => t.out.image_id === picked.id) : undefined;
  return {
    takes,
    batches: from.map((b) => b._id),
    shown: chosen ?? newest,
    pick: (t: Take) => setPicked({ id: t.out.image_id, newest: newest.out.image_id }),
    going: status?.active.find((a) => from.some((b) => b._id === a._id)),
    failed: from[0]?.state === "failed" ? from[0]._id : null,
  };
}
type Takes = ReturnType<typeof useTakes>;

/** Batches of one starting image that are looked at. */
const TAKES = 12;

function CancelTake({ id }: { id: number }) {
  const cancel = useCancelBatch(id);
  return <button type="button" disabled={cancel.isPending} onClick={() => cancel.mutate()} className={cn(PILL, "mt-1")}>Cancel</button>;
}

/** Where the new image goes: the one made, or its place in the shape it will
 * have. While the next is made, how far it is lies over it. */
function StartResult({ of, size, takes: { shown, going, failed, batches }, onUse }: { of: string; size: Size; takes: Takes; /** It becomes the starting image, at its own size. */ onUse: (image: string, size?: Size) => void }) {
  const place = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useBatchesInView(batches, place);
  const out = shown?.out;
  const shape = out?.width && out.height ? { width: out.width, height: out.height } : size;
  const share = going?.progress?.max ? going.progress.value / going.progress.max : 0;
  return (
    <div ref={place} role="group" aria-label="New image" style={{ "--ratio": shape.width / shape.height } as React.CSSProperties}
      className={cn("start-stage-image start-stage-new relative overflow-hidden rounded-xl", out ? "bg-canvas/60 shadow-panel" : "border border-dashed border-white/20 bg-canvas/30")}>
      {out ? (
        <>
          <ImageLink to={imageHref(out.image_id)} state={withBackgroundLocation(location)} aria-label="Open the new image" className="block h-full w-full">
            <LibraryImage key={out.image_id} id={out.image_id} known={out.thumb_url} size="original" className={cn("object-cover transition-opacity", going && "opacity-40")} />
          </ImageLink>
          <Link to={compareHref([of, out.image_id])} aria-label="Compare with the starting image" className={cn(PILL, "absolute right-2 top-2")}>
            <Columns2 size={13} /><span className="start-stage-word">Compare</span>
          </Link>
          {!going && !failed && (
            <button type="button" aria-label="Use as original" onClick={() => onUse(out.image_id, out.width && out.height ? sizeAt(shape, 1) : undefined)} className={cn(PILL, "absolute bottom-2 left-2")}>
              <ArrowLeft size={13} /><span className="start-stage-word">Use as original</span>
            </button>
          )}
        </>
      ) : !going && !failed && (
        <span aria-hidden className="grid h-full place-items-center text-neutral-500"><Sparkles size={22} /></span>
      )}
      {going ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-sm font-medium tabular-nums text-white">
          <span role="status">{going.running ? (share > 0 ? `${Math.round(share * 100)}%` : "Starting") : "Queued"}</span>
          <span className="h-1 w-3/5 overflow-hidden rounded-full bg-white/20"><span className="block h-full rounded-full bg-brand-400 transition-[width]" style={{ width: `${share * 100}%` }} /></span>
          <CancelTake key={going._id} id={going._id} />
        </div>
      ) : failed && (
        <Link to={`/generations/${failed}`} className={cn(PILL, "absolute inset-x-2 bottom-2 justify-center text-amber-200")}>Failed: see why</Link>
      )}
    </div>
  );
}

/** The tries so far, each at its denoise: pressed, one takes the New image's place. */
function TakeStrip({ takes: { takes, shown, pick } }: { takes: Takes }) {
  if (takes.length < 2) return null;
  return (
    <div role="group" aria-label="Made from this image" className="flex gap-2 overflow-x-auto px-4 pb-4 pt-0.5 [scrollbar-width:thin]">
      {takes.map((t) => (
        <button key={t.out.image_id} type="button" aria-pressed={t === shown} aria-label={`Denoise ${t.denoise}, ${t.out.width}×${t.out.height}`} onClick={() => pick(t)}
          className={cn("relative h-20 shrink-0 overflow-hidden rounded-lg bg-canvas outline-none transition-opacity first:ml-auto last:mr-auto focus-visible:ring-2 focus-visible:ring-brand-400",
            t !== shown && "opacity-70 hover:opacity-100")}
          style={{ aspectRatio: t.out.width && t.out.height ? t.out.width / t.out.height : 1 }}>
          <LibraryImage id={t.out.image_id} known={t.out.thumb_url} size="small" className={cn("object-cover", t === shown && "rounded-lg border-2 border-brand-400")} />
          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent pb-1 pt-3 text-center text-2xs font-medium tabular-nums text-white">{t.denoise}</span>
        </button>
      ))}
    </div>
  );
}

/** The head of the composer when the draft starts from an image: the image,
 * how large it is drawn again and how much of it is drawn anew, then what
 * came of it. Without one, the place to put it. */
export function StartStage({ form, setForm, gen, className }: {
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  gen: Generator | undefined;
  className?: string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const start = form.start ?? null;
  const sized = runBarOf(gen).size;
  const change = (next: StartImage | null, size?: Size) => setForm((f) => withStart(f, next, sized ? size : undefined));
  const choose = useChooseStart(anchor, start?.denoise, change);
  const { data: image } = useQuery({
    queryKey: imageDocKey(start?.image ?? ""),
    queryFn: ({ signal }) => fetchImage(start!.image, { signal }),
    enabled: !!start,
  });
  const takes = useTakes(start?.image);
  if (!gen) return null;
  if (!start) {
    return (
      <div ref={anchor} role="group" aria-label="Starting image" {...choose.drop} className={cn("flex gap-2 p-4", className)}>
        <button type="button" {...choose.opens}
          className={cn("flex h-52 w-44 shrink-0 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed text-sm font-medium transition-colors max-sm:w-32",
            choose.over ? "border-brand-400 bg-brand-500/15 text-neutral-50" : "border-white/25 bg-canvas/30 text-neutral-200 hover:border-brand-400 hover:bg-brand-500/10")}>
          <ImagePlus size={24} className="text-brand-400" />Start from an image
        </button>
        <Recent pick={choose.pick} />
        {choose.panel}
      </div>
    );
  }
  const own = image?.width && image.height ? { width: image.width, height: image.height } : null;
  // Its shape is the form's until it is known.
  const shape = own ?? { width: form.width, height: form.height };
  const scales = own && sized ? scalesOf(own, form) : null;
  const setDenoise = (denoise: number) => change({ ...start, denoise });
  return (
    <div ref={anchor} role="group" aria-label="Starting image" {...choose.drop}
      className={cn("start-stage relative isolate", className, choose.over && "ring-2 ring-inset ring-brand-400")}>
      {/* Its own colours behind it. */}
      <div aria-hidden className="absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
        <LibraryImage id={start.image} size="small" className="scale-125 object-cover opacity-40 blur-2xl saturate-150" />
        <div className="absolute inset-0 bg-gradient-to-b from-transparent via-surface/40 to-surface" />
      </div>
      <div className="start-stage-body" data-wide={shape.width > shape.height || undefined} style={{ "--ratio": shape.width / shape.height } as React.CSSProperties}>
        <div className="start-stage-image relative overflow-hidden rounded-xl bg-canvas/60 shadow-panel">
          <ImageLink to={imageHref(start.image)} state={withBackgroundLocation(location)} aria-label="Open the starting image" className="block h-full w-full">
            <LibraryImage id={start.image} known={image?.thumb_url} size="original" className={cn("object-cover", !gen.starts && "opacity-40 grayscale")} />
          </ImageLink>
          <div className="absolute inset-x-2 top-2 flex justify-between gap-2">
            <button type="button" aria-label="Change the starting image" {...choose.opens} className={PILL}><Replace size={13} /><span className="start-stage-word">Change</span></button>
            <button type="button" aria-label="Remove the starting image" onClick={() => change(null)} className={cn(PILL, "px-2")}><X size={14} /></button>
          </div>
        </div>
        {!gen.starts ? (
          <p className="start-stage-controls text-sm text-amber-200">{gen.name} can't start from an image, so this one isn't sent.</p>
        ) : (
          <div className="start-stage-controls">
            {scales && own && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-center gap-x-2 text-sm tabular-nums text-muted">
                  <span>{own.width}×{own.height}</span>
                  <ArrowRight size={13} aria-label="to" className="text-faint" />
                  <span className="text-lg font-semibold text-neutral-50">{form.width}×{form.height}</span>
                </div>
                {scales.all.length > 0 && <Segmented label="Size of the new image" value={String(scales.on ?? "")} className="flex w-full [&>button]:min-w-0 [&>button]:flex-1 [&>button]:justify-center [&>button]:px-1"
                  onChange={(v) => setForm((f) => ({ ...f, ...scales.all.find((o) => String(o.scale) === v)!.size }))}
                  options={scales.all.map((o) => ({ value: String(o.scale), label: `${o.scale}x` }))} />}
              </div>
            )}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 text-sm font-medium text-neutral-100">Denoise<FieldHelp label="Denoise"
                  text="How far this image is noised before it is sampled. Around 0.3 it keeps its composition and colours, around 0.5 its layout while shapes and details change, and near 1 little of it is left. Every step still runs, so a lower one is no faster." /></span>
                <NumberStepper label="Denoise value" hideLabel small step={0.05} min={0.05} max={1} value={start.denoise} onChange={setDenoise} />
              </div>
              <input type="range" min={0.05} max={1} step={0.05} value={start.denoise} aria-label="Denoise"
                onChange={(e) => setDenoise(Number(e.target.value))} className="start-stage-denoise my-2 block w-full"
                style={{ "--at": `${((start.denoise - 0.05) / 0.95) * 100}%` } as React.CSSProperties} />
            </div>
          </div>
        )}
        {gen.starts && <ArrowRight aria-hidden size={18} className="start-stage-arrow start-stage-in text-neutral-400" />}
        {gen.starts && <ArrowRight aria-hidden size={18} className="start-stage-arrow start-stage-out text-neutral-400" />}
        {gen.starts && <StartResult of={start.image} size={sized ? form : shape} takes={takes} onUse={(image, size) => change({ ...start, image }, size)} />}
      </div>
      {gen.starts && <TakeStrip takes={takes} />}
      {choose.panel}
    </div>
  );
}

/** The image view's Image to image and Hires: Generate on this image's
 * recipe, starting from it. Nothing is queued. */
export function StartFromImage({ imageId, size }: { imageId: string; size: { width?: number | null; height?: number | null } }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: settings } = useComfySettings();
  const { data: generators } = useGenerators();
  const [opening, setOpening] = useState<StartKind | null>(null);
  const go = async (kind: StartKind) => {
    setOpening(kind);
    try {
      const [doc, profiles] = await Promise.all([
        qc.fetchQuery({ queryKey: [...remixKey(imageId, true), "start"], queryFn: () => fetchStart(imageId) }),
        qc.fetchQuery(profilesQuery),
      ]);
      const made = remixTarget(generators, doc);
      const own = made?.own ? made.target : undefined;
      const on = startTarget(generators, doc, own, kind, profiles);
      if (!on) return;
      const draft = loadDraft();
      const form = formFromStart(doc, on.target, on.target === own, kind, size, draft, profiles);
      // Manual goes back to how it was set up.
      keepSetup(draft, generators);
      replaceDraft(form, await madeInPrivate(draft, doc));
      const note = startNote(doc, on.suits, form.checkpoint);
      if (note) toast.push(note);
      navigate("/generate", { state: { remixForm: form } satisfies RemixState });
    } catch (e) {
      toast.push(errorText(e), "error");
    } finally {
      setOpening(null);
    }
  };
  if (!settings?.address) return null;
  const full = !!size.width && !!size.height && !canGrow({ width: size.width, height: size.height });
  return (["redraw", "hires"] as const).map((kind) => startsFor(generators, kind).length > 0 && (kind === "redraw" || (size.width && size.height)) ? (
    <Tooltip key={kind} className="flex-auto" content={kind === "hires" && full ? "It is as large as Hires goes: 4096 pixels a side" : undefined}>
    <Button size="sm" variant="ghost" className={MAKE_PART} disabled={kind === "hires" && full} pending={opening === kind} onClick={() => void go(kind)}>
      {kind === "hires" ? <><ImageUpscale size={13} />Hires</> : <><ImagePlus size={13} />Image to image</>}
    </Button>
    </Tooltip>
  ) : null);
}
