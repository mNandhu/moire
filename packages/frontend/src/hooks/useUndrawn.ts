import { useEffect, useState } from "react";

/** Whether the styles leave an element out (`display: none`) at the width
 * there is now, followed as the element holding it changes size. The second
 * value is the element's ref. */
export function useUndrawn<T extends HTMLElement>() {
  const [el, ref] = useState<T | null>(null);
  const [undrawn, setUndrawn] = useState(false);
  useEffect(() => {
    if (!el?.parentElement || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => setUndrawn(!el.getClientRects().length));
    seen.observe(el.parentElement);
    return () => seen.disconnect();
  }, [el]);
  return [undrawn, ref] as const;
}
