import type React from "react";
import { useEffect, useRef, useState } from "react";
import { snapOpening, snapSheet, stagePull, type StageRoom } from "@/features/images/lib/sheetSnap";

// The phone's details sheet: how much of it shows at rest, below the image.
const SHEET_PEEK_PERCENT = 45;
export const SHEET_PEEK = `${SHEET_PEEK_PERCENT}dvh`;
// How far a finger goes up or down (px) before the filmstrip changes rows.
const ROW_TRAVEL = 28;

/** The filmstrip's other row, if a swipe can reach it, and the way there. */
type StageRows = Omit<StageRoom, "sheet"> & { move: (down: boolean) => void };

/**
 * ImageView's details panel: open or collapsed, and on a phone a sheet over
 * the image's lower part, resting at a peek, under the image, or pulled up to
 * read; dragged by its top. `sheetDrag` goes on whatever drags the sheet
 * (empty off a phone); `stageSwipe` on the image, where a finger going up
 * moves to the filmstrip's batch row, else pulls the sheet from the screen's
 * edge (see `stagePull`; a sideways one is left to step images: `justDragged`
 * says which it was, until the next press); `asideRef` and `sheetStyle` on the sheet itself (the
 * ref sizes the stops, the style places it at one or under the finger).
 */
export function useDetailsSheet(phone: boolean) {
  // Docked beside the image from lg up; below that the panel is a drawer over
  // the stage, so a phone opens on the image, not on a wall of metadata.
  const [infoOpen, setInfoOpen] = useState(
    () => window.matchMedia?.("(min-width: 1024px)")?.matches ?? true,
  );
  const [sheet, setSheet] = useState<"peek" | "full">("peek");
  const asideRef = useRef<HTMLElement>(null);
  const [dragY, setDragY] = useState<number | null>(null);
  const dragRef = useRef<{ y0: number; from: number; y: number; t: number; v: number; moved: boolean; x0: number; rows?: boolean } | null>(null);
  const justDragged = useRef(false);
  // Pinched in, one finger pans the page: the sheet leaves it alone.
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const read = () => setZoomed(view.scale > 1.01);
    read();
    view.addEventListener("resize", read);
    return () => view.removeEventListener("resize", read);
  }, []);
  // Down from fully open, px: open, peek, closed.
  const sheetStops = () => {
    const h = asideRef.current?.offsetHeight ?? window.innerHeight;
    return [0, h - (window.innerHeight * SHEET_PEEK_PERCENT) / 100, h];
  };
  type Drag = NonNullable<typeof dragRef.current>;
  // The sheet under the finger, from the move that made the press a drag.
  const follow = (e: React.PointerEvent<HTMLDivElement>, d: Drag) => {
    if (!d.moved) {
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const dt = e.timeStamp - d.t;
    if (dt > 0) d.v = (e.clientY - d.y) / dt;
    d.y = e.clientY;
    d.t = e.timeStamp;
    setDragY(Math.max(0, d.from + e.clientY - d.y0));
  };
  const settle = (e: React.PointerEvent, d: Drag, snap: typeof snapSheet) => {
    justDragged.current = true;
    // Held still before letting go: no flick.
    const v = e.timeStamp - d.t > 80 ? 0 : d.v;
    const stop = snap(Math.max(0, d.from + e.clientY - d.y0), v, sheetStops());
    setDragY(null);
    setInfoOpen(stop !== 2);
    if (stop !== 2) setSheet(stop === 0 ? "full" : "peek");
  };
  const sheetDrag: React.HTMLAttributes<HTMLDivElement> = phone
    ? {
        style: { touchAction: "none" },
        onPointerDown: (e) => {
          // A drag on touch ends without a click to clear this; a new press does.
          justDragged.current = false;
          // Typing and picking in a field aren't drags.
          if (e.button || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
          const stops = sheetStops();
          dragRef.current = {
            y0: e.clientY,
            from: sheet === "full" ? stops[0] : stops[1],
            y: e.clientY,
            t: e.timeStamp,
            v: 0,
            moved: false,
            x0: e.clientX,
          };
        },
        onPointerMove: (e) => {
          const d = dragRef.current;
          if (!d) return;
          const dy = e.clientY - d.y0;
          // A tap on a header button stays a tap.
          if (!d.moved && Math.abs(dy) < 6) return;
          follow(e, d);
        },
        onPointerUp: (e) => {
          const d = dragRef.current;
          dragRef.current = null;
          if (d?.moved) settle(e, d, snapSheet);
        },
        onPointerCancel: () => cancel(),
        // The click that ends a drag isn't a press of what it started on.
        onClickCapture: (e) => {
          if (!justDragged.current) return;
          justDragged.current = false;
          e.preventDefault();
          e.stopPropagation();
        },
      }
    : {};
  const cancel = () => {
    dragRef.current = null;
    setDragY(null);
  };
  const stageSwipe = (rows: StageRows): React.HTMLAttributes<HTMLDivElement> => ({
    // Up and down are ours (a second finger still pinches) where they go
    // somewhere; pinched in, one finger pans the page.
    style: !zoomed && (phone || rows.below || rows.above) ? { touchAction: "pinch-zoom" } : {},
    onPointerDown: (e) => {
      justDragged.current = false;
      if (e.pointerType === "mouse" || zoomed) return;
      if (!e.isPrimary) return cancel();
      const stops = sheetStops();
      const from = !infoOpen ? stops[2] : sheet === "full" ? stops[0] : stops[1];
      dragRef.current = { x0: e.clientX, y0: e.clientY, from, y: e.clientY, t: e.timeStamp, v: 0, moved: false };
    },
    onPointerMove: (e) => {
      const d = dragRef.current;
      if (!d || !e.isPrimary) return;
      const dy = e.clientY - d.y0;
      if (!d.moved && !d.rows) {
        const to = stagePull(e.clientX - d.x0, dy, { ...rows, sheet: !phone ? null : infoOpen ? "open" : "closed" });
        if (to === null) return;
        if (to === "none") {
          dragRef.current = null;
          return;
        }
        if (to === "rows") {
          d.rows = true;
          justDragged.current = true;
        }
        // From here, so the sheet starts at the edge, not a jump above it.
        else d.y0 = e.clientY;
      }
      if (!d.rows) return follow(e, d);
      // One swipe, one row: the rest of its travel does nothing.
      if (Math.abs(dy) < ROW_TRAVEL) return;
      dragRef.current = null;
      rows.move(dy < 0);
    },
    onPointerUp: (e) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d?.moved) settle(e, d, infoOpen ? snapSheet : snapOpening);
    },
    onPointerCancel: cancel,
  });
  // Leaving phone width mid-drag (a rotation) takes the handlers that would
  // end it; drop the drag so the sheet isn't left where the finger was.
  useEffect(() => {
    if (phone) return;
    dragRef.current = null;
    setDragY(null);
  }, [phone]);
  // Opens the panel; on a phone, at the peek.
  const open = () => {
    setSheet("peek");
    setInfoOpen(true);
  };
  const sheetStyle: React.CSSProperties | undefined = phone
    ? {
        transform:
          dragY != null
            ? `translateY(${dragY}px)`
            : !infoOpen
              ? "translateY(100%)"
              : sheet === "peek"
                ? `translateY(calc(100% - ${SHEET_PEEK}))`
                : "none",
        transition: dragY != null ? "none" : undefined,
      }
    : undefined;
  return { infoOpen, setInfoOpen, open, sheet, setSheet, dragging: dragY != null, sheetDrag, stageSwipe, justDragged, sheetStyle, asideRef };
}
