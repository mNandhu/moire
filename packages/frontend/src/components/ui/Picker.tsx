import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "@/hooks/useDismiss";
import { focusables } from "@/hooks/useModalKeys";
import { Check, ChevronDown, Search } from "lucide-react";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { fuzzyRank } from "@/lib/fuzzy";
import { useKeepInViewport } from "@/hooks/useKeepInViewport";
import { useAnchoredPlace } from "@/hooks/useAnchoredPlace";

export type PickerOption = {
  value: string;
  label: string;
  /** Quiet text at the row's end (a count, a note). */
  hint?: React.ReactNode;
  /** Drawn before the label (a size preset's outline). */
  icon?: React.ReactNode;
  /** Quieter text right after the label. */
  detail?: string;
  /** Shown faded: there for completeness, nothing behind it yet. */
  dim?: boolean;
  /** Heading the option sits under; consecutive options share it. */
  group?: string;
  /** Indented under the option before it (a workflow's versions). */
  indent?: boolean;
  /** Extra words fuzzy search matches on besides the label. */
  keywords?: string;
  /** Left out of the list until a search matches it. */
  searchOnly?: boolean;
  /** Drawn in place of the label, detail and hint; `name` says the row then. */
  content?: React.ReactNode;
  /** The row's accessible name, when its text alone doesn't read well. */
  name?: string;
};

/** Lists longer than this get a search box. */
const SEARCH_FROM = 8;
/** The panel beside the list, and the gap between them (px). */
const ASIDE = 290;
const ASIDE_GAP = 6;
/** How long the pointer rests on a row before the panel follows it: on its
 * way to the panel it crosses others. */
const ASIDE_DELAY = 100;

/** The open list, for a control in `aside`: close it, back on its button, or
 * give the focus back to it (that control went away). */
export type PickerList = { close: () => void; focus: () => void };

type AsidePlace = { at: "left" | "right" | "under"; from: "top" | "bottom"; max: number };

/**
 * The app's dropdown: use it instead of a native `<select>` (see CLAUDE.md).
 * A button showing the chosen option opens a list under it; long lists get a
 * search box that fuzzy-matches as you type (`bdhand` finds `badhandv4`).
 * Arrow keys move, Enter picks, Escape closes without reaching the page's
 * own shortcuts. The list renders inline, so a surrounding panel that
 * closes on outside clicks keeps it as its own.
 *
 * Given an array `value`, it picks several: each pick toggles one option
 * (`onChange` gets the option's value) and the list stays open.
 *
 * `aside` tells more of the row pointed at or moved to, in a panel beside the
 * list. Without room there, or without a pointer to point with, each row gets
 * a chevron that opens it underneath instead. Best with `portal`, so nothing
 * clips it.
 */
