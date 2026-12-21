import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { scrolledAway } from "@/lib/viewportFit";

/** What can be seen of `el`'s surroundings: the boxes that clip it. */
function clips(el: HTMLElement) {
  const boxes = [{ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (/auto|scroll|hidden|clip/.test(s.overflowX + s.overflowY)) boxes.push(p.getBoundingClientRect());
  }
  return boxes;
}

/**
 * The fixed position of a popover drawn on the page body, kept by its trigger
 * while open: through scrolls and through layout shifts that send no event
 * (text streaming in above, a header folding away). Once the trigger is
 * scrolled out of sight or hidden, `onGone` closes the popover rather than
 * leave it floating on its own.
 */
export function useAnchoredPlace(
  active: boolean,
  trigger: RefObject<HTMLElement | null>,
  placeOf: (r: DOMRect) => CSSProperties,
  onGone: () => void,
) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const placeRef = useRef(placeOf);
  placeRef.current = placeOf;
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  useLayoutEffect(() => {
    if (!active) return;
    let frame = 0;
    let last = "";
    let wasShown = false;
    const follow = () => {
      const el = trigger.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const next = placeRef.current(r);
      const key = JSON.stringify(next);
      if (key !== last) {
        // Only a trigger that has moved (or just opened) can have left.
        const sized = r.width > 0 || r.height > 0;
        if (wasShown && (!sized || scrolledAway(r, clips(el)))) return goneRef.current();
        wasShown ||= sized;
        last = key;
        setPlace(next);
      } else if (wasShown && !r.width && !r.height) return goneRef.current();
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [active, trigger]);
  return place;
}
