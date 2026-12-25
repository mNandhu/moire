import { useRef, useState, Fragment, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Columns2, FlipHorizontal2, GitBranch, X } from "lucide-react";
import { Locations } from "@/features/llm/components/Locations";
import { useFeedback } from "@/features/llm/lib/llmApi";
import { cn } from "@/lib/cn";
import { Dialog } from "@/components/ui/Dialog";
import { useQuietNotices } from "@/components/ui/Toasts";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { Tag } from "./CompareImage";
import { IconButton, PHONE, Segments } from "./Segments";
import { Full, TAP_SLOP, useSharedZoom, Zoom } from "./ZoomImage";

/** Reuse checks already read by the conversation. Comparing starts no new work. */
function CompareLocations({ id }: { id: string }) {
  const { data } = useFeedback(id, false);
  return data && <Locations key={id + data.at} fb={data}>{chip => (
    <div className="flex max-h-[20dvh] flex-wrap gap-1.5 overflow-auto p-0.5">
      {[...data.missed, ...data.unwanted].map((f, i) => <Fragment key={i}>{chip(f.regions)}</Fragment>)}
    </div>
  )}</Locations>;
}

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
  const root = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  useQuietNotices();
  const [first, second] = images;
  const flip = !!second && (phone || mode === "flip");
  const { zoom, setZoom, place, sync } = useSharedZoom(flip, root);
  const other = () => setShown(s => s ? 0 : 1);
  const box = (i: number, located: string | null, children: ReactNode, tap?: () => void) => (
    <div data-insight-scope className="flex h-full min-h-0 flex-col">
      <div ref={place(i)} onScroll={() => sync(i)}
        className="relative flex-1 min-h-0 touch-pan-x touch-pan-y overflow-auto rounded-lg bg-black/30 [scrollbar-width:thin]">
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
