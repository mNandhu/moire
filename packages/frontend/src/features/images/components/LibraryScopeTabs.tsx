import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import { scanLabel, useLibraryShownCounts, type Library } from "@/features/library/lib/libraries";

/**
 * Which libraries the gallery shows: all of them (the default, newest first)
 * or one. A scope, not a filter: it sits as tabs on the gallery band instead
 * of in the filter panel, so where you are is always visible. Hidden with
 * fewer than two libraries, where there is nothing to choose.
 */
export function LibraryScopeTabs({
  libraries,
  value,
  onChange,
}: {
  libraries: Library[];
  value: string | undefined;
  onChange: (libraryId: string | undefined) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const many = libraries.length >= 2;
  const { data: shownCounts, isPlaceholderData } = useLibraryShownCounts(libraries, many);
  // The active tab is always in view, however it was picked (the search box,
  // a link, Back): the row scrolls to it, the page doesn't move.
  useEffect(() => {
    const nav = navRef.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab) return;
    // Where the tab sits in the row's content, whatever the row's offset parent.
    const left = tab.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft;
    const right = left + tab.offsetWidth;
    const pad = 24;
    let to: number | null = null;
    if (left - pad < nav.scrollLeft) to = left - pad;
    else if (right + pad > nav.scrollLeft + nav.clientWidth) to = right + pad - nav.clientWidth;
    // At once on the first paint; a glide when it changes after.
    if (to !== null) nav.scrollTo({ left: Math.max(0, to), behavior: shown.current ? "smooth" : "auto" });
    shown.current = true;
  }, [value, many]);
  if (!many) return null;
  const tabs = [
    { id: undefined, label: "All libraries", count: undefined, scan: undefined },
    ...libraries.map((l) => ({
      id: l._id as string | undefined,
      label: l.name || l.path,
      // What its gallery would show; the scanned count until that answers.
      // (A library the last answer predates keeps its scanned count too.)
      count: shownCounts && (l._id in shownCounts || !isPlaceholderData) ? (shownCounts[l._id] ?? 0) : l.indexed_count,
      scan: l.scanning ? scanLabel(l) : undefined,
    })),
  ];
  return (
    <nav
      ref={navRef}
      className="flex gap-1 overflow-x-auto px-4 md:px-6 [scrollbar-width:none]"
      aria-label="Library"
    >
      {tabs.map((tab) => {
        const on = tab.id === value;
        return (
          <button
            key={tab.id ?? "all"}
            type="button"
            onClick={() => onChange(tab.id)}
            aria-current={on ? "page" : undefined}
            className={cn(
              "shrink-0 inline-flex items-center gap-1.5 max-w-[16rem] px-3 py-2.5 text-sm border-b-2 transition-colors",
              on
                ? "border-brand-400 text-neutral-50 font-medium"
                : "border-transparent text-muted hover:text-neutral-100",
            )}
          >
            <span className="truncate">{tab.label}</span>
            {tab.scan ? (
              <span className="text-xs text-brand-300 whitespace-nowrap">{tab.scan}</span>
            ) : tab.count != null && (
              <span className="text-xs text-faint tabular-nums">
                {tab.count.toLocaleString()}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
