import { useLayoutEffect, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { enterGroup, imageHref, parseFilters, serializeFilters, type FeedItem } from "@/features/images/lib/imageFilter";
import { ImageLink } from "@/features/images/components/ImageLink";
import { smallThumb } from "@/lib/media";
import { getViewContext } from "@/lib/viewContext";
import { batchCount, enterBatchState, inBatch, type BatchOf } from "@/features/images/lib/batchStrip";
import { useBatchMembers } from "@/features/images/hooks/useBatchMembers";

/** A strip thumbnail: a feed row, or the open image before it loads. */
type Member = Pick<FeedItem, "_id"> & Partial<Pick<FeedItem, "path" | "thumb_url">>;

/**
 * The rest of the image's batch (see `BatchOf`), as a strip of thumbnails.
 * Picking one steps the viewer into the batch: arrows then walk its members.
 * Nothing when the image is alone in
 * its batch.
 */
export function BatchStrip({
  of,
  scope,
  currentId,
  currentThumb,
}: {
  of: BatchOf;
  scope: string;
  currentId: string;
  currentThumb?: string | null;
}) {
  const location = useLocation();
  const { members: fetched, query } = useBatchMembers(of, scope);
  // Like the stage's batch toggle, which can then lead back out.
  const enterState = enterBatchState(
    location.state,
    { id: currentId, search: location.search.replace(/^\?/, ""), context: getViewContext(location) },
    inBatch(parseFilters(new URLSearchParams(location.search)), of),
  );
  // The open image is always in it, even past the members fetched.
  const members = useMemo<Member[] | undefined>(
    () =>
      !fetched || fetched.some((m) => m._id === currentId)
        ? fetched
        : [{ _id: currentId, thumb_url: currentThumb ?? undefined }, ...fetched],
    [fetched, currentId, currentThumb],
  );
  const current = useRef<HTMLAnchorElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  // The open image in view, without scrolling the panel itself; again when
  // the strip gets its width (it loads in a hidden tab too).
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const centre = () => {
      const el = current.current;
      if (el && strip.clientWidth) strip.scrollLeft = el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2;
    };
    centre();
    let width = strip.clientWidth;
    const ro = new ResizeObserver(() => {
      if (strip.clientWidth === width) return;
      width = strip.clientWidth;
      centre();
    });
    ro.observe(strip);
    return () => ro.disconnect();
  }, [members, currentId]);
  if (!members || members.length < 2) return null;
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-muted">
        {/* The batch on its own: its Generation page, or the gallery on it,
            whose Back leads to the batches it is one of. */}
        <Link
          to={
            "genBatch" in of
              ? `/generations/${of.genBatch}`
              : `/?${serializeFilters(enterGroup({ ...parseFilters(new URLSearchParams(scope)), group: true }, of.groupId))}`
          }
          className="hover:text-neutral-100"
        >
          This batch
        </Link>{" "}
        <span className="text-faint tabular-nums">
          {batchCount(fetched, currentId).label}
        </span>
      </div>
      {/* Relative: the thumbs' offsetLeft is measured from it. */}
      <div
        ref={stripRef}
        role="group"
        aria-label="This batch"
        className="relative -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:thin]"
      >
        {members.map((m) => {
          const here = m._id === currentId;
          return (
            <ImageLink
              key={m._id}
              ref={here ? current : undefined}
              to={imageHref(m._id, query)}
              // Like the arrows: in place, and still over the gallery; a
              // batch-mate is no longer what the context names.
              replace
              state={enterState}
              aria-current={here ? "true" : undefined}
              aria-label={m.path?.split(/[\\/]/).pop()}
              className={`relative h-16 w-12 shrink-0 overflow-hidden rounded-md bg-raised transition-opacity ${
                here ? "" : "opacity-70 hover:opacity-100"
              }`}
            >
              {m.thumb_url && (
                <img src={smallThumb(m.thumb_url)} alt="" loading="lazy" className="h-full w-full object-cover" />
              )}
              {here && <span className="absolute inset-0 rounded-md ring-2 ring-inset ring-brand-400" />}
            </ImageLink>
          );
        })}
      </div>
    </div>
  );
}
