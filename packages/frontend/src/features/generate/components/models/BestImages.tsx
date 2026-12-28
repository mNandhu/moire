import { useLocation } from "react-router-dom";
import { Skeleton } from "@/components/ui/Skeleton";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { cn } from "@/lib/cn";
import { stepsState } from "@/lib/stepList";
import { contextState } from "@/lib/viewContext";
import { ShelfImage } from "@/features/discover/components/DiscoverSection";
import { ImageLink } from "@/features/images/components/ImageLink";
import { imageHref, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { shapeOf } from "../../lib/modelPage";
import { Carousel, rowHeight, rowItem } from "./Carousel";

/** A model's best images, each opening in the viewer. */
export function BestImages({ items, filters, context, strip }: { items: FeedItem[] | undefined; filters: Filters; context: string; /** Lower, one of the page's rows. */ strip?: boolean }) {
  const location = useLocation();
  if (!items) return <Skeleton className={cn("w-full rounded-xl", rowHeight(strip))} />;
  if (!items.length) return null;
  const state = { ...withBackgroundLocation(location), ...stepsState({ name: `best:${context}`, items }), ...contextState(context) };
  return (
    <Carousel label="Best images" strip={strip} count={items.length}>
      {items.map((img) => (
        <ImageLink key={img._id} to={imageHref(img._id, filters)} state={state} aria-label={img.path} style={{ aspectRatio: shapeOf(img) }} className={rowItem(strip)}>
          {img.thumb_url && <ShelfImage src={img.thumb_url} blurhash={img.blurhash} />}
        </ImageLink>
      ))}
    </Carousel>
  );
}
