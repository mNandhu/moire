import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPlace } from "@/hooks/useAnchoredPlace";
import { useDismiss } from "@/hooks/useDismiss";
import { focusables } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";

const GAP = 6;
const EDGE = 8;

/** A small panel under `anchor` (`above`: over it), or on the other side
 * without room, drawn in a portal so no scroll box cuts it off: inside the
 * dialog holding `anchor`, if any, so its keys and focus stay the dialog's.
 * Closes on a press outside, on Escape, or once `anchor` is scrolled away. */
export function Popover({ anchor, open, onClose, label, above, end, takeFocus, className, children }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void;
  label: string; above?: boolean;
  /** Their right edges in line, not the left. */
  end?: boolean;
  /** Its first control has the focus once it is in place. */
  takeFocus?: boolean; className?: string; children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useDismiss([panel, anchor], onClose, open, { escape: "first" });
  const place = useAnchoredPlace(open, anchor, (a) => {
    const w = panel.current?.offsetWidth ?? 0, h = panel.current?.offsetHeight ?? 0;
    const fitsBelow = a.bottom + GAP + h <= window.innerHeight - EDGE, fitsAbove = a.top - GAP - h >= EDGE;
    const below = above ? !fitsAbove : fitsBelow || !fitsAbove;
    return {
      top: Math.max(EDGE, Math.min(below ? a.bottom + GAP : a.top - GAP - h, window.innerHeight - EDGE - h)),
      left: Math.max(EDGE, Math.min(end ? a.right - w : a.left, window.innerWidth - EDGE - w)),
    };
  }, onClose);
  const placed = open && place != null;
  useEffect(() => {
    if (placed && takeFocus) focusables(panel.current)[0]?.focus({ preventScroll: true });
  }, [placed, takeFocus]);
  if (!open) return null;
  return createPortal(
    <div ref={panel} role="dialog" aria-label={label} style={place ?? { top: 0, left: 0, visibility: "hidden" }}
      className={cn("fixed z-[960] max-w-[calc(100vw-1rem)] rounded-xl border border-line-strong bg-raised p-1.5 text-xs shadow-panel animate-fade-in", className)}>
      {children}
    </div>,
    anchor.current?.closest<HTMLElement>("[role=dialog]") ?? document.body,
  );
}
