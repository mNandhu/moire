import { Columns2 } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { compareHref } from "@/features/compare/lib/compareUrl";
import { ImageLink } from "@/features/images/components/ImageLink";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { imageHref } from "@/features/images/lib/imageFilter";
import { getBackgroundLocation } from "@/lib/backgroundLocation";
import type { RemixInfo } from "../lib/generate";
import { scaleOf } from "../lib/startImage";

/** The image this one was drawn over, for a Hires or Image to image made here:
 * it opens, and the two compare. Nothing once that image is gone or hidden. */
export function DrawnFrom({ info, width }: { info: RemixInfo; width?: number | null }) {
  const location = useLocation();
  const from = info.start;
  if (!from) return null;
  const scale = scaleOf(from.width, width);
  return (
    <div role="group" aria-label="Original" className="flex items-center gap-3">
      {/* Still over the page this one is open over, and Back leads here. */}
      <ImageLink to={imageHref(from.image_id)} state={{ backgroundLocation: getBackgroundLocation(location) }} aria-label="Open the original"
        className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
        <span className="h-16 w-12 shrink-0 overflow-hidden rounded-lg bg-raised">
          <LibraryImage id={from.image_id} known={from.thumb_url} size="small" className="object-cover transition-opacity group-hover:opacity-80" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-neutral-100">Made from this image</span>
          <span className="mt-0.5 block text-xs tabular-nums text-muted">{[scale && `${scale}x`, `Denoise ${from.denoise}`].filter(Boolean).join(" · ")}</span>
        </span>
      </ImageLink>
      <Link to={compareHref([from.image_id, info.image_id])} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted hover:bg-white/[0.06] hover:text-neutral-100">
        <Columns2 size={13} />Compare
      </Link>
    </div>
  );
}
