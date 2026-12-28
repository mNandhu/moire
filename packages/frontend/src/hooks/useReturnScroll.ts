import { useLayoutEffect, useRef, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { scrollParent } from "@/lib/dom";

/** Where each history entry's list was scrolled to. */
const tops = new Map<string, number>();
const KEPT = 50;

function keep(entry: string, top: number) {
  // The newest last, so the oldest is what goes.
  tops.delete(entry);
  tops.set(entry, top);
  if (tops.size > KEPT) tops.delete(tops.keys().next().value!);
}

/** Going back to a list finds it where it was left: put the ref on something
 * inside its scroller. `ready`: the list is there, tall enough to scroll. A
 * link to the same page starts at the top, being another history entry. */
export function useReturnScroll(ready: boolean): RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  const { key } = useLocation();
  const opened = useRef(key);
  const restored = useRef(false);
  // Before paint, so the top never shows first.
  useLayoutEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    const el = scrollParent(ref.current);
    // The top too: the scroller may be where another list left it.
    if (el) el.scrollTop = tops.get(opened.current) ?? 0;
  }, [ready]);
  // A layout effect too, so it lets go before the page leaving empties the
  // scroller, which would be kept as scrolled to the top.
  useLayoutEffect(() => {
    const el = scrollParent(ref.current);
    if (!el || !ready) return;
    const save = () => keep(key, el.scrollTop);
    // A filter put in the address makes this another entry, scrolled already.
    save();
    el.addEventListener("scroll", save, { passive: true });
    return () => el.removeEventListener("scroll", save);
  }, [key, ready]);
  return ref;
}
