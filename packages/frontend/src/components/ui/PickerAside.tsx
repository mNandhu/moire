import type { ReactNode, RefObject } from "react";
import { ASIDE, ASIDE_GAP, type AsidePlace } from "./usePickerAside";

/** The panel beside a Picker's list, telling more of one row. */
export function PickerAside({ panelRef, place, label, onReach, children }: {
  panelRef: RefObject<HTMLDivElement>; place: AsidePlace; label: string; onReach: () => void; children: ReactNode;
}) {
  return (
    <div
      ref={panelRef}
      role="group"
      aria-label={`About ${label}`}
      onMouseEnter={onReach}
      // The search box keeps the keyboard.
      onMouseDown={(e) => e.preventDefault()}
      style={{
        width: ASIDE,
        maxHeight: place.max,
        [place.from]: -1,
        [place.at === "left" ? "right" : "left"]: `calc(100% + ${ASIDE_GAP}px)`,
      }}
      className="scroll-more absolute overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-raised p-3 shadow-panel"
    >
      {children}
    </div>
  );
}
