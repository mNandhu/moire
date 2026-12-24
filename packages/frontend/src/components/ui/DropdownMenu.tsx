import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "@/hooks/useDismiss";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";
import { useKeepInViewport } from "@/hooks/useKeepInViewport";
import { useAnchoredPlace } from "@/hooks/useAnchoredPlace";

export type DropdownItem = {
  label: string;
  icon?: React.ReactNode;
  variant?: "default" | "danger";
  /** Shown at the row's end (a status badge). */
  hint?: React.ReactNode;
  /** Heading the item sits under; consecutive items share it. */
  group?: string;
  /** A rule above the item (a way out after a list, "All …"). */
  divider?: boolean;
  onClick: () => void;
};

export function DropdownMenu({
  label,
  items,
  "aria-label": ariaLabel,
  icon,
  size,
  variant = "secondary",
  footer,
  trigger,
  below = false,
  portal = false,
  onOpenChange,
}: {
  label?: React.ReactNode;
  items: DropdownItem[];
  "aria-label"?: string;
  /** Icon-only trigger (e.g. a row's "more actions" ⋯). No label, no chevron. */
  icon?: React.ReactNode;
  size?: "sm" | "md";
  /** The labelled trigger's look; "link" is bare text, like a panel's
   * header actions. */
  variant?: "secondary" | "primary" | "link";
  /** Controls under the items that set how they run (the menu stays open). */
  footer?: React.ReactNode;
  /** Told when the menu opens or closes (load its items only when wanted). */
  onOpenChange?: (open: boolean) => void;
  /** A whole element as the trigger (a card): a click anywhere on it opens
   * the menu beside it, on its right (its left when there's no room). */
  trigger?: React.ReactNode;
  /** With `trigger`: open under it, right-aligned, like the button menus
   * (a tab's "More"), instead of beside it. */
  below?: boolean;
  /** Draw the menu on the page body, under the trigger and opening to its
   * right: for a menu inside something that clips (a scrolling list). */
  portal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useKeepInViewport(menuRef, open);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => onOpenChangeRef.current?.(open), [open]);
  // A card's menu: beside it, on the side with room.
  const [onLeft, setOnLeft] = useState(false);
  const place = useAnchoredPlace(
    open && portal,
    ref,
    (r) => ({ position: "fixed", top: r.bottom + 4, left: r.left }),
    () => setOpen(false),
  );
  const toggle = () => {
    if (trigger && !below && !open && ref.current) {
      setOnLeft(ref.current.getBoundingClientRect().right + 280 > window.innerWidth);
    }
    setOpen((v) => !v);
  };

  // The open menu has the keys: a page's own shortcuts (the viewer closes on
  // Escape, steps on arrows) and a Dialog around it must not act behind it.
  // Keys from inside the menu are claimed on the wrapper; the document
  // listener only sees the rest (focus left on <body>), since the wrapper
  // stops what it claims.
  // Up, Down, Home and End move among the items; Tab leaves the menu, back
  // to its trigger. The footer's own controls keep those keys.
  const claimKey = (e: Pick<KeyboardEvent, "key" | "target" | "preventDefault" | "stopPropagation">) => {
    const at = e.target as Element | null;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = items.indexOf(at as HTMLElement);
    const inFooter = i < 0 && at !== menuRef.current && !!menuRef.current?.contains(at);
    if (e.key === "Enter" || e.key === " ") {
      // The item's own click; the page's shortcut on that key stays out of it.
      if (i >= 0) e.stopPropagation();
      return;
    }
    const to = { ArrowDown: (i + 1) % items.length, ArrowUp: i < 0 ? items.length - 1 : (i + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[e.key];
    const leaves = e.key === "Escape" || (e.key === "Tab" && !footer);
    if (!leaves && e.key !== "ArrowLeft" && e.key !== "ArrowRight" && (to === undefined || inFooter)) return;
    e.preventDefault();
    e.stopPropagation();
    if (leaves) closeToTrigger();
    else if (to !== undefined) items[to]?.focus();
  };
  const closeToTrigger = () => {
    setOpen(false);
    ref.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus({ preventScroll: true });
  };
  // Opened, the menu has the focus: its first item, or itself while empty.
  const shown = open && (!portal || !!place);
  useEffect(() => {
    if (shown) (menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]') ?? menuRef.current)?.focus({ preventScroll: true });
  }, [shown]);
  const claimKeyRef = useRef(claimKey);
  claimKeyRef.current = claimKey;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => claimKeyRef.current(e);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);
  // The outside press; Escape stays above, where the menu claims its keys.
  useDismiss([ref, menuRef], () => setOpen(false), open, { escape: false });

  return (
    <div
      ref={ref}
      className="relative"
      onKeyDown={(e) => {
        if (open) claimKey(e);
      }}
    >
      {trigger ? (
        <div
          role="button"
          tabIndex={0}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={ariaLabel}
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest("a")) toggle();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle();
            }
          }}
          className={cn(
            "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-400",
            below ? "rounded-md" : "rounded-xl",
          )}
        >
          {trigger}
        </div>
      ) : variant === "link" && !icon ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={ariaLabel}
          className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200"
        >
          {label}
          <ChevronDown size={12} className={cn("transition-transform", open && "rotate-180")} />
        </button>
      ) : (
      <Button
        type="button"
        variant={icon ? "ghost" : variant === "link" ? "secondary" : variant}
        size={icon ? (size === "sm" ? "iconSm" : "icon") : size}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        active={icon ? open : undefined}
      >
        {icon ?? (
          <>
            {label}
            <ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} />
          </>
        )}
      </Button>
      )}

      {shown && maybePortal(
        <div
          ref={menuRef}
          role="menu"
          tabIndex={-1}
          aria-label={ariaLabel}
          style={portal ? (place ?? undefined) : undefined}
          className={cn(
            // On the page body it clears the image view (100) and dialogs (950).
            portal ? "z-[960]" : "z-50",
            "rounded-lg border border-line-strong bg-raised shadow-panel py-1 outline-none",
            portal ? "" : trigger && !below ? (onLeft ? "absolute right-full top-2 mr-2" : "absolute left-full top-2 ml-2") : "absolute right-0 top-full mt-1",
            footer || (trigger && !below) || items.some((x) => x.group) ? "w-max min-w-[16rem] max-w-[min(24rem,calc(100vw-16px))]" : "min-w-[180px]",
          )}
        >
          {items.map((item, i) => (
            <React.Fragment key={i}>
            {item.group && item.group !== items[i - 1]?.group && (
              <div className={cn("px-3 pb-1 pt-2 text-2xs font-medium uppercase tracking-wider text-faint", i > 0 && "mt-1 border-t border-line")}>
                {item.group}
              </div>
            )}
            {item.divider && <div className="my-1 border-t border-line" />}
            <button
              type="button"
              role="menuitem"
              className={cn(
                "w-full flex items-center gap-2 px-3 py-2 text-sm transition-colors text-left focus-visible:shadow-none focus-visible:outline-none",
                item.variant === "danger"
                  ? "text-red-300 hover:bg-red-600/15 focus-visible:bg-red-600/15"
                  : "text-neutral-200 hover:bg-line focus-visible:bg-line",
              )}
              onClick={() => {
                // Before the item acts: what it opens takes the focus from
                // the trigger, and gives it back there.
                closeToTrigger();
                item.onClick();
              }}
            >
              {item.icon}
              {item.label}
              {item.hint && <span className="ml-auto shrink-0 whitespace-nowrap pl-3">{item.hint}</span>}
            </button>
            </React.Fragment>
          ))}
          {footer && <div className="mt-1 border-t border-line px-3 pb-1 pt-2">{footer}</div>}
        </div>
      )}
    </div>
  );

  function maybePortal(node: React.ReactNode) {
    return portal ? createPortal(node, document.body) : node;
  }
}
