import { useLayoutEffect, useRef, useState, type DependencyList } from "react";

/** A scrolling log that starts at its bottom and, while there, follows
 * what arrives. Scrolled up, `away` is true. Starts again at the bottom
 * when `deps` change (another thread, a new turn). */
export function useStickToBottom<T extends HTMLElement>(deps: DependencyList) {
  const ref = useRef<T>(null);
  const [away, setAway] = useState(false);
  const pinned = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const measure = () => {
      const off = el.scrollHeight - el.scrollTop - el.clientHeight > 8;
      pinned.current = !off;
      setAway(off);
    };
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
