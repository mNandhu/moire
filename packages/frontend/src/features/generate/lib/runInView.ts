import { useEffect, type RefObject } from "react";
import { useClearNotice } from "@/components/ui/Toasts";

/** The runs whose card is on the screen now. */
const inView = new Map<string, number>();

export const runInView = (id: string) => inView.has(id);
export const runNoticeKey = (id: string) => `run:${id}`;

/** While the card is on the screen, no notification says what it shows; one
 * up already goes. */
export function useRunInView(id: string, card: RefObject<HTMLElement | null>) {
  const clear = useClearNotice();
  useEffect(() => {
    const el = card.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let seen = false;
    const set = (now: boolean) => {
      if (now === seen) return;
      seen = now;
      const left = (inView.get(id) ?? 0) + (now ? 1 : -1);
      if (left > 0) inView.set(id, left);
      else inView.delete(id);
      if (now) clear?.(runNoticeKey(id));
    };
    // Not for an edge of it at the top or bottom.
    const io = new IntersectionObserver(entries => set(entries[entries.length - 1].isIntersecting), { rootMargin: "-80px 0px" });
    io.observe(el);
    return () => { io.disconnect(); set(false); };
  }, [id, card, clear]);
}

/** The batches whose newest image shows on the screen now. */
let batches: readonly number[] = [];
export const batchInView = (id: number) => batches.includes(id);

/** The same for what comes of a starting image: `place` is where it shows. */
export function useBatchesInView(ids: readonly number[], place: RefObject<HTMLElement | null>) {
  const key = ids.join();
  useEffect(() => {
    const el = place.current;
    if (!el || !key || typeof IntersectionObserver === "undefined") return;
    const mine = key.split(",").map(Number);
    const seen = new IntersectionObserver(([e]) => { batches = e.isIntersecting ? mine : []; }, { threshold: 0.3 });
    seen.observe(el);
    return () => {
      seen.disconnect();
      batches = [];
    };
  }, [key, place]);
}
