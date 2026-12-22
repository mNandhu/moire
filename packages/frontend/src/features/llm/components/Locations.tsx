import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Scan } from "lucide-react";
import { formatTag } from "@/features/tags/lib/tags";
import { cn } from "@/lib/cn";
import type { Feedback, Region } from "../lib/llmApi";
import { imageFrame } from "../lib/regions";

type Point = { name: string; color: string; boxes: Region[] };

/** The button that shows where a finding is; null when it has no place. */
export type Chip = (regions?: Region[]) => ReactNode;

export function Locations({ fb, viewer = false, children }: { fb: Feedback; viewer?: boolean; children: (chip: Chip) => ReactNode }) {
  // An outdated check may be of another picture: nothing to point at.
  if (fb.outdated) return children(() => null);
  const points: Point[] = [];
  for (const m of fb.missed) {
    if (m.verdict !== "absent" && m.regions?.length) points.push({
      name: formatTag(m.tag), boxes: m.regions,
      color: m.verdict === "partial" ? "text-sky-300" : "text-emerald-300",
    });
  }
  for (const u of fb.unwanted) {
    if (u.regions?.length) points.push({ name: u.what, boxes: u.regions, color: "text-rose-300" });
  }
  return points.length ? <Locator id={fb.image_id} points={points} viewer={viewer} layout={children} /> : children(() => null);
}

