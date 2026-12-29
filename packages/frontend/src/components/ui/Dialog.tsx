import React, { useRef } from "react";
import { createPortal } from "react-dom";
import { focusables, onModalKeyDown, useModalFocus, useModalKeys } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

/**
 * Modal shell: dimmed backdrop, centered card, Escape / backdrop-click to close,
 * focus kept inside while open and restored to the opener afterwards.
 *
 * Keydowns never reach the page underneath. A native `confirm()` used to
 * freeze all JS while open; this doesn't, so without that the gallery's
 * window-level shortcuts (Escape clears the selection, Enter opens an image,
 * digits rate) would fire under the dialog. Keys typed inside the panel reach
 * their target and are stopped as they bubble out of the overlay; keys whose
 * target is outside (focus fell to <body> when the focused button unmounted,
 * e.g. "Preview" swapping to "Add") are swallowed at the document.
 *
 * Escape from inside the panel closes the dialog as it bubbles out, unless a
 * control on the way claimed it (called `preventDefault` or stopped it): an
 * open list, menu or inline editor closes itself and the next Escape closes the
 * dialog. Escape from outside the panel, and Tab, are `useModalKeys`': only the
 * topmost open dialog reacts, so a confirm opened over a dialog closes alone.
 *
 * Rendered into <body>: a transformed ancestor (the image view's sliding side
 * panel) would otherwise make `fixed` mean "fixed to the panel".
 */
export function Dialog({
  open,
  onClose,
  title,
  titleAction,
  description,
  children,
  footer,
  className,
  initialFocusRef,
  labelledBy = "dialog-title",
  ariaLabel,
  placement = "center",
  backdrop,
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  /** Beside the title, at the right (a link out); not part of its name. */
  titleAction?: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  /** Element to focus on open; defaults to the first focusable. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  labelledBy?: string;
  /** For a dialog with no title. */
  ariaLabel?: string;
  /** "top": anchored near the top, so a panel whose height changes as you
   * type (a search) doesn't jump. "full": nearly the whole window, all of it
   * on a phone, for images; no padding, and `children` get the height. */
  placement?: "center" | "top" | "full";
  /** Drawn on the card behind everything in it (a soft light), cut to its
   * corners. */
  backdrop?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useModalKeys(open, panelRef, onClose);

  useModalFocus(open, () => initialFocusRef?.current ?? focusables(panelRef.current)[0] ?? panelRef.current);

  if (!open) return null;

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-[950] flex justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in",
        placement === "top" ? "items-start pt-[12vh]" : "items-center",
        placement === "full" && "max-md:p-0",
      )}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={onModalKeyDown(onClose)}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? labelledBy : undefined}
        aria-label={title ? undefined : ariaLabel}
        tabIndex={-1}
        className={cn(
          "max-h-full w-full max-w-md rounded-xl border border-neutral-800 bg-neutral-900 p-5 shadow-xl outline-none",
          backdrop && "relative isolate",
          // With a footer only the body scrolls, so the footer's buttons stay
          // in view however tall the body grows.
          footer ? "flex flex-col" : "overflow-y-auto",
          placement === "full" && "flex h-[96dvh] max-w-[98vw] flex-col overflow-hidden p-0 max-md:h-[100dvh] max-md:max-w-none max-md:rounded-none max-md:border-0",
          className,
        )}
      >
        {backdrop && (
          <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
            {backdrop}
          </div>
        )}
        {title &&
          (titleAction ? (
            <div className="flex items-start justify-between gap-3">
              <div id={labelledBy} className="min-w-0 text-lg font-semibold text-neutral-100">
                {title}
              </div>
              <div className="shrink-0">{titleAction}</div>
            </div>
          ) : (
            <div id={labelledBy} className="text-lg font-semibold text-neutral-100">
              {title}
            </div>
          ))}
        {description && (
          <div className="mt-1.5 text-sm text-neutral-400">{description}</div>
        )}
        {children && (
          <div
            className={cn(
              // Its own scroll box, with room inside for focus rings at the
              // edges (the margins keep the spacing the same).
              placement === "full" && "flex min-h-0 flex-1 flex-col",
              footer && "-mx-5 min-h-0 overflow-y-auto px-5 py-1",
              (title || description) && (footer ? "mt-3" : "mt-4"),
            )}
          >
            {children}
          </div>
        )}
        {footer && <div className="mt-4 flex shrink-0 justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The footer of a dialog that confirms something: `start` (a Delete, a
 * count) at the left, then Cancel and the confirm button at the right. The
 * confirm button is off while `pending` (its action is in flight) or
 * `disabled`.
 */
export function DialogFooter({
  onCancel,
  onConfirm,
  confirmLabel = "Save",
  pending,
  disabled,
  start,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: React.ReactNode;
  pending?: boolean;
  disabled?: boolean;
  start?: React.ReactNode;
}) {
  return (
    <div className="flex w-full items-center gap-2">
      {start}
      <span className="flex-1" />
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button variant="primary" onClick={onConfirm} disabled={disabled} pending={pending}>
        {confirmLabel}
      </Button>
    </div>
  );
}
