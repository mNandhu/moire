import { useLayoutEffect, useState, type RefObject } from "react";

/** An element's height, kept current; 0 until `ready` puts it on the page. */
export function useHeight(ref: RefObject<HTMLElement | null>, ready: boolean) {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!ready || !el) return;
    const measure = () => setHeight(Math.ceil(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, ready]);
  return height;
}
