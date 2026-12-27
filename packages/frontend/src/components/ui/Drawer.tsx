import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { onModalKeyDown, useModalFocus, useModalKeys } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";

const SIDE = {
  right: { page: "justify-end", panel: "h-full w-full border-l border-line sm:w-96" },
  // On a phone a sheet from the bottom instead, as tall as what is in it.
  left: {
    page: "flex-col justify-end md:items-start",
    panel: "max-h-[85dvh] rounded-t-2xl border-t border-line-strong md:h-full md:max-h-none md:w-80 md:rounded-none md:border-r md:border-t-0 motion-safe:md:animate-drawer-in",
  },
};

/** A modal panel at the page's side, with the Dialog's keys and focus: closed
 * by Escape or a press on the page beside it. The focus starts on the panel
 * and goes back to what opened it. Under dialogs and menus, which it may open. */
export function Drawer({ label, side, onClose, className, children }: {
  label: string;
  side: keyof typeof SIDE;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useModalKeys(true, panel, onClose);
  useModalFocus(true, () => panel.current);
  return createPortal(
    <div className={cn("fixed inset-0 z-[900] flex animate-fade-in bg-black/60", SIDE[side].page)} onKeyDown={onModalKeyDown(onClose)}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        className={cn("relative flex flex-col bg-surface shadow-panel outline-none focus-visible:outline-none focus-visible:ring-0", SIDE[side].panel, className)}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
