import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Scan } from "lucide-react";
import { formatTag } from "@/features/tags/lib/tags";
import { cn } from "@/lib/cn";
import type { Feedback, Region } from "../lib/llmApi";
import { imageFrame } from "../lib/regions";

type Point = { name: string; color: string; boxes: Region[] };

type Layout = (chip: (regions?: Region[]) => ReactNode) => ReactNode;

export function Locations({ fb, viewer = false, children }: { fb: Feedback; viewer?: boolean; children?: Layout }) {
  if (fb.outdated) return null;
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
  return points.length ? <Locator id={fb.image_id} points={points} viewer={viewer} layout={children} /> : children?.(() => null) ?? null;
}

function Locator({ id, points, viewer, layout }: { id: string; points: Point[]; viewer: boolean; layout?: Layout }) {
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
      className={cn("inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs [@media(pointer:coarse)]:min-h-10", p.color,
        active === i ? "border-current bg-white/10" : "border-line bg-raised/50")}
      onPointerEnter={e => { if (e.pointerType === "mouse") setHover(i); }}
      onPointerLeave={() => setHover(undefined)}
      onFocus={() => setHover(i)}
      onBlur={() => setHover(undefined)}
      onClick={() => { setPin(pin === i ? undefined : i); setHover(undefined); }}
      onKeyDown={e => { if (e.key === "Escape") { setPin(undefined); setHover(undefined); } }}>
      <Scan size={14} aria-hidden />{p.name}
    </button>
  );
  return (
    <div ref={controls} role="group" aria-label="In the image" className={layout ? undefined : "my-2 space-y-2 max-h-[38dvh] overflow-auto"}>
      {image?.parentElement && createPortal(
        <Marks image={image} points={points} active={active} onHover={setHover} />,
        image.parentElement,
      )}
      {viewer && image && <div className="relative mx-auto w-fit overflow-hidden rounded-lg lg:hidden">
        <img src={image.src} alt="" className="max-h-[26dvh] max-w-full" />
        <Highlights points={points} active={active} />
      </div>}
      {layout ? layout(regions => {
        const index = points.findIndex(p => p.boxes === regions);
        return index < 0 ? null : chip(points[index], index);
      }) : <div className="flex flex-wrap gap-1.5 p-0.5">{points.map(chip)}</div>}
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

function Highlights({ points, active }: Layers) {
  return points.map((p,i) => p.boxes.map(([l,t,r,b], j) => (
    <span key={i + "-" + j} aria-hidden data-region={active === i ? "active" : "idle"}
      className={cn("pointer-events-none absolute motion-safe:transition-opacity", p.color,
        active === i && p.boxes.length === 1 && "shadow-[0_0_0_100vmax_#06091855]",
        active === i ? "rounded-lg border-2 border-current bg-white/10"
          : "h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-current shadow-md",
        active != null && active !== i && "opacity-0")}
      style={active === i ? { left:l*100+"%", top:t*100+"%", width:(r-l)*100+"%", height:(b-t)*100+"%" }
        : { left:(l+r)*50+"%", top:(t+b)*50+"%" }} />
  )));
}
