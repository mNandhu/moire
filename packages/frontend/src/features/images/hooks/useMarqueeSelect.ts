import { useCallback, useEffect, useRef } from "react";
import type React from "react";
import {
  autoscrollStep,
  marqueeSelection,
  passedThreshold,
  rectFrom,
  sameIds,
  tilesInRect,
  type Point,
} from "@/features/images/lib/marquee";

type Tile = { item: { _id: string }; x: number; y: number; w: number; h: number };

interface Options {
  /** The box tiles are laid out in: pointer positions map into it. */
  contentRef: React.RefObject<HTMLElement | null>;
  /** The drawn rectangle, positioned inside `contentRef`; styled imperatively
   * so a drag doesn't re-render the grid on every pointer move. */
  boxRef: React.RefObject<HTMLElement | null>;
  getScroller: () => HTMLElement | null;
  /** The latest full layout (every tile, not just the mounted ones). */
  getTiles: () => readonly Tile[];
  /** The selection as it stands, read when a drag begins. */
  getSelection: () => ReadonlySet<string>;
  /** The selection a drag makes, pushed only when the tiles under it change. */
  onChange?: (next: Set<string>) => void;
}

interface Drag {
  pointerId: number;
  target: HTMLElement;
  startClient: Point;
  start: Point;
  lastClient: Point;
  base: ReadonlySet<string>;
  mode: "add" | "remove";
  hits: string[];
  active: boolean;
  raf: number;
}

/**
 * Drag a rectangle over the gallery to select the tiles under it (mouse only:
 * on touch a drag is a scroll). The press turns into a drag after a few px of
 * travel, so a click still opens or toggles a tile. A drag adds to the
 * selection, or removes from it when it starts on a selected tile; it turns
 * selection mode on by itself. Holding the pointer near the scroller's top or
 * bottom edge scrolls, and Escape puts the selection back as it was.
 *
 * Hits are computed from the layout, not the DOM, so tiles the virtualized
 * grid has unmounted while autoscrolling still count.
 */
export function useMarqueeSelect({
  contentRef,
  boxRef,
  getScroller,
  getTiles,
  getSelection,
  onChange,
}: Options) {
  const dragRef = useRef<Drag | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const live = useRef({ getScroller, getTiles, getSelection, onChange });
  live.current = { getScroller, getTiles, getSelection, onChange };

  const toContent = useCallback(
    (p: Point): Point | null => {
      const el = contentRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: p.x - r.left, y: p.y - r.top };
    },
    [contentRef],
  );

  // Recompute the rectangle and the hits from the last pointer position. Runs
  // on pointer moves and on every autoscroll frame (the content moves under a
  // still pointer, so the rectangle has to grow without a move).
  const update = useCallback(() => {
    const d = dragRef.current;
    const cur = d && toContent(d.lastClient);
    if (!d || !cur) return;
    const rect = rectFrom(d.start, cur);
    const box = boxRef.current;
    if (box) {
      box.style.display = "block";
      box.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
      box.style.width = `${rect.w}px`;
      box.style.height = `${rect.h}px`;
    }
    const hits = tilesInRect(live.current.getTiles(), rect);
    if (sameIds(hits, d.hits)) return;
    d.hits = hits;
    live.current.onChange?.(marqueeSelection(d.base, hits, d.mode));
  }, [boxRef, toContent]);

  const end = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);
  useEffect(() => end, [end]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      suppressClickRef.current = false;
      if (e.button !== 0 || e.pointerType !== "mouse" || !live.current.onChange) return;
      const start = toContent({ x: e.clientX, y: e.clientY });
      if (!start) return;
      end();
      const base = new Set(live.current.getSelection());
      const tileId = (e.target as Element).closest?.("[data-tile-id]")?.getAttribute("data-tile-id");
      const d: Drag = {
        pointerId: e.pointerId,
        target: e.currentTarget,
        startClient: { x: e.clientX, y: e.clientY },
        start,
        lastClient: { x: e.clientX, y: e.clientY },
        base,
        mode: tileId && base.has(tileId) ? "remove" : "add",
        hits: [],
        active: false,
        raf: 0,
      };
      dragRef.current = d;
      let prevUserSelect = "";

      const tick = () => {
        d.raf = 0;
        const scroller = live.current.getScroller();
        if (!scroller) return;
        const r = scroller.getBoundingClientRect();
        const step = autoscrollStep(
          d.lastClient.y,
          Math.max(r.top, 0),
          Math.min(r.bottom, window.innerHeight),
        );
        if (step !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop = before + step;
          if (scroller.scrollTop !== before) update();
        }
        d.raf = requestAnimationFrame(tick);
      };

      const activate = () => {
        d.active = true;
        // Captured only now: capturing on the press would retarget its click
        // to the grid, and a plain click must still reach the tile.
        try {
          d.target.setPointerCapture(d.pointerId);
        } catch {
          // The pointer is already gone; pointerup ends the drag.
        }
        prevUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = "none";
        window.getSelection()?.removeAllRanges();
        d.raf = requestAnimationFrame(tick);
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== d.pointerId) return;
        d.lastClient = { x: ev.clientX, y: ev.clientY };
        if (!d.active) {
          if (!passedThreshold(d.startClient, d.lastClient)) return;
          activate();
        }
        update();
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== d.pointerId) return;
        // The release that ends a drag still clicks (on the grid, where the
        // capture sends it); swallow that one click.
        if (d.active) suppressClickRef.current = true;
        end();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !d.active) return;
        ev.preventDefault();
        ev.stopPropagation();
        live.current.onChange?.(new Set(d.base));
        end();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("keydown", onKey, true);
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("keydown", onKey, true);
        if (d.raf) cancelAnimationFrame(d.raf);
        if (d.active) {
          document.body.style.userSelect = prevUserSelect;
          try {
            d.target.releasePointerCapture(d.pointerId);
          } catch {
            // Already released.
          }
        }
        if (boxRef.current) boxRef.current.style.display = "none";
        dragRef.current = null;
      };
    },
    [boxRef, end, toContent, update],
  );

  const onClickCapture = useCallback((e: React.MouseEvent) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  // A native image drag would take the pointer over after a few px.
  const onDragStart = useCallback((e: React.DragEvent) => e.preventDefault(), []);

  return { onPointerDown, onClickCapture, onDragStart };
}
