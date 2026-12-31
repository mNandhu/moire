import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import { Columns2, PanelTop, Pin, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { SMALL } from "@/lib/screen";
import { Tooltip } from "@/components/ui/Tooltip";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { imageName } from "@/features/images/lib/triageUndo";
import { onScreen, parsePlace, placeOf, type Box, type Place } from "../lib/place";
import { usePinned } from "../lib/pin";

const WIDTH = { min: 96, max: 1000, default: 208 };
const NUDGE = 16;
/** Moved by less, a press is a press. */
export const SLOP = 6;
/** Wider than this, the thumbnail would show its pixels. */
const SHARP = 300;
const EDGE = 16;
const PARSE_PLACE = { parse: parsePlace };
const held = (e: SyntheticEvent) => e.stopPropagation();
const BUTTON = "grid h-7 w-7 place-items-center rounded-md bg-black/60 text-white/85 backdrop-blur-sm transition-colors hover:bg-black/80 hover:text-white [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9";
const screenSize = () => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight });

/** Dragged out of the page it was docked in, the pin is carried on by the
 * floating card that takes its place: where the pointer is, until let go. */
let carried: { x: number; y: number } | null = null;
export const carryOut = (x: number, y: number) => { carried = { x, y }; };

/**
 * The pinned image over the page: dragged anywhere on the screen, sized by the
 * grip on its inner corner. Until first dragged it rests at the lower left,
 * clear of what the page keeps there.
 */
