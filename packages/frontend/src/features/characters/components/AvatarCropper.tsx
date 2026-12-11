import { useEffect, useRef } from "react";
import { ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "@/lib/cn";
import { CharacterAvatar } from "./CharacterAvatar";
import { cropFocus, cropRange, panCrop, zoomCrop, type Crop } from "@/features/characters/lib/character";

// One wheel notch (100 px of delta) zooms by about a fifth.
const WHEEL_ZOOM = 0.002;
// An arrow key moves the image this many screen pixels; + and - zoom by this.
const KEY_PAN = 12;
const KEY_ZOOM = 1.15;

/**
 * The round avatar crop of an image: drag (or the arrow keys) to move it,
 * scroll, the slider or + and - to zoom. Shows exactly what the avatar will show
 * (the same `avatarCrop` every avatar uses), with the corners dimmed around
 * the circle, and the avatar at the sizes it appears in beside it.
 */
export function AvatarCropper({
  src,
  aspect,
  crop,
  onChange,
  aside,
  className,
}: {
  src: string;
  aspect: number;
  crop: Crop;
  onChange: (crop: Crop) => void;
  /** Beside the zoom slider (a Back to face button). */
  aside?: React.ReactNode;
  /** Its width; the crop fills it. */
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Pointer and wheel handlers read the crop as it is now, not as it was
  // when they were made.
  const now = useRef({ crop, onChange, aspect });
  useEffect(() => {
    now.current = { crop, onChange, aspect };
  });
  const drag = useRef<{ x: number; y: number } | null>(null);

  // Not React's onWheel: it listens passively, so the dialog body would
  // scroll under the cropper as well.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const { crop, onChange, aspect } = now.current;
      const next = zoomCrop(crop, Math.exp(-e.deltaY * WHEEL_ZOOM), aspect);
      now.current.crop = next;
      onChange(next);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const { min, max } = cropRange(aspect);
  // The slider runs evenly in zoom steps: 0 the whole image, 1 the closest.
  const level = Math.log(max / crop.size) / Math.log(max / min);
  const focus = cropFocus(crop);

  return (
    <div className={cn("space-y-3", className)}>
      <div className="relative">
        <div
          ref={box}
          tabIndex={0}
          role="group"
          aria-label="Avatar crop"
          className="relative aspect-square w-full cursor-grab touch-none select-none overflow-hidden rounded-xl bg-raised outline-none ring-brand-500/70 focus-visible:ring-2 active:cursor-grabbing"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerMove={(e) => {
            const from = drag.current;
            if (!from) return;
            drag.current = { x: e.clientX, y: e.clientY };
            const view = e.currentTarget.getBoundingClientRect().width;
            // Several moves can come between renders: build on the latest.
            const next = panCrop(now.current.crop, e.clientX - from.x, e.clientY - from.y, view, aspect);
            now.current.crop = next;
            onChange(next);
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onKeyDown={(e) => {
            const view = e.currentTarget.getBoundingClientRect().width;
            const pan: Record<string, [number, number]> = {
              ArrowLeft: [KEY_PAN, 0],
              ArrowRight: [-KEY_PAN, 0],
              ArrowUp: [0, KEY_PAN],
              ArrowDown: [0, -KEY_PAN],
            };
            let next: Crop | null = null;
            if (pan[e.key]) next = panCrop(crop, pan[e.key][0], pan[e.key][1], view, aspect);
            else if (e.key === "+" || e.key === "=") next = zoomCrop(crop, KEY_ZOOM, aspect);
            else if (e.key === "-") next = zoomCrop(crop, 1 / KEY_ZOOM, aspect);
            if (!next) return;
            e.preventDefault();
            onChange(next);
          }}
        >
          <CharacterAvatar
            src={src}
            face={null}
            focus={focus}
            aspect={aspect}
            className="pointer-events-none absolute inset-0 h-full w-full rounded-none"
          />
          {/* The circle the avatar keeps; the corners it drops, dimmed. */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-white/70"
            style={{ boxShadow: "0 0 0 200px rgb(0 0 0 / 0.55)" }}
          />
        </div>
        {/* The avatar small, in the corner the circle drops. Sized from the
            box (13% and 7%, 1% in) so both stay outside the circle. */}
        <span aria-hidden className="pointer-events-none absolute bottom-[1%] right-[1%] w-[13%]">
          <CharacterAvatar
            src={src}
            face={null}
            focus={focus}
            aspect={aspect}
            className="aspect-square w-full ring-2 ring-black/50"
          />
        </span>
        <span aria-hidden className="pointer-events-none absolute bottom-[15.5%] right-[1%] w-[7%]">
          <CharacterAvatar
            src={src}
            face={null}
            focus={focus}
            aspect={aspect}
            className="aspect-square w-full ring-2 ring-black/50"
          />
        </span>
      </div>
      <div className="flex items-center gap-2 text-muted">
        <label className="flex min-w-0 flex-1 items-center gap-2">
          <ZoomOut size={14} aria-hidden />
          <input
            type="range"
            aria-label="Zoom"
            min={0}
            max={1}
            step={0.01}
            value={Number.isFinite(level) ? level : 0}
            onChange={(e) => {
              const size = max / Math.pow(max / min, Number(e.target.value));
              onChange(zoomCrop(crop, crop.size / size, aspect));
            }}
            className="min-w-0 flex-1 accent-brand-500"
          />
          <ZoomIn size={14} aria-hidden />
        </label>
        {aside}
      </div>
    </div>
  );
}
