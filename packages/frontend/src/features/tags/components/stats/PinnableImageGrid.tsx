import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { PendingVeil, PinButton } from "./PinButton";
import { useImageFeed } from "@/features/images/hooks/useImageFeed";
import { useOpenImage } from "@/features/images/hooks/useOpenImage";
import { usePinCover } from "@/features/characters/hooks/usePinCover";
import type { Filters } from "@/features/images/lib/imageFilter";

/**
 * A tag's images in the Tags page's side panel, newest first, as a narrow
 * 3-wide strip of squares. Clicking one opens it in the viewer over the
 * current page, paging through these images; the pin on hover makes it the
 * cover of `pinTag`. The tag's own page uses the gallery's grid instead
 * (PinnableGallery).
 */
export function PinnableImageGrid({
  filters,
  context,
  pinTag,
  pinned,
  noun,
  count,
  pageSize,
  onPick,
}: {
  filters: Filters;
  /** What the images are, named in the view's corner (the tag, the character). */
  context: string;
  /** The tag whose cover the pin sets. */
  pinTag: string;
  pinned: string | null;
  noun: "avatar" | "cover";
  count: number;
  pageSize: number;
  /** Pinning goes through this instead (a character's avatar opens the crop
   * dialog); unpinning stays here. */
  onPick?: (imageId: string) => void;
}) {
  const { pin, pending } = usePinCover(noun);
  const open = useOpenImage(filters, context);
  const { items, hasNextPage, fetchNextPage, isFetchingNextPage, isLoading } = useImageFeed(filters, pageSize);

  return (
    <section>
      <h3 className="text-2xs uppercase tracking-wider text-faint mb-2">
        Images · {count.toLocaleString()}
      </h3>
      <div className="grid grid-cols-3 gap-1">
        {isLoading &&
          Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="aspect-square rounded" />)}
        {items.map((img) => {
          const on = img._id === pinned;
          return (
            <div key={img._id} className="group/img relative aspect-square rounded overflow-hidden bg-raised">
              <button
                type="button"
                onClick={() => open(img._id)}
                aria-label={`Open ${img.path}`}
                className="absolute inset-0 hover:opacity-90"
              >
                <img src={img.thumb_url} alt="" loading="lazy" className="w-full h-full object-cover" />
              </button>
              {/* A sibling of the open button, not inside it. */}
              {pending === img._id && <PendingVeil />}
              <PinButton
                on={on}
                pending={pending === img._id}
                disabled={pending !== null}
                noun={noun}
                onClick={() => (onPick && !on ? onPick(img._id) : void pin(pinTag, img._id, { unpin: on }))}
              />
            </div>
          );
        })}
      </div>
      {hasNextPage && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
        >
          {isFetchingNextPage ? "Loading…" : "More images"}
        </Button>
      )}
    </section>
  );
}
