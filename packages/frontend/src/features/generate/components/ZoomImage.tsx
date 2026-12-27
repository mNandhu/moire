import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ZoomIn } from "lucide-react";
import { cn } from "@/lib/cn";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useSwipe } from "@/hooks/useSwipe";
import { Gone, LibraryImage } from "@/features/images/components/LibraryImage";

/** The image as the larger view shows it: the original, else its thumbnail.
 * `src`: not in the library, and this is all there is of it. */
export function Full({ id, known, src, hidden }: { id: string; known?: string; src?: string; hidden?: boolean }) {
  return (
    <span className={cn("absolute inset-0", hidden && "invisible")}>
      {src == null ? <LibraryImage id={id} known={known} size="original" data-insight-image={hidden ? undefined : id} className="object-contain" draggable={false} />
        : src ? <img src={src} alt="" className="h-full w-full object-contain" draggable={false} /> : <Gone />}
    </span>
  );
}

const ZOOM_MAX = 4;

/** How large, from fit up. Let go of with the pointer it hands the focus
 * back to the view it is in, whose keys go on working. */
export function Zoom({ zoom, set }: { zoom: number; set: (z: number) => void }) {
  const touch = useMediaQuery(TOUCH);
  const text = `${Math.round(zoom * 10) / 10}×`;
  return (
    <label className={cn("flex items-center gap-1.5 text-xs text-muted", touch ? "h-11" : "h-7")}>
      <ZoomIn size={15} aria-hidden className="shrink-0" />
      <input type="range" aria-label="Zoom" aria-valuetext={text} min={1} max={ZOOM_MAX} step={0.1} value={zoom}
        onChange={e => set(Number(e.target.value))}
        onPointerUp={e => e.currentTarget.closest<HTMLElement>("[tabindex='-1']")?.focus()}
        className={cn("accent-brand-500", touch ? "h-11 w-24" : "w-40")} />
      <span className="w-7 tabular-nums">{text}</span>
    </label>
  );
}

/** A press that moved further than this panned rather than tapped. */
const TAP_SLOP = 8;

/** One zoom for several boxes, each scrolled the same, so a zoomed detail
 * stays under the eye in all of them. `view`: when it changes the boxes are
 * others, put back on the same point. `root` holds the boxes: a pinch in it,
 * on a trackpad (the wheel with Ctrl) or with two fingers, zooms around what
 * is under it. */
export function useSharedZoom(view: unknown, root: RefObject<HTMLElement | null>) {
  const [zoom, setLevel] = useState(1);
  /** As finely as the pinch goes. */
  const level = useRef(1);
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const syncing = useRef(false);
  /** The point at the middle of the view, as a fraction of the image. */
  const focus = useRef({ x: 0.5, y: 0.5 });
  const setZoom = useCallback((to: number) => {
    level.current = Math.min(ZOOM_MAX, Math.max(1, to));
    setLevel(Math.round(level.current * 100) / 100);
  }, []);
  const put = useCallback((el: HTMLDivElement) => {
    el.scrollLeft = focus.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = focus.current.y * el.scrollHeight - el.clientHeight / 2;
  }, []);
  useLayoutEffect(() => { for (const el of boxes.current) if (el) put(el); }, [zoom, view, put]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    /** Where a pinch is in its box, from the middle: -0.5 to 0.5. */
    const place = (target: EventTarget | null, x: number, y: number) => {
      const r = boxes.current.find(b => b?.contains(target as Node))?.getBoundingClientRect();
      return r?.width && r.height ? { x: (x - r.left) / r.width - 0.5, y: (y - r.top) / r.height - 0.5 } : { x: 0, y: 0 };
    };
    /** The point of the image there. */
    const under = (at: { x: number; y: number }) => ({ x: focus.current.x + at.x / level.current, y: focus.current.y + at.y / level.current });
    const zoomTo = (to: number, at: { x: number; y: number }, point: { x: number; y: number }) => {
      setZoom(to);
      const half = 0.5 / level.current;
      const within = (v: number) => Math.min(1 - half, Math.max(half, v));
      focus.current = { x: within(point.x - at.x / level.current), y: within(point.y - at.y / level.current) };
      // Moved without a new level, there is no render to put them back.
      for (const b of boxes.current) if (b) put(b);
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const at = place(e.target, e.clientX, e.clientY);
      // A mouse wheel's notch is worth a tenth of its size.
      zoomTo(level.current * Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) * 0.01), at, under(at));
    };
    let pinch: { apart: number; level: number; point: { x: number; y: number } } | null = null;
    const fingers = ({ touches: [a, b] }: TouchEvent) => ({
      apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
      at: place(a.target, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2),
    });
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) { pinch = null; return; }
      const { apart, at } = fingers(e);
      pinch = { apart, level: level.current, point: under(at) };
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const { apart, at } = fingers(e);
      zoomTo(pinch.level * apart / pinch.apart, at, pinch.point);
    };
    const end = () => { pinch = null; };
    // Not React's: those can't keep the browser from zooming the page.
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [root, put, setZoom]);
  const sync = (from: number) => {
    if (syncing.current) return;
    const src = boxes.current[from];
    if (!src) return;
    focus.current = { x: (src.scrollLeft + src.clientWidth / 2) / src.scrollWidth, y: (src.scrollTop + src.clientHeight / 2) / src.scrollHeight };
    syncing.current = true;
    boxes.current.forEach((el, i) => { if (el && i !== from) { el.scrollLeft = src.scrollLeft; el.scrollTop = src.scrollTop; } });
    requestAnimationFrame(() => { syncing.current = false; });
  };
  const placed = useRef(new WeakSet<HTMLDivElement>());
  const place = (i: number) => (el: HTMLDivElement | null) => {
    boxes.current[i] = el;
    // One that comes later joins the others where they are.
    if (el && !placed.current.has(el)) { placed.current.add(el); put(el); }
  };
  return { zoom, setZoom, place, sync };
}

/** A box of the shared zoom, `at` its place among them: dragged with the
 * mouse, scrolled under a finger, tapped, and swiped while nothing in it
 * scrolls. */
export function ZoomBox({ at, shared: { zoom, place, sync }, tap, swipe, className, style, children }: {
  at: number;
  shared: Pick<ReturnType<typeof useSharedZoom>, "zoom" | "place" | "sync">;
  tap?: () => void;
  /** By 1 to the next, -1 to the one before. */
  swipe?: (by: 1 | -1) => void;
  className?: string; style?: CSSProperties; children: ReactNode;
}) {
  const press = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const swiped = useSwipe(() => swipe?.(1), () => swipe?.(-1), () => zoom === 1);
  return (
    <div ref={place(at)} onScroll={() => sync(at)} style={style} {...swiped}
      className={cn("relative touch-pan-y overflow-auto rounded-lg bg-black/30 [scrollbar-width:none]", zoom > 1 && "touch-pan-x cursor-grab active:cursor-grabbing", className)}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        if (!e.isPrimary) return;
        press.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
        if (e.pointerType === "mouse" && e.button === 0 && zoom > 1) el.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (!p) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_SLOP) p.moved = true;
        if (e.pointerType !== "mouse" || !(e.buttons & 1) || zoom === 1) return;
        e.currentTarget.scrollLeft = p.left - (e.clientX - p.x);
        e.currentTarget.scrollTop = p.top - (e.clientY - p.y);
      }}
      onClick={(e) => {
        const p = press.current;
        press.current = null;
        if (!p?.moved && !(p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_SLOP)) tap?.();
      }}>
      <div className="relative" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>{children}</div>
    </div>
  );
}
