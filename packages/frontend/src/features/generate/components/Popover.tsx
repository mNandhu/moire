import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "@/hooks/useDismiss";
import { focusables } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";

const GAP = 6;
const EDGE = 8;

/** A small panel under `anchor` (`above`: over it), or on the other side
 * without room, drawn in a portal so the chat's scroll box never cuts it
 * off: inside the dialog holding `anchor`, if any, so its keys and focus
 * stay the dialog's. Closes on a press outside or Escape. */
export function Popover({ anchor, open, onClose, label, above, end, takeFocus, className, children }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void;
  label: string; above?: boolean;
  /** Their right edges in line, not the left. */
  end?: boolean;
  /** Its first control has the focus once it is in place. */
  takeFocus?: boolean; className?: string; children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useDismiss([panel, anchor], onClose, open, { escape: false });
  // Escape wherever focus is, before a dialog around it takes it.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || panel.current?.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const p = panel.current;
      if (!a || !p) return;
      const w = p.offsetWidth, h = p.offsetHeight;
      const fitsBelow = a.bottom + GAP + h <= window.innerHeight - EDGE, fitsAbove = a.top - GAP - h >= EDGE;
      const below = above ? !fitsAbove : fitsBelow || !fitsAbove;
      setPos({
        top: Math.max(EDGE, Math.min(below ? a.bottom + GAP : a.top - GAP - h, window.innerHeight - EDGE - h)),
        left: Math.max(EDGE, Math.min(end ? a.right - w : a.left, window.innerWidth - EDGE - w)),
      });
    };
    place();
    const resized = new ResizeObserver(place);
    if (anchor.current) resized.observe(anchor.current);
    if (panel.current) resized.observe(panel.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, above, end]);
  const placed = pos != null;
  useEffect(() => {
    if (placed && takeFocus) focusables(panel.current)[0]?.focus({ preventScroll: true });
  }, [placed, takeFocus]);
  if (!open) return null;
  return createPortal(
    <div ref={panel} role="dialog" aria-label={label}
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: "hidden" }}
      className={cn("fixed z-[960] max-w-[calc(100vw-1rem)] rounded-xl border border-line-strong bg-raised p-1.5 text-xs shadow-panel animate-fade-in", className)}>
      {children}
    </div>,
    anchor.current?.closest<HTMLElement>("[role=dialog]") ?? document.body,
  );
}
