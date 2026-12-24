import { useLayoutEffect, useRef, useState, Fragment, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Columns2, FlipHorizontal2, GitBranch, Minus, Plus, X } from "lucide-react";
import { Locations } from "@/features/llm/components/Locations";
import { useFeedback } from "@/features/llm/lib/llmApi";
import { cn } from "@/lib/cn";
import { Dialog } from "@/components/ui/Dialog";
import { useQuietNotices } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useOutputUrl } from "./ConversationOutput";
import { Gone, Tag, useThumb } from "./CompareImage";
import { IconButton, PHONE, Segments, TOUCH, type Icon } from "./Segments";

/** The image as the larger view shows it: the original, else its thumbnail. */
function Full({ src, ...image }: { id: string; known?: string; src?: string; hidden?: boolean }) {
  // Not in the library: this is all there is of it.
  if (src != null) return (
    <span className={cn("absolute inset-0", image.hidden && "invisible")}>
      {src ? <img src={src} alt="" className="h-full w-full object-contain" draggable={false} /> : <Gone />}
    </span>
  );
  return <FromLibrary {...image} />;
}

function FromLibrary({ id, known, hidden }: { id: string; known?: string; hidden?: boolean }) {
  const original = useOutputUrl(id);
  const { src, gone } = useThumb(id, known);
  // The original failing (deleted, moved), its thumbnail; that failing too, the tile.
  const [failed, setFailed] = useState<string[]>([]);
  const url = [original, src].find(u => u && !failed.includes(u));
  return (
    <span className={cn("absolute inset-0", hidden && "invisible")}>
      {!url && (gone || failed.length) ? <Gone /> : url && <img data-insight-image={hidden ? undefined : id} src={url} alt="" className="h-full w-full object-contain" draggable={false}
        onError={() => setFailed(f => [...f, url])} />}
    </span>
  );
}

/** Reuse checks already read by the conversation. Comparing starts no new work. */
function CompareLocations({ id }: { id: string }) {
  const { data } = useFeedback(id, false);
  return data && <Locations key={id + data.at} fb={data}>{chip => (
    <div className="flex max-h-[20dvh] flex-wrap gap-1.5 overflow-auto p-0.5">
      {[...data.missed, ...data.unwanted].map((f, i) => <Fragment key={i}>{chip(f.regions)}</Fragment>)}
    </div>
  )}</Locations>;
}

const ZOOM_MAX = 3;

/** Out, the level (back to fit), in. */
function Zoom({ zoom, set }: { zoom: number; set: (z: number) => void }) {
  const touch = useMediaQuery(TOUCH);
  // Kept focusable at either end: `aria-disabled`, never `disabled`.
  const step = (name: string, Icon: Icon, to: number) => {
    const off = to < 1 || to > ZOOM_MAX;
    return (
      <button type="button" aria-label={name} aria-disabled={off} onClick={() => { if (!off) set(to); }}
        className={cn("grid h-full place-items-center", touch ? "w-10" : "w-7", off ? "text-faint/50" : "text-muted hover:bg-line/60 hover:text-neutral-100")}>
        <Icon size={14} />
      </button>
    );
  };
  return (
    <div role="group" aria-label="Zoom" className={cn("flex items-stretch overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs", touch ? "h-11" : "h-7")}>
      {step("Zoom out", Minus, zoom - 1)}
      <Tooltip bubble content={zoom > 1 ? "Fit" : null}>
        <button type="button" aria-label={`Fit, now ${zoom}×`} aria-disabled={zoom === 1} onClick={() => set(1)}
          className={cn("h-full tabular-nums", touch ? "w-10" : "w-8", zoom > 1 ? "text-neutral-100 hover:bg-line/60" : "text-muted")}>{zoom}×</button>
      </Tooltip>
      {step("Zoom in", Plus, zoom + 1)}
    </div>
  );
}

/** A press that moved further than this panned rather than tapped. */
const TAP_SLOP = 8;

/** An image of the frame: `text` its name there, `known` its thumbnail when
 * at hand, `baseline` marked with the branch icon. `src`, for one that isn't
 * in the library, its address (empty when it is gone). */
export type FrameImage = { id: string; text: string; known?: string; src?: string; baseline?: boolean };

/** Images over the chat, as large as fits: one, or two side by side or
 * flipped in one place (Space, or a tap) at the same zoom, with the caller's
 * rows under them. On a phone, flip only, the rows in a sheet. */