export function Picker({
  value,
  options,
  onChange,
  placeholder = "Choose…",
  "aria-label": ariaLabel,
  current,
  searchable,
  className,
  trigger,
  align = "left",
  side = "down",
  disabled,
  defaultOpen = false,
  onClose,
  pinned,
  checks = true,
  footer,
  portal = false,
  fill = false,
  onOpen,
  aside,
  listClassName,
}: {
  value: string | readonly string[];
  options: readonly PickerOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  "aria-label"?: string;
  /** What is chosen, said after the button's name ("Drafts: 2"), for a
   * trigger whose name would otherwise hide it. */
  current?: string;
  /** Show the search box; by default only for long lists. */
  searchable?: boolean;
  className?: string;
  /** A custom trigger in place of the default field-styled button. */
  trigger?: (props: { open: boolean; label: string | null }) => React.ReactNode;
  align?: "left" | "right";
  /** Open below the trigger, or above it (for controls near the bottom). */
  side?: "down" | "up";
  disabled?: boolean;
  /** Start open (a picker shown in answer to a click elsewhere). */
  defaultOpen?: boolean;
  /** Called when the list closes, picked or not. */
  onClose?: () => void;
  /** An option kept at the top whatever the search ("Create …"); given the search text. */
  pinned?: (query: string) => PickerOption | undefined;
  /** Tick the chosen option; without, it is only highlighted. */
  checks?: boolean;
  /** Under the list (an action like "Manage …"); clicking it is the caller's. */
  footer?: React.ReactNode;
  /** Draw the list on the page body, placed by the trigger: for a picker
   * inside something that clips (the sidebar). */
  portal?: boolean;
  /** A custom trigger as wide as the picker. */
  fill?: boolean;
  /** Called when the list opens. */
  onOpen?: () => void;
  /** More on a row, null for none: beside the list, or under the row. */
  aside?: (o: PickerOption, under: boolean, list: PickerList) => React.ReactNode;
  /** The popover's width and the list's height, in place of the usual. */
  listClassName?: { pop?: string; list?: string };
}) {
  const [open, setOpen] = useState(defaultOpen);
  const wasOpen = useRef(open);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => {
    if (wasOpen.current && !open) onCloseRef.current?.();
    if (open) onOpenRef.current?.();
    wasOpen.current = open;
  }, [open]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const place = useAnchoredPlace(
    open && portal,
    buttonRef,
    (r) => ({
      position: "fixed",
      minWidth: r.width,
      ...(align === "right" ? { right: window.innerWidth - r.right } : { left: r.left }),
      ...(side === "up" ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    }),
    () => close(false),
  );
  // On the page body the list is drawn a render after `open`, once it has a place.
  const drawn = open && (!portal || !!place);
  useKeepInViewport(popRef, drawn);
  const listId = useId();
  const withSearch = searchable ?? options.length > SEARCH_FROM;

  const shown = useMemo(() => {
    const q = query.trim();
    const ranked = q
      ? fuzzyRank(q, options, (o) => (o.keywords ? `${o.label} ${o.keywords}` : o.label), options.length)
      : options.filter((o) => !o.searchOnly);
    const top = pinned?.(q);
    return top ? [top, ...ranked] : ranked;
  }, [options, query, pinned]);
  const multiple = typeof value !== "string";
  const isOn = (o: PickerOption) => (multiple ? value.includes(o.value) : o.value === value);
  const chosenLabel = multiple
    ? options.filter(isOn).map((o) => o.label).join(", ") || null
    : (options.find(isOn)?.label ?? null);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    setUnfolded(undefined);
    setAsideFor(undefined);
    byPointer.current = false;
    if (refocus) buttonRef.current?.focus();
  };
  const own: PickerList = { close: () => close(), focus: () => (searchRef.current ?? listRef.current)?.focus({ preventScroll: true }) };
  const pick = (o: PickerOption) => {
    onChange(o.value);
    if (!multiple) close();
  };

  // The panel beside the list: which row's it is, and where it fits.
  const touch = useMediaQuery("(hover: none)");
  const [asidePlace, setAsidePlace] = useState<AsidePlace>();
  const [asideFor, setAsideFor] = useState<string>();
  const [unfolded, setUnfolded] = useState<string>();
  const asideRef = useRef<HTMLDivElement>(null);
  const byPointer = useRef(false);
  const asideTimer = useRef<number | undefined>(undefined);
  const pointer = useRef({ x: 0, y: 0 });
  // The press that opened the list, until the next one: the second press of a
  // double click lands on whatever row the list put under the pointer.
  const opening = useRef(false);
  const activeValue = shown[active]?.value;
  // After the list was put in its place, before it is painted. Settles at
  // once: set only when it differs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const pop = open && aside ? popRef.current?.getBoundingClientRect() : undefined;
    if (!pop) return;
    const room = ASIDE + ASIDE_GAP + 8;
    const below = window.innerHeight - pop.top - 8;
    const above = pop.bottom - 8;
    const from = side === "down" && below >= Math.min(320, above) ? "top" : "bottom";
    const next: AsidePlace = {
      at: touch ? "under" : pop.right + room <= window.innerWidth ? "right" : pop.left >= room ? "left" : "under",
      from, max: Math.round(from === "top" ? below : above),
    };
    if (next.at !== asidePlace?.at || next.from !== asidePlace.from || next.max !== asidePlace.max) setAsidePlace(next);
  });
  const follow = (value: string | undefined, wait: number) => {
    window.clearTimeout(asideTimer.current);
    if (wait) asideTimer.current = window.setTimeout(() => setAsideFor(value), wait);
    else setAsideFor(value);
  };
  useEffect(() => {
    if (!open) return;
    follow(activeValue, byPointer.current ? ASIDE_DELAY : 0);
    return () => window.clearTimeout(asideTimer.current);
  }, [open, activeValue]);
  const under = asidePlace?.at === "under";
  const asideOption = open && aside && asidePlace && !under ? shown.find((o) => o.value === asideFor) : undefined;
  const asideBody = asideOption && aside?.(asideOption, false, own);
  /** Heading for the panel: the rows on the way don't take it over. */
  const onListMove = (e: React.MouseEvent) => {
    const dx = e.clientX - pointer.current.x, dy = e.clientY - pointer.current.y;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (activeValue !== asideFor && Math.abs(dx) >= Math.abs(dy) && (asidePlace?.at === "left" ? dx < 0 : dx > 0)) {
      follow(activeValue, ASIDE_DELAY);
    }
  };

  // Opening starts on the chosen option; typing starts on the best match.
  useEffect(() => {
    if (!open) return;
    // A pinned option leads the list but a search still lands on its best match.
    const first = pinned?.(query.trim()) && shown.length > 1 ? 1 : 0;
    const i = query ? first : Math.max(0, shown.findIndex(isOn));
    setActive(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);
  useEffect(() => {
    // Not on a touch screen: the keyboard would come up over the list before
    // anyone asked to type. A tap on the search box brings it.
    if (drawn && withSearch && !touch) searchRef.current?.focus();
    else if (drawn) listRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, withSearch]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, drawn]);
  // Unfolded further than the list shows: its row goes to the top.
  useEffect(() => {
    const list = listRef.current, more = list?.querySelector("[data-unfolded]");
    if (!list || !more?.previousElementSibling) return;
    const box = list.getBoundingClientRect();
    if (more.getBoundingClientRect().bottom > box.bottom) list.scrollTop += more.previousElementSibling.getBoundingClientRect().top - box.top;
  }, [unfolded]);
  // Escape and the arrows are in onKeyDown below; this is the outside press.
  useDismiss([wrapRef, popRef], () => close(false), open, { escape: false });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      // Ctrl/Cmd+Enter is the page's (Generate queues on it).
      if (e.key === "ArrowDown" || (e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(true);
      }
      return;
    }
    // While open, keys belong to the list, not the page's shortcuts.
    e.stopPropagation();
    // A panel's own controls, and the footer's, are the next stop after the list, and keep
    // their keys.
    const more = [
      ...focusables(asideRef.current ?? popRef.current?.querySelector<HTMLElement>("[data-unfolded]") ?? null),
      ...focusables(popRef.current?.querySelector<HTMLElement>("[data-footer]") ?? null),
    ];
    const at = more.indexOf(e.target as HTMLElement);
    if (more.length && e.key === "Tab") {
      const to = at < 0 && e.shiftKey ? undefined : at === 0 && e.shiftKey ? searchRef.current ?? listRef.current : more[at + (e.shiftKey ? -1 : 1)];
      if (to) {
        e.preventDefault();
        to.focus();
      } else close(at >= 0);
      return;
    }
    if (at >= 0 && e.key !== "Escape") return;
    byPointer.current = false;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (e.key === "Tab") {
      close(false);
    } else if (asideBody && (e.key === "PageDown" || e.key === "PageUp")) {
      e.preventDefault();
      asideRef.current?.scrollBy({ top: (e.key === "PageDown" ? 0.8 : -0.8) * asideRef.current.clientHeight });
    } else if (aside && under && shown[active] && caretAt(e.key)) {
      e.preventDefault();
      setUnfolded(e.key === "ArrowRight" ? shown[active].value : undefined);
    }
  };

  /** Whether an arrow key has nowhere left to go in the search box. */
  function caretAt(key: string) {
    const box = searchRef.current;
    if (key === "ArrowRight") return !box || box.selectionEnd === box.value.length;
    return key === "ArrowLeft" && (!box || box.selectionEnd === 0);
  }

  return (
    <div ref={wrapRef} className={cn("relative", className)} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel && current ? `${ariaLabel}: ${current}` : ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          opening.current = !open;
          if (open) close();
          else setOpen(true);
        }}
        className={cn(
          !trigger &&
            "w-full h-9 rounded-lg bg-canvas border border-line px-3 text-sm text-left flex items-center gap-2 hover:border-line-strong focus-visible:border-brand-500/70 transition-colors disabled:opacity-50",
          // A button sizes to its content even as a block: capped, so a
          // custom trigger can cut its label short in a narrow spot.
          trigger && "block max-w-full disabled:cursor-default",
          trigger && fill && "w-full",
        )}
      >
        {trigger ? (
          trigger({ open, label: chosenLabel })
        ) : (
          <>
            <span className={cn("flex-1 truncate", chosenLabel ? "text-neutral-100" : "text-faint")}>
              {chosenLabel ?? placeholder}
            </span>
            <ChevronDown size={16} className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />
          </>
        )}
      </button>

      {drawn && maybePortal(
        <div
          ref={popRef}
          style={portal ? (place ?? undefined) : undefined}
          className={cn(
            // On the page body it clears the image view (100) and dialogs (950).
            portal ? "z-[960]" : "z-50",
            "rounded-lg border border-line-strong bg-raised shadow-panel",
            listClassName?.pop ?? "w-max max-w-[min(32rem,calc(100vw-16px))]",
            !portal && "absolute min-w-full",
            !portal && (side === "up" ? "bottom-full mb-1" : "mt-1"),
            !portal && (align === "right" ? "right-0" : "left-0"),
          )}
        >
          {withSearch && (
            <div className="flex items-center gap-2 px-3 h-9 border-b border-line">
              <Search size={14} className="text-faint shrink-0" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search…"
                aria-label="Search options"
                aria-controls={listId}
                aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
                className="flex-1 min-w-0 bg-transparent text-sm outline-none focus-visible:shadow-none placeholder:text-faint"
              />
            </div>
          )}
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel}
            aria-multiselectable={multiple || undefined}
            aria-activedescendant={!withSearch && shown[active] ? `${listId}-${active}` : undefined}
            onMouseMove={asideBody ? onListMove : undefined}
            className={cn("overflow-auto py-1 outline-none focus-visible:shadow-none", listClassName?.list ?? "max-h-72")}
          >
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-faint">No matches</li>}
            {shown.map((o, i) => {
              // Group headings only in the unfiltered list, where order is meaningful.
              const heading = !query && o.group && o.group !== shown[i - 1]?.group ? o.group : null;
              const more = under ? aside?.(o, true, own) : null;
              const isUnfolded = !!more && unfolded === o.value;
              return (
                <React.Fragment key={o.value}>
                  {heading && (
                    <li role="presentation" className="px-3 pt-2 pb-1 text-2xs uppercase tracking-wider text-faint">
                      {heading}
                    </li>
                  )}
                  <li
                    role="presentation"
                    // Moved to, not merely under a resting pointer as the
                    // list opens or scrolls: Enter picks this row.
                    onMouseMove={(e) => {
                      if (e.nativeEvent.movementX === 0 && e.nativeEvent.movementY === 0) return;
                      byPointer.current = true;
                      setActive(i);
                    }}
                    className={cn("flex", i === active ? "bg-brand-900/40" : !checks && isOn(o) && "bg-white/[0.06]")}
                  >
                    <div
                      id={`${listId}-${i}`}
                      data-index={i}
                      role="option"
                      aria-selected={isOn(o)}
                      aria-label={o.name}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        const again = opening.current && e.detail > 1;
                        opening.current = false;
                        if (!again) pick(o);
                      }}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-sm cursor-pointer",
                        o.indent && !query && "pl-7",
                        o.dim && "opacity-45",
                      )}
                    >
                      {checks && <span className="w-4 shrink-0 text-brand-300">{isOn(o) && <Check size={14} />}</span>}
                      {o.icon}
                      {o.content ?? (
                        <>
                          <span className="flex-1 min-w-0 truncate text-neutral-100">
                            {o.label}
                            {o.detail && <span className="ml-2 text-xs text-faint tabular-nums">{o.detail}</span>}
                          </span>
                          {o.hint != null && <span className="shrink-0 text-xs text-faint tabular-nums">{o.hint}</span>}
                        </>
                      )}
                    </div>
                    {/* Beside the option, whose own content isn't announced as controls. */}
                    {more && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`About ${o.label}`}
                        aria-expanded={isUnfolded}
                        // Keeps the focus where it is.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setUnfolded(isUnfolded ? undefined : o.value)}
                        className="flex w-11 shrink-0 items-center justify-center self-stretch text-faint hover:text-neutral-100"
                      >
                        <ChevronDown size={16} className={cn("transition-transform", isUnfolded && "rotate-180")} />
                      </button>
                    )}
                  </li>
                  {isUnfolded && (
                    <li role="presentation" data-unfolded className="border-b border-line bg-canvas/40 px-3 py-2.5">
                      {more}
                    </li>
                  )}
                </React.Fragment>
              );
            })}
          </ul>
          {footer && <div data-footer className="border-t border-line p-1">{footer}</div>}
          {asideBody && asidePlace && (
            <div
              ref={asideRef}
              role="group"
              aria-label={`About ${asideOption.label}`}
              // Reached: the row it tells of is the one Enter picks, and the
              // search box keeps the keyboard.
              onMouseEnter={() => {
                byPointer.current = false;
                follow(asideFor, 0);
                setActive(Math.max(0, shown.indexOf(asideOption)));
              }}
              onMouseDown={(e) => e.preventDefault()}
              style={{
                width: ASIDE,
                maxHeight: asidePlace.max,
                [asidePlace.from]: -1,
                [asidePlace.at === "left" ? "right" : "left"]: `calc(100% + ${ASIDE_GAP}px)`,
              }}
              className="scroll-more absolute overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-raised p-3 shadow-panel"
            >
              {asideBody}
            </div>
          )}
        </div>,
      )}
    </div>
  );

  function maybePortal(node: React.ReactNode) {
    return portal ? createPortal(node, document.body) : node;
  }
}
