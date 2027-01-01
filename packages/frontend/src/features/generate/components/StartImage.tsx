import { useDeferredValue, useRef, useState, type DragEvent } from "react";
import { ImagePlus, Replace, X } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { FieldHelp } from "@/components/ui/FieldHelp";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { Popover } from "@/components/ui/Popover";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { fetchImage } from "@/features/images/lib/imageApi";
import { useImageFeed } from "@/features/images/hooks/useImageFeed";
import { DEFAULT_FILTERS } from "@/features/images/lib/imageFilter";
import { cn } from "@/lib/cn";
import type { RemixInfo } from "../lib/generate";
import type { StartImage } from "../lib/generateForm";
import { givenImage } from "../lib/pictures";
import { START_DENOISE, startSize, type Size } from "../lib/startImage";
import { useStartRemix } from "./Remix";

type Pick = { id: string; width?: number | null; height?: number | null };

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
            <button key={img._id} type="button" aria-label={`Start from ${img._id.split(/[/\\:]/).pop()}`}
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

/** Generate's starting image: picked from the library or dropped here, with
 * how much of it is drawn anew. Its shape is taken with it. */
export function StartImageField({ value, needed = false, small = false, onChange }: {
  value: StartImage | null;
  /** With none chosen, an icon beside Queue and no row of its own. */
  small?: boolean;
  /** The workflow can't run without one. */
  needed?: boolean;
  onChange: (start: StartImage | null, size?: Size) => void;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const pick = (image: Pick) => {
    setOpen(false);
    onChange({ image: image.id, denoise: value?.denoise ?? START_DENOISE }, startSize(image.width, image.height));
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
  return (
    <div ref={anchor} role="group" aria-label="Starting image" {...drop} className={cn("rounded-lg", over && "ring-2 ring-brand-400")}>
      {value ? (
        <div className="flex items-center gap-2.5 rounded-lg border border-line bg-canvas p-1.5">
          <button type="button" aria-label="Change the starting image" onClick={() => setOpen(!open)}
            className="group/start relative h-14 w-11 shrink-0 overflow-hidden rounded-md bg-raised">
            <LibraryImage id={value.image} size="small" className="object-cover" />
            <span className="absolute inset-0 grid place-items-center bg-black/50 text-white opacity-0 group-hover/start:opacity-100 group-focus-visible/start:opacity-100"><Replace size={14} /></span>
          </button>
          <div className="min-w-0 flex-1 space-y-1">
            <span className="flex items-center gap-1 text-xs font-medium text-muted">Denoise<FieldHelp label="Denoise"
              text="How far this image is noised before it is sampled. Around 0.3 it keeps its composition and colours, around 0.5 its layout while shapes and details change, and near 1 little of it is left. Every step still runs, so a lower one is no faster." /></span>
            <input type="range" min={0.05} max={1} step={0.05} value={value.denoise} aria-label="Denoise"
              onChange={(e) => onChange({ ...value, denoise: Number(e.target.value) })} className="w-full accent-brand-500" />
          </div>
          <NumberStepper label="Denoise value" hideLabel small step={0.05} min={0.05} max={1} value={value.denoise}
            onChange={(denoise) => onChange({ ...value, denoise })} />
          <Button size="icon" variant="ghost" aria-label="Remove the starting image" onClick={() => onChange(null)}><X size={14} /></Button>
        </div>
      ) : small ? (
        <Tooltip bubble content="Start from an image">
          <Button size="icon" variant="secondary" aria-label="Start from an image" aria-haspopup="dialog" aria-expanded={open}
            onClick={() => setOpen(!open)} className="h-11 w-11">
            <ImagePlus size={16} />
          </Button>
        </Tooltip>
      ) : (
        <Button size="sm" variant="ghost" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
          className={cn("w-full border border-dashed", needed ? "border-amber-500/60 text-amber-200" : "border-line text-muted")}>
          <ImagePlus size={14} />Start from an image
        </Button>
      )}
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Choose a starting image" above takeFocus className="w-96 p-2.5">
        <Library pick={pick} />
      </Popover>
    </div>
  );
}

/** The image view's: Generate on this image's recipe, starting from it. */
export function StartFromImage({ info, size }: { info: RemixInfo; size: { width?: number | null; height?: number | null } }) {
  const start = useStartRemix(info.image_id, { runs: (g) => !!g.starts, place: "manual" });
  if (!start) return null;
  return (
    <Button size="sm" variant="ghost" className="px-0" onClick={() => void start((f) => ({
      ...f,
      ...startSize(size.width, size.height),
      seed: { mode: "random", value: null },
      remix: null,
      start: { image: info.image_id, denoise: START_DENOISE },
    }))}>
      <ImagePlus size={13} />Image to image
    </Button>
  );
}