export function ImageFrame({ label, images, start = 0, onClose, step, children }: {
  label: string;
  images: [FrameImage] | [FrameImage, FrameImage];
  /** The one shown first when flipped. */
  start?: 0 | 1;
  onClose: () => void;
  /** To the image before and after (the arrow keys too); none at an end. */
  step?: { previous?: () => void; next?: () => void };
  children?: ReactNode;
}) {
  const phone = useMediaQuery(PHONE);
  const [mode, setMode] = useState<"side" | "flip">("side");
  const [shown, setShown] = useState<0 | 1>(start);
  const [zoom, setZoom] = useState(1);
  const root = useRef<HTMLDivElement>(null);
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const syncing = useRef(false);
  const press = useRef<{ x: number; y: number } | null>(null);
  useQuietNotices();
  const [first, second] = images;
  const flip = !!second && (phone || mode === "flip");
  /** The point at the middle of the view, as a fraction of the image: kept
   * there as the zoom changes and between side by side and flip. */
  const focus = useRef({ x: 0.5, y: 0.5 });
  useLayoutEffect(() => {
    for (const el of boxes.current) {
      if (!el) continue;
      el.scrollLeft = focus.current.x * el.scrollWidth - el.clientWidth / 2;
      el.scrollTop = focus.current.y * el.scrollHeight - el.clientHeight / 2;
    }
  }, [zoom, flip]);
  const other = () => setShown(s => s ? 0 : 1);
  // Each box scrolled the same, so a zoomed detail stays under the eye.
  const sync = (from: number) => {
    if (syncing.current) return;
    const src = boxes.current[from];
    if (!src) return;
    focus.current = { x: (src.scrollLeft + src.clientWidth / 2) / src.scrollWidth, y: (src.scrollTop + src.clientHeight / 2) / src.scrollHeight };
    syncing.current = true;
    boxes.current.forEach((el, i) => { if (el && i !== from) { el.scrollLeft = src.scrollLeft; el.scrollTop = src.scrollTop; } });
    requestAnimationFrame(() => { syncing.current = false; });
  };
  const box = (i: number, located: string | null, children: ReactNode, tap?: () => void) => (
    <div data-insight-scope className="flex h-full min-h-0 flex-col">
      <div ref={el => { boxes.current[i] = el; }} onScroll={() => sync(i)}
        className="relative flex-1 min-h-0 overflow-auto rounded-lg bg-black/30 [scrollbar-width:thin]">
        <div className="relative" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
          onPointerDown={e => { press.current = { x: e.clientX, y: e.clientY }; }}
          onClick={tap && (e => {
            const from = press.current;
            press.current = null;
            if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) <= TAP_SLOP) tap();
          })}>{children}</div>
      </div>
      {located && <CompareLocations id={located} />}
    </div>
  );
  // Space flips, unless a control has focus: that one is pressed.
  const keys = (e: React.KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (step && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !at.closest("input, textarea, [contenteditable], [role=listbox], [role=menu]")) {
      e.preventDefault();
      (e.key === "ArrowLeft" ? step.previous : step.next)?.();
      return;
    }
    if (e.key !== " " || !second || at.closest("button, a, input, textarea, select, [contenteditable], [role=listbox], [role=menu]")) return;
    e.preventDefault();
    if (e.repeat) return;
    if (!flip) setMode("flip");
    else other();
  };
  // A control pressed with the pointer leaves focus on the images, so the
  // next Space flips instead of pressing it again.
  const keepFocus = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    root.current?.focus();
  };
  const single = (i: number, x: FrameImage) => box(i, x.src == null ? x.id : null, <>
    <Full key={x.id} id={x.id} known={x.known} src={x.src} />
    <Tag text={x.text} baseline={x.baseline} className="absolute left-2 top-2 text-xs" />
  </>);
  const showing = (x: FrameImage) => (
    <span className="flex items-center gap-1 tabular-nums">{x.baseline && <GitBranch size={12} />}{x.text}</span>
  );
  return (
    <Dialog open onClose={onClose} ariaLabel={label} initialFocusRef={root}
      // The Dialog's body wrapper fills the panel, so the images take what the rows leave.
      className={cn("flex flex-col overflow-hidden p-0 [&>div]:min-h-0 [&>div:first-child]:flex [&>div:first-child]:flex-1 [&>div:first-child]:flex-col",
        phone ? "-m-4 h-[100dvh] max-h-none w-screen max-w-none rounded-none border-0" : "h-[94dvh] max-w-[min(96vw,1400px)]")}>
      <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={keys} onMouseDown={keepFocus}>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line/60 px-2">
          {second && !phone && <Segments label="View" value={mode} pick={setMode}
            options={[{ value: "side", name: "Side by side", icon: Columns2 }, { value: "flip", name: "Flip (Space)", icon: FlipHorizontal2 }]} />}
          {second && flip && <Segments label="Showing" value={shown ? "second" : "first"} pick={v => setShown(v === "first" ? 0 : 1)}
            options={[{ value: "first", text: showing(first), name: `Show ${first.text}` }, { value: "second", text: showing(second), name: `Show ${second.text}` }]} />}
          {step && <div className="flex items-center">
            <IconButton name="Previous image" icon={ChevronLeft} off={!step.previous} onClick={() => step.previous?.()} />
            <IconButton name="Next image" icon={ChevronRight} off={!step.next} onClick={() => step.next?.()} />
          </div>}
          <div className="ml-auto flex items-center gap-2">
            <Zoom zoom={zoom} set={setZoom} />
            <IconButton name="Close" icon={X} onClick={onClose} />
          </div>
        </div>
        <div className={cn("min-h-0 flex-1 p-2", second && !flip && "grid grid-cols-2 gap-2")}>
          {second && flip ? box(0, images[shown]!.src == null ? images[shown]!.id : null, <>
            <Full id={first.id} known={first.known} src={first.src} hidden={shown !== 0} />
            <Full id={second.id} known={second.known} src={second.src} hidden={shown !== 1} />
          </>, other) : <>
            {single(0, first)}
            {second && single(1, second)}
          </>}
        </div>
        {children && <div className={phone
          // The sheet grows upward: what opens in it goes above the row that
          // opened it, which stays under the finger.
          ? "flex max-h-[50dvh] shrink-0 flex-col gap-2 rounded-t-2xl bg-raised px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 shadow-panel"
          : "shrink-0 space-y-2 border-t border-line/60 px-3 py-2.5"}>{children}</div>}
      </div>
    </Dialog>
  );
}
