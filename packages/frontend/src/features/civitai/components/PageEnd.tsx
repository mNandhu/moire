import { useEffect, useRef } from "react";
import { Button } from "@/components/ui";
import { Spinner } from "@/components/ui/Skeleton";
import { scrollParent } from "@/lib/dom";

/** How far ahead of the end the next page is asked for. */
const AHEAD_PX = 900;

/** The end of a list paged in as it is scrolled to. After a page that failed,
 * a button asks again rather than the scrolling. */
export function PageEnd({ query }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown } }) {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError: failed, fetchNextPage } = query;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasNextPage || isFetchingNextPage || failed) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) void fetchNextPage(); }, { root: scrollParent(el), rootMargin: `0px 0px ${AHEAD_PX}px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, failed, fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <div ref={ref} className="flex h-20 items-center justify-center">
      {failed ? <Button size="sm" onClick={() => void fetchNextPage()}>Load more</Button> : isFetchingNextPage && <Spinner />}
    </div>
  );
}