function Locator({ id, points, viewer, layout }: { id: string; points: Point[]; viewer: boolean; layout: (chip: Chip) => ReactNode }) {
  const controls = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<HTMLImageElement>();
  const [hover, setHover] = useState<number>();
  const [pin, setPin] = useState<number>();
  const active = hover ?? pin;
  useLayoutEffect(() => {
    const scope = controls.current?.closest("[data-insight-scope]");
    if (!scope) return;
    const sync = () => {
      const img = scope.querySelector<HTMLImageElement>("img[data-insight-image]");
      setImage(img?.dataset.insightImage === id ? img : undefined);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(scope, { subtree: true, attributes: true, attributeFilter: ["data-insight-image"] });
    return () => observer.disconnect();
  }, [id]);
  const chip = (p: Point, i: number) => (
    <button key={i} type="button" aria-pressed={pin === i}
      aria-label={`Locate ${p.name}`}
      className={cn("inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs [@media(pointer:coarse)]:min-h-10", p.color,
        active === i ? "border-current bg-white/10" : "border-line bg-raised/50")}
      onPointerEnter={e => { if (e.pointerType === "mouse") setHover(i); }}
      onPointerLeave={() => setHover(undefined)}
      onFocus={() => setHover(i)}
      onBlur={() => setHover(undefined)}
      onClick={() => { setPin(pin === i ? undefined : i); setHover(undefined); }}
      onKeyDown={e => { if (e.key === "Escape") { setPin(undefined); setHover(undefined); } }}>
      <Scan size={14} className="shrink-0" aria-hidden /><span className="truncate">{p.name}</span>
    </button>
  );
  return (
    <div ref={controls} role="group" aria-label="In the image">
      {image?.parentElement && createPortal(
        <Marks image={image} points={points} active={active} onHover={setHover} />,
        image.parentElement,
      )}
      {viewer && image && <div className="relative mx-auto mb-3 w-fit overflow-hidden rounded-lg lg:hidden">
        <img src={image.src} alt="" className="max-h-[26dvh] max-w-full" />
        <Highlights points={points} active={active} />
      </div>}
      {layout(regions => {
        const index = points.findIndex(p => p.boxes === regions);
        return index < 0 ? null : chip(points[index], index);
      })}
    </div>
  );
}

type Layers = { points: Point[]; active?: number };

function Marks({ image, points, active, onHover }: Layers & {
  image: HTMLImageElement; onHover: (i?: number) => void;
}) {
  const [frame, setFrame] = useState<ReturnType<typeof imageFrame>>();
  useLayoutEffect(() => {
    const measure = () => setFrame(image.complete && image.naturalWidth
      ? imageFrame(image.clientWidth, image.clientHeight, image.naturalWidth, image.naturalHeight, getComputedStyle(image).objectFit === "cover")
      : undefined);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(image);
    image.addEventListener("load", measure);
    return () => { resize.disconnect(); image.removeEventListener("load", measure); };
  }, [image]);
  useLayoutEffect(() => {
    function move(e: PointerEvent) {
      if (e.pointerType !== "mouse" || e.buttons || !frame) return;
      // Offsets are local to the image, even inside a transformed stage.
      const x = (e.offsetX - frame.left) / frame.width;
      const y = (e.offsetY - frame.top) / frame.height;
      let index = -1, area = Infinity;
      points.forEach((point, i) => {
        for (const [l, t, r, b] of point.boxes) {
          const size = (r - l) * (b - t);
          if (size < area && x >= l && x <= r && y >= t && y <= b) {
            area = size;
            index = i;
          }
        }
      });
      onHover(index < 0 ? undefined : index);
    }
    const leave = () => onHover();
    image.addEventListener("pointermove", move);
    image.addEventListener("pointerleave", leave);
    return () => { image.removeEventListener("pointermove", move); image.removeEventListener("pointerleave", leave); };
  }, [frame, image, points, onHover]);
  return frame && <div aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
    <div className="absolute overflow-hidden" style={frame}><Highlights points={points} active={active} /></div>
  </div>;
}

// One luminance mask cuts every opening out of the same veil. The soft
// falloff extends beyond the model's estimate, especially on small details.
function Highlights({ points, active }: Layers) {
  const id = useId();
  const selected = active == null ? undefined : points[active];
  const [last, setLast] = useState(selected);
  // Keep the light in place while fading out. Reuse slots across findings
  // so the browser can interpolate their positions and sizes.
  if (selected && last !== selected) setLast(selected);
  const light = selected ?? last;
  const spots = (fill: string) => light?.boxes.map(([l, t, r, b], i) => {
    const width = Math.max(0.09, (r - l) * 1.62);
    const height = Math.max(0.09, (b - t) * 1.62);
    return (
      <rect key={i} fill={`url(#${id}-${fill})`}
        className="motion-safe:transition-[x,y,width,height] motion-safe:duration-200 motion-safe:ease-out"
        x={`${(l + r - width) * 50}%`} y={`${(t + b - height) * 50}%`}
        width={`${width * 100}%`} height={`${height * 100}%`} />
    );
  });
  return (
    <>
      <svg aria-hidden className={cn("pointer-events-none absolute inset-0 h-full w-full motion-safe:transition-opacity motion-safe:duration-200",
        selected ? "opacity-100" : "opacity-0", light?.color)}>
        <defs>
          <radialGradient id={`${id}-focus`}>
            <stop offset=".62" />
            <stop offset=".78" stopOpacity=".68" />
            <stop offset="1" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${id}-glow`}>
            <stop stopColor="currentColor" offset=".58" stopOpacity="0" />
            <stop stopColor="currentColor" offset=".73" stopOpacity=".14" />
            <stop stopColor="currentColor" offset="1" stopOpacity="0" />
          </radialGradient>
          <mask id={`${id}-veil`}>
            <rect width="100%" height="100%" fill="white" />
            {spots("focus")}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="#06091a" opacity=".48" mask={`url(#${id}-veil)`} />
        {spots("glow")}
      </svg>
      {points.map((p, i) => p.boxes.map(([l, t, r, b], j) => (
        <span key={i + "-" + j} aria-hidden data-region={active === i ? "active" : "idle"}
          className={cn("pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-current opacity-0 shadow-[0_1px_4px_#0009] motion-safe:transition-opacity", p.color,
            active == null && "[[data-insight-scope]:hover_&]:opacity-80")}
          style={{ left: (l + r) * 50 + "%", top: (t + b) * 50 + "%" }} />
      )))}
    </>
  );
}
