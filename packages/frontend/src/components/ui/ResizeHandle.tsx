import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

const STEP = 16;

/** A bar between two columns, dragged to set how wide one of them is. The
 * arrow keys move it too, and a double click puts the width back. Where it
 * sits, and how far it goes, are the layout's. */
export function ResizeHandle({ label, before, measure, preview, onResize, className }: {
  /** What it sizes: "Models column width". */
  label: string;
  /** The column is before the bar: dragged right, it grows. */
  before?: boolean;
  /** How wide the column is now, in px. */
  measure: () => number;
  /** Lays the column out at a width, without keeping it. */
  preview: (px: number) => void;
  /** Keeps a width; null for the default one. */
  onResize: (px: number | null) => void;
  className?: string;
}) {
  const drag = useRef<{ x: number; from: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(0);
  useEffect(() => setNow(Math.round(measure())), [measure]);
  /** What the layout made of the width last asked for. */
  const keep = () => {
    const px = Math.round(measure());
    setNow(px);
    preview(px);
    onResize(px);
  };
  const end = () => {
    if (!drag.current) return;
    const moved = Math.round(measure()) !== Math.round(drag.current.from);
    drag.current = null;
    setDragging(false);
    if (moved) keep();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={now}
      tabIndex={0}
      onFocus={() => setNow(Math.round(measure()))}
      onPointerDown={(e) => {
        if (e.button) return;
        // No text selected on the way.
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, from: measure() };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (drag.current) preview(drag.current.from + (e.clientX - drag.current.x) * (before ? 1 : -1));
      }}
      onPointerUp={end}
      onLostPointerCapture={end}
      onDoubleClick={() => {
        onResize(null);
        requestAnimationFrame(() => setNow(Math.round(measure())));
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        e.stopPropagation();
        preview(measure() + ((e.key === "ArrowRight") === !!before ? STEP : -STEP));
        keep();
      }}
      className={cn("group/resize absolute inset-y-0 flex cursor-col-resize touch-none justify-center outline-none", className)}
    >
      <span aria-hidden className={cn("absolute inset-y-0 w-px transition-colors", dragging ? "bg-brand-400" : "group-hover/resize:bg-brand-400/60 group-focus-visible/resize:bg-brand-400")} />
      <span aria-hidden className={cn("sticky top-[50dvh] h-8 w-1 rounded-full transition-colors", dragging ? "bg-brand-400" : "bg-line-strong group-hover/resize:bg-brand-400 group-focus-visible/resize:bg-brand-400")} />
    </div>
  );
}