export function FloatingPin({ current, left: restLeft = 0, bottom: restBottom = "0px", className, name, onPress, compare, onDock }: {
  /** The image on screen: the pinned one itself needs no copy beside it. */
  current?: string;
  left?: number;
  bottom?: string;
  className?: string;
  /** What pressing it does. */
  name: string;
  onPress: (id: string) => void;
  compare?: { name: string; run: (id: string) => void };
  /** Puts it back in the page. */
  onDock?: () => void;
}) {
  const [pin, setPin] = usePinned();
  const [place, setPlace] = useLocalPref<Place | null>("moire.compare.pinPlace", null, PARSE_PLACE);
  const [kept, setWidth] = useLocalPref("moire.compare.pinWidth", WIDTH.default);
  const [sizing, setSizing] = useState<number | null>(null);
  const small = useMediaQuery(SMALL);
  const card = useRef<HTMLDivElement>(null);
  const grip = useRef<{ x: number; from: number } | null>(null);
  /** The click that ends a drag is not a press. */
  const dragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);

  /** Follows the pointer from `at` until it lets go, the card starting at
   * `from`. On the window: the pointer may have left the card, or have gone
   * down on the docked one. */
  const carry = useCallback((at: { x: number; y: number }, from: Box, lifted: boolean) => {
    const el = card.current;
    if (!el) return;
    stop.current?.();
    const screen = screenSize();
    let now = from;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - at.x, dy = e.clientY - at.y;
      if (!lifted && Math.hypot(dx, dy) < SLOP) return;
      if (!lifted) el.setPointerCapture?.(e.pointerId);
      lifted = dragged.current = true;
      now = onScreen({ ...from, left: from.left + dx, top: from.top + dy }, screen);
      // Not `transform`: the card's fade-in holds that one.
      el.style.translate = `${now.left - from.left}px ${now.top - from.top}px`;
    };
    const drop = () => {
      stop.current?.();
      carried = null;
      if (lifted) flushSync(() => setPlace(placeOf(now, screen)));
      el.style.translate = "";
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      stop.current = null;
    };
  }, [setPlace]);
  useEffect(() => () => stop.current?.(), []);
  useLayoutEffect(() => {
    const el = card.current;
    if (!carried || !el) return;
    const width = el.offsetWidth, height = el.offsetHeight;
    // By its top, as the docked one is held by its header.
    const from = onScreen({ left: carried.x - width / 2, top: carried.y - 20, width, height }, screenSize());
    setPlace(placeOf(from, screenSize()));
    carry(carried, from, true);
  }, [carry, setPlace]);

  if (!pin || pin.id === current) return null;

  const ratio = pin.width && pin.height ? pin.width / pin.height : 3 / 4;
  const width = sizing ?? kept;
  const left = place?.left ?? true, up = place?.up ?? false;
  const w = `min(${width}px, ${small ? "36vw" : "70vw"}, ${80 * ratio}dvh)`;
  /** Never past the far edge: the window may be smaller than when it was put there. */
  const within = (from: string, size: string) => `max(0px, min(${from}, 100% - ${size}))`;
  const style: CSSProperties = {
    [left ? "left" : "right"]: within(`${place?.x ?? restLeft + EDGE}px`, w),
    [up ? "top" : "bottom"]: within(place ? `${place.y}px` : `${restBottom} + ${EDGE}px`, `${w} / ${ratio}`),
    width: w,
    aspectRatio: ratio,
  };
  const clamp = (n: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, n)));
  // A key's click (no `detail`) never ends a drag.
  const press = (run: (id: string) => void) => (e: MouseEvent) => { if (!e.detail || !dragged.current) run(pin.id); };

  return (
    <div ref={card} role="group" aria-label="Pinned image" style={style}
      // The page under it steps and drags by the same gestures.
      onTouchStart={held} onTouchMove={held} onTouchEnd={held}
      // Else the browser drags the image under the card instead, and ends this drag.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.stopPropagation();
        dragged.current = false;
        const el = e.currentTarget;
        if (!e.button && e.isPrimary) carry({ x: e.clientX, y: e.clientY }, { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }, false);
      }}
      className={cn("group/pin fixed cursor-grab touch-none select-none overflow-hidden rounded-xl bg-raised shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_12px_36px_-6px_rgb(0_0_0/0.85)] animate-fade-in active:cursor-grabbing", className)}>
      <button type="button" aria-label={`${name}, ${imageName(pin.id)}`} onClick={press(onPress)} className="block h-full w-full cursor-[inherit]">
        <LibraryImage key={pin.id} id={pin.id} size={width > SHARP ? "original" : "thumb"} draggable={false} className="object-contain"
          onLoad={(e) => {
            // Pinned from where its size isn't known (a remix): its shape, off its picture.
            const { naturalWidth, naturalHeight } = e.currentTarget;
            if (!pin.width && naturalWidth && naturalHeight) setPin({ ...pin, width: naturalWidth, height: naturalHeight });
          }} />
      </button>
      {/* Its marks and buttons sit by the screen's edge, the grip across from them. */}
      <span aria-hidden className={cn("pointer-events-none absolute left-1.5 flex h-5 items-center gap-1 rounded-md bg-black/60 px-1.5 text-2xs text-white/85 backdrop-blur-sm", up ? "top-1.5" : "bottom-1.5")}>
        <Pin size={11} />{pin.remix && width >= WIDTH.default && !small && "Original"}
      </span>
      <div className={cn("absolute right-1.5 flex gap-1 opacity-0 transition-opacity group-focus-within/pin:opacity-100 group-hover/pin:opacity-100 touch:opacity-100", up ? "top-1.5" : "bottom-1.5")}>
        {compare && !small && (
          <Tooltip bubble content={compare.name}>
            <button type="button" aria-label={compare.name} onClick={press(compare.run)} className={BUTTON}><Columns2 size={14} /></button>
          </Tooltip>
        )}
        {onDock && (
          <Tooltip bubble content="Back to the output column">
            <button type="button" aria-label="Back to the output column" onClick={press(onDock)} className={BUTTON}><PanelTop size={14} /></button>
          </Tooltip>
        )}
        <button type="button" aria-label="Unpin" onClick={press(() => setPin(null))} className={BUTTON}><X size={15} /></button>
      </div>
      {!small && (
        <div role="separator" tabIndex={0} aria-label="Pinned image width" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={WIDTH.min} aria-valuemax={WIDTH.max}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            grip.current = { x: e.clientX, from: card.current!.offsetWidth };
          }}
          onPointerMove={(e) => {
            const g = grip.current;
            if (g) setSizing(clamp(g.from + (e.clientX - g.x) * (left ? 1 : -1)));
          }}
          onLostPointerCapture={() => {
            // As wide as it got: the screen may have stopped it first.
            if (grip.current && sizing != null) setWidth(Math.min(sizing, card.current?.offsetWidth ?? sizing));
            grip.current = null;
            setSizing(null);
          }}
          onDoubleClick={() => setWidth(WIDTH.default)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            e.stopPropagation();
            setWidth((n) => clamp(n + (e.key === "ArrowRight" ? NUDGE : -NUDGE)));
          }}
          className={cn("absolute h-6 w-6 opacity-0 transition-opacity group-hover/pin:opacity-100 focus-visible:opacity-100",
            up ? "bottom-0" : "top-0", left ? "right-0" : "left-0", up === left ? "cursor-nwse-resize" : "cursor-nesw-resize")}
        >
          <span aria-hidden className={cn("absolute h-3 w-3 border-white/80 drop-shadow-[0_0_2px_rgb(0_0_0/0.9)]", up ? "bottom-1 border-b-2" : "top-1 border-t-2", left ? "right-1 border-r-2" : "left-1 border-l-2")} />
        </div>
      )}
    </div>
  );
}
