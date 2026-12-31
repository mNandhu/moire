import { useEffect, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeftRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { Full, ZoomBox, type useSharedZoom } from "@/features/generate/components/ZoomImage";
import { bestGrid, type Size } from "../lib/layout";
import { letterOf } from "../lib/compareUrl";
import { Letter } from "./Letter";

export type CompareMode = "side" | "slide" | "flip";
export type Stepper = { previous?: () => void; next?: () => void };

const GAP = 8;
/** How far one press of an arrow key moves the slider's line, in percent. */
const NUDGE = 5;

function useRoom() {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    if (!el) return;
    const read = () => setRoom({ width: el.clientWidth, height: el.clientHeight });
    read();
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, [el]);
  return { ref, room };
}

/** Which image a frame shows, on its corner, and the way to the ones around
 * it when this frame is the one the arrows walk. */
function FrameMarks({ at, side = "left", step, children }: { at: number; side?: "left" | "right"; step?: Stepper; children?: ReactNode }) {
  return (
    <>
      <Letter at={at} className={cn("pointer-events-none absolute top-2 z-10 h-6 min-w-6 text-xs shadow-md shadow-black/40", side === "left" ? "left-2" : "right-2")} />
      {children}
      {step && (step.previous || step.next) && (
        <div className="absolute bottom-2 left-1/2 z-20 flex -translate-x-1/2 overflow-hidden rounded-full border border-white/10 bg-black/55 text-white/80 backdrop-blur-sm">
          {([["Previous image", ChevronLeft, step.previous], ["Next image", ChevronRight, step.next]] as const).map(([name, Icon, go]) => (
            <button key={name} type="button" aria-label={name} disabled={!go} onClick={go}
              className="grid h-8 w-10 place-items-center transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-12">
              <Icon size={17} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** The line between two images laid over each other: the first one to its
 * left, the other to its right. */
function Divider({ at, set, names }: { at: number; set: (percent: number) => void; names: string }) {
  const move = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    set(Math.min(100, Math.max(0, ((e.clientX - box.left) / box.width) * 100)));
  };
  const keys = (e: KeyboardEvent) => {
    const to = e.key === "ArrowLeft" ? at - NUDGE : e.key === "ArrowRight" ? at + NUDGE : e.key === "Home" ? 0 : e.key === "End" ? 100 : null;
    if (to == null) return;
    // Its own while it has focus: the view's arrows step the image.
    e.preventDefault();
    e.stopPropagation();
    set(Math.min(100, Math.max(0, to)));
  };
  return (
    <div role="slider" tabIndex={0} aria-label={`Slide between ${names}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)}
      onKeyDown={keys}
      onPointerDown={(e) => { if (!e.button) { e.currentTarget.setPointerCapture(e.pointerId); move(e); } }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e); }}
      style={{ left: `${at}%` }}
      className="group/line absolute inset-y-0 z-10 flex w-10 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center focus-visible:shadow-none">
      <span className="absolute inset-y-0 w-0.5 bg-white/90 shadow-[0_0_6px_rgb(0_0_0/0.6)]" />
      <span className="grid h-9 w-9 place-items-center rounded-full bg-white text-neutral-900 shadow-lg shadow-black/50 transition-transform group-hover/line:scale-110 group-focus-visible/line:ring-2 group-focus-visible/line:ring-brand-400">
        <ChevronsLeftRight size={18} />
      </span>
    </div>
  );
}

/**
 * The images, as large as the room lets them be, all in frames of one shape
 * and at one zoom: side by side, laid over each other with a line to slide,
 * or one at a time in the same place. `against`, the one held against the
 * first in the last two; `flipped`, the first is the one showing.
 */
export function CompareStage({ ids, mode, against, flipped, flip, ratio, shared, step, stepping }: {
  ids: readonly string[];
  mode: CompareMode;
  against: number;
  flipped: boolean;
  flip: () => void;
  ratio: number;
  shared: ReturnType<typeof useSharedZoom>;
  step?: Stepper;
  /** The image the arrows walk. */
  stepping: number;
}) {
  const { ref, room } = useRoom();
  const [line, setLine] = useState(50);
  const frames = mode === "side" ? ids.length : 1;
  const { cols, width, height } = bestGrid(frames, room, ratio, GAP);
  const box = { width, height };
  // A swipe walks too, where nothing is zoomed.
  const swipe = (by: 1 | -1) => (by > 0 ? step?.next : step?.previous)?.();
  const image = (id: string, hidden?: boolean) => <Full key={id} id={id} hidden={hidden} />;
  const showing = flipped ? 0 : against;
  return (
    <div ref={ref} className="relative min-h-0 min-w-0 flex-1">
      <div className="absolute inset-0 grid place-content-center" style={{ gap: GAP, gridTemplateColumns: `repeat(${cols}, ${width}px)` }}>
        {mode === "side" && ids.map((id, i) => (
          <div key={i} role="group" aria-label={`Image ${letterOf(i)}`} className="relative" style={box}>
            <ZoomBox at={i} shared={shared} swipe={swipe} className="h-full w-full">{image(id)}</ZoomBox>
            <FrameMarks at={i} step={i === stepping ? step : undefined} />
          </div>
        ))}
        {mode === "flip" && (
          <div role="group" aria-label={`Image ${letterOf(showing)}`} className="relative" style={box}>
            <ZoomBox at={0} shared={shared} tap={flip} swipe={swipe} className="h-full w-full cursor-pointer">
              {/* All of them there, so turning to one shows it at once. */}
              {ids.map((id, i) => image(id, i !== showing))}
            </ZoomBox>
            <FrameMarks at={showing} step={step} />
          </div>
        )}
        {mode === "slide" && (
          <div className="relative overflow-hidden rounded-lg" style={box}>
            <ZoomBox at={1} shared={shared} className="h-full w-full">{image(ids[against])}</ZoomBox>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - line}% 0 0)` }}>
              {/* On black: what the image leaves bare isn't the other one. */}
              <ZoomBox at={0} shared={shared} className="h-full w-full bg-canvas">{image(ids[0])}</ZoomBox>
            </div>
            <Divider at={line} set={setLine} names={`${letterOf(0)} and ${letterOf(against)}`} />
            <FrameMarks at={0} />
            <FrameMarks at={against} side="right" step={step} />
          </div>
        )}
      </div>
    </div>
  );
}
