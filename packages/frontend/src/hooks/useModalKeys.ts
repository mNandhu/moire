import { useEffect, useRef, type RefObject } from "react";

/** The modals open now, the topmost last: only that one takes the keys. */
const openStack: object[] = [];

/**
 * Keeps the keyboard in an open modal (Dialog, a phone's sheet). Keys whose
 * target is outside it (focus fell to <body> when the focused button went)
 * are swallowed at the document, where Escape closes and Tab comes back in;
 * Tab and Shift+Tab wrap at its ends. A menu it opened, drawn on the page
 * body, counts as inside. Of several open, only the topmost reacts: a
 * confirm opened over a sheet closes alone.
 *
 * Escape from inside is left to the modal, as it bubbles out of the panel
 * (`onModalKeyDown`): an open list, menu or inline editor claims it first.
 */
export function useModalKeys(open: boolean, panelRef: RefObject<HTMLElement | null>, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const token = {};
    openStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (openStack[openStack.length - 1] !== token) return;
      const panel = panelRef.current;
      const inMenu = e.target instanceof Element && !!e.target.closest('[role="menu"]');
      const inside = inMenu || (!!panel && panel.contains(e.target as Node));
      if (!inside) e.stopPropagation();
      if (e.key === "Escape" && !inside) {
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel || inMenu) return;
      const els = focusables(panel);
      if (!els.length) return;
      const first = els[0];
      const last = els[els.length - 1];
      const at = document.activeElement;
      if (!inside || (e.shiftKey && (at === first || at === panel))) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      openStack.splice(openStack.indexOf(token), 1);
    };
  }, [open, panelRef]);
}

/** Opening a modal moves the focus to `target`; closing it gives the focus
 * back to what had it. */
export function useModalFocus(open: boolean, target: () => HTMLElement | null | undefined) {
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    targetRef.current()?.focus();
    return () => opener?.focus?.();
  }, [open]);
}

/** For the modal's outermost element: no key reaches the page underneath,
 * and an Escape nothing inside claimed closes it. */
export const onModalKeyDown = (onClose: () => void) => (e: React.KeyboardEvent) => {
  e.stopPropagation();
  if (e.key === "Escape" && !e.isDefaultPrevented()) {
    e.preventDefault();
    onClose();
  }
};

export function focusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}
