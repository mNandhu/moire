import { PHONE } from "@/lib/screen";
import { useLayoutEffect, useRef, useState, type DependencyList } from "react";

/** On a phone, `away` folds the header and composer, which hands the log some
 * 80px. It has to take more than that to set it, or folding brings the end
 * back into view, unfolds, and so on for ever. */
const PHONE_AWAY_PX = 120;

/** A scrolling log that starts at its bottom and, while there, follows
 * what arrives. Scrolled up (well up, on a phone), `away` is true until the
 * bottom is reached again. Starts again at the bottom
 * when `deps` change (another thread, a new turn). */
export function useStickToBottom<T extends HTMLElement>(deps: DependencyList) {
  const ref = useRef<T>(null);
  const [away, setAway] = useState(false);
  const pinned = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    let last = el.scrollTop;
    const measure = () => {
      const off = el.scrollHeight - el.scrollTop - el.clientHeight;
      // Only scrolling up lets go of the bottom: a gap that opens while the
      // log itself is shrinking or growing is still to be followed.
      if (off <= 8) pinned.current = true;
      else if (el.scrollTop < last) pinned.current = false;
      last = el.scrollTop;
      const far = window.matchMedia?.(PHONE).matches ? PHONE_AWAY_PX : 8;
      if (off <= 8) setAway(false);
      else if (off > far) setAway(true);
    };
    pinned.current = true;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      measure();
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const toBottom = () => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  return { ref, away, toBottom };
}
