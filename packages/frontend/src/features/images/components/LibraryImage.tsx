import { useState, type ComponentPropsWithoutRef } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/cn";
import { smallThumb } from "@/lib/media";
import { useOriginalUrl, useThumb } from "@/features/images/lib/queries";

/** What stands in for an image that is deleted, hidden or won't load. */
export function Gone({ className }: { className?: string }) {
  return (
    <span className={cn("flex h-full w-full flex-col items-center justify-center gap-1 text-faint", className)}>
      <ImageOff size={18} />
      <span className="text-2xs">Unavailable</span>
    </span>
  );
}

/** An image of the library, filling its box: its thumbnail (`known`, or
 * looked up), a stamp-sized copy when `small`, or the `original` with the
 * thumbnail until it is there or if it fails. Nothing to show: `Gone`. */
export function LibraryImage({ id, known, size = "thumb", className, ...img }: {
  id: string;
  known?: string | null;
  size?: "small" | "thumb" | "original";
} & Omit<ComponentPropsWithoutRef<"img">, "src" | "onError" | "id">) {
  const original = useOriginalUrl(size === "original" ? id : undefined);
  const { src, gone } = useThumb(id, known);
  const [failed, setFailed] = useState<string[]>([]);
  const url = [original, size === "small" ? smallThumb(src) : src].find((u) => u && !failed.includes(u));
  if (!url) return gone || failed.length ? <Gone /> : null;
  return (
    <img alt="" {...img} src={url} className={cn("h-full w-full", className)}
      onError={() => setFailed((f) => [...f, url])} />
  );
}
