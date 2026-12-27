import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

/** The panel beside the list, and the gap between them (px). */
export const ASIDE = 290;
export const ASIDE_GAP = 6;
/** How long the pointer rests on a row before the panel follows it: on its
 * way to the panel it crosses others. */
const ASIDE_DELAY = 100;

export type AsidePlace = { at: "left" | "right" | "under"; from: "top" | "bottom"; max: number };

/** A Picker's `aside`: which row's panel shows, and where it fits beside the
 * list (`popRef`), or, without room or a pointer (`touch`), which row is
 * unfolded in the list (`listRef`). `active`: the row pointed at or moved to. */
export function usePickerAside({ on, open, touch, side, active, popRef, listRef }: {
  on: boolean; open: boolean; touch: boolean; side: "down" | "up"; active: string | undefined;
  popRef: RefObject<HTMLElement | null>; listRef: RefObject<HTMLElement | null>;
}) {
  const [place, setPlace] = useState<AsidePlace>();
  const [shownFor, setShownFor] = useState<string>();
  const [unfolded, setUnfolded] = useState<string>();
  const byPointer = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const pointer = useRef({ x: 0, y: 0 });
  // After the list was put in its place, before it is painted. Settles at
  // once: set only when it differs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const pop = open && on ? popRef.current?.getBoundingClientRect() : undefined;
    if (!pop) return;
    const room = ASIDE + ASIDE_GAP + 8;
    const below = window.innerHeight - pop.top - 8;
    const above = pop.bottom - 8;
    const from = side === "down" && below >= Math.min(320, above) ? "top" : "bottom";
    const next: AsidePlace = {
      at: touch ? "under" : pop.right + room <= window.innerWidth ? "right" : pop.left >= room ? "left" : "under",
      from, max: Math.round(from === "top" ? below : above),
    };
    if (next.at !== place?.at || next.from !== place.from || next.max !== place.max) setPlace(next);
  });
  const follow = (value: string | undefined, wait: number) => {
    window.clearTimeout(timer.current);
    if (wait) timer.current = window.setTimeout(() => setShownFor(value), wait);
    else setShownFor(value);
  };
  useEffect(() => {
    if (!open) return;
    follow(active, byPointer.current ? ASIDE_DELAY : 0);
    return () => window.clearTimeout(timer.current);
  }, [open, active]);
  // Unfolded further than the list shows: its row goes to the top.
  useEffect(() => {
    const list = listRef.current, more = list?.querySelector("[data-unfolded]");
    if (!list || !more?.previousElementSibling) return;
    const box = list.getBoundingClientRect();
    if (more.getBoundingClientRect().bottom > box.bottom) list.scrollTop += more.previousElementSibling.getBoundingClientRect().top - box.top;
  }, [unfolded, listRef]);
  const under = place?.at === "under";
  return {
    /** Told in the list itself. */
    under,
    /** Beside it, and for which row. */
    beside: open && on && place && !under ? { place, value: shownFor } : undefined,
    unfolded, setUnfolded,
    /** The keyboard has the list again. */
    byKeys: () => { byPointer.current = false; },
    /** A row was pointed at. */
    pointed: () => { byPointer.current = true; },
    /** The panel was reached: it stays on its row. */
    reached: () => { byPointer.current = false; follow(shownFor, 0); },
    /** Heading for the panel: the rows on the way don't take it over. */
    onListMove: (e: MouseEvent) => {
      const dx = e.clientX - pointer.current.x, dy = e.clientY - pointer.current.y;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (active !== shownFor && Math.abs(dx) >= Math.abs(dy) && (place?.at === "left" ? dx < 0 : dx > 0)) follow(active, ASIDE_DELAY);
    },
    reset: () => { setUnfolded(undefined); setShownFor(undefined); byPointer.current = false; },
  };
}
