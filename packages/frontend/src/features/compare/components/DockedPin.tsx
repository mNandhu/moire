import type { PointerEvent } from "react";
import { useLocation } from "react-router-dom";
import { Columns2, PictureInPicture2, Pin, X } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { ImageLink } from "@/features/images/components/ImageLink";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { imageHref } from "@/features/images/lib/imageFilter";
import { imageName } from "@/features/images/lib/triageUndo";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { useCompareLatest } from "../hooks/useCompareLatest";
import { usePinDocked } from "../hooks/usePinDocked";
import { usePinned } from "../lib/pin";
import { carryOut, SLOP } from "./FloatingPin";

const BUTTON = "grid h-7 w-7 place-items-center rounded-lg text-muted transition-colors hover:bg-line hover:text-neutral-100";

/** The pinned image at the head of a column of new ones (`list`, the name
 * they are published under), which scroll by beneath it. Detached, or dragged
 * by its header, it leaves the column and floats. */
export function DockedPin({ list }: { list: string }) {
  const [pin, setPin] = usePinned();
  const location = useLocation();
  const { docked, setDocked } = usePinDocked();
  const compareLatest = useCompareLatest(list);
  if (!pin || !docked) return null;

  const lift = (down: PointerEvent) => {
    if (down.button || !down.isPrimary || (down.target as HTMLElement).closest("button")) return;
    const move = (e: globalThis.PointerEvent) => {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < SLOP) return;
      done();
      carryOut(e.clientX, e.clientY);
      setDocked(false);
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  };

  return (
    <section aria-label="Pinned image" className="sticky top-0 z-20 overflow-clip rounded-2xl border border-line-strong bg-surface shadow-panel">
      {/* Its own colours fill what its shape leaves of the column. Clipped, not
        * hidden: past its edges, a focus could scroll the card to it. */}
      <div aria-hidden className="absolute inset-0 scale-125 opacity-35 blur-2xl">
        <LibraryImage key={pin.id} id={pin.id} size="small" className="object-cover" />
      </div>
      <div onPointerDown={lift} className="relative flex h-10 cursor-grab touch-none select-none items-center gap-1.5 pl-3 pr-1.5 text-xs active:cursor-grabbing">
        <Pin size={13} aria-hidden className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-medium text-neutral-100">{pin.remix ? "Original" : imageName(pin.id)}</span>
        {compareLatest && (
          <Tooltip bubble content="Compare with the latest image">
            <button type="button" aria-label="Compare with the latest image" className={BUTTON} onClick={compareLatest}><Columns2 size={15} /></button>
          </Tooltip>
        )}
        <Tooltip bubble content="Detach">
          <button type="button" aria-label="Detach" className={BUTTON} onClick={() => setDocked(false)}><PictureInPicture2 size={15} /></button>
        </Tooltip>
        <button type="button" aria-label="Unpin" className={BUTTON} onClick={() => setPin(null)}><X size={15} /></button>
      </div>
      <ImageLink to={imageHref(pin.id)} state={withBackgroundLocation(location)} aria-label="Open the pinned image"
        className="relative block h-[min(32dvh,26rem)] px-1.5 pb-1.5">
        <LibraryImage key={pin.id} id={pin.id} size="original" className="object-contain" />
      </ImageLink>
    </section>
  );
}
