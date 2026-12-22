import { type ButtonHTMLAttributes, type CSSProperties, type DOMAttributes, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useHotkeys } from "@/hooks/useHotkeys";
import { IMAGE } from "@/lib/shortcuts";
import { formatTag } from "@/features/tags/lib/tags";
import { cn } from "@/lib/cn";
import type { Feedback, Region } from "../lib/llmApi";
import { type Shape, shapesOf, useOutlines } from "../lib/outlines";
import { imageFrame, softWindow } from "../lib/regions";

type Point = { name: string; color: string; tint: Tint; boxes: Region[] };
type Tint = { on: string; off: string };

const SKY = { color: "text-sky-300", tint: { on: "bg-sky-400/25", off: "bg-sky-400/10" } };
const EMERALD = { color: "text-emerald-300", tint: { on: "bg-emerald-400/25", off: "bg-emerald-400/10" } };
const ROSE = { color: "text-rose-300", tint: { on: "bg-rose-400/25", off: "bg-rose-400/10" } };

/** The small tag that shows where a finding is, for a line of text; null
 * when it has no place. */
type Chip = (regions?: Region[]) => ReactNode;
/** The same for a finding with a row of its own: the whole `row` points at
 * it, and the `button` inside is its name (its click is the row's). */
type Spot = { active: boolean; color: string; tint: Tint; row: DOMAttributes<HTMLElement>; button: ButtonHTMLAttributes<HTMLButtonElement> };
export type SpotOf = (regions?: Region[]) => Spot | null;
type Layout = (chip: Chip, spot: SpotOf) => ReactNode;

export function Locations({ fb, viewer = false, preview = viewer, children }: { fb: Feedback; viewer?: boolean; preview?: boolean; children: Layout }) {
  // An outdated check may be of another picture: nothing to point at.
  if (fb.outdated) return children(() => null, () => null);
  const points: Point[] = [];
  for (const m of fb.missed) {
    if (m.verdict !== "absent" && m.regions?.length) points.push({
      name: formatTag(m.tag), boxes: m.regions,
      ...(m.verdict === "partial" ? SKY : EMERALD),
    });
  }
  for (const u of fb.unwanted) {
    if (u.regions?.length) points.push({ name: u.what, boxes: u.regions, ...ROSE });
  }
  return points.length ? <Locator id={fb.image_id} at={fb.at} points={points} viewer={viewer} preview={preview} layout={children} /> : children(() => null, () => null);
}

function Locator({ id, at, points, viewer, preview, layout }: { id: string; at: number; points: Point[]; viewer: boolean; preview: boolean; layout: Layout }) {
  const controls = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<HTMLImageElement>();
  const [hover, setHover] = useState<number>();
  const [pin, setPin] = useState<number>();
  useHotkeys([{ ...IMAGE.back, run: e => {
    e.preventDefault();
    e.stopPropagation();
    setPin(undefined);
    setHover(undefined);
  } }], { enabled: pin != null, overlay: viewer ? "ignore" : "bail", capture: true, fields: true, skipHandled: true });
  const active = hover ?? pin;
  // Asked for as the pointer nears this picture or its chips; in the image
  // view once it has stayed open a moment (not while stepping past).
  const [near, setNear] = useState(false);
  const outlines = useOutlines(id, at, near || active != null);
  useEffect(() => {
    const look = () => setNear(true);
    const timer = preview ? setTimeout(look, 400) : undefined;
    image?.addEventListener("pointerenter", look);
    return () => { clearTimeout(timer); image?.removeEventListener("pointerenter", look); };
  }, [image, preview]);
  const layers = { points, active, shapes: points.map(p => shapesOf(p.boxes, outlines)) };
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
  const spot = (p: Point, i: number): Spot => ({
    active: active === i, color: p.color, tint: p.tint,
    row: {
      onPointerEnter: e => { if (e.pointerType === "mouse") setHover(i); },
      onPointerLeave: () => setHover(undefined),
      onClick: () => { setPin(pin === i ? undefined : i); setHover(undefined); },
    },
    button: {
      type: "button", "aria-pressed": pin === i, "aria-label": `Locate ${p.name}`,
      onFocus: () => setHover(i),
      onBlur: () => setHover(undefined),
    },
  });
  const chip = (p: Point, i: number) => {
    const { row, button, tint } = spot(p, i);
    return (
      <button key={i} {...row} {...button}
        className={cn("inline-flex min-h-5 max-w-full items-center rounded px-1.5 text-xs transition-colors [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:px-2.5",
          p.color, active === i ? tint.on : tint.off)}>
        <span className="truncate">{p.name}</span>
      </button>
    );
  };
  const found = <T,>(regions: Region[] | undefined, make: (p: Point, i: number) => T) => {
    const index = points.findIndex(p => p.boxes === regions);
    return index < 0 ? null : make(points[index], index);
  };
  return (
    <div ref={controls} role="group" aria-label="In the image" onPointerEnter={() => setNear(true)}>
      {image?.parentElement && createPortal(
        <Marks image={image} {...layers} onHover={setHover} />,
        image.parentElement,
      )}
      {preview && image && <div className="relative mx-auto mb-3 w-fit overflow-hidden rounded-lg lg:hidden">
        <img src={image.src} alt="" className="max-h-[26dvh] max-w-full" />
        <Highlights {...layers} aspect={image.naturalWidth / image.naturalHeight || 1} />
      </div>}
      {layout(regions => found(regions, chip), regions => found(regions, spot))}
    </div>
  );
}

type Layers = { points: Point[]; active?: number; shapes: Shape[][] };

function Marks({ image, points, active, shapes, onHover }: Layers & {
  image: HTMLImageElement; onHover: (i?: number) => void;
}) {
  const [frame, setFrame] = useState<ReturnType<typeof imageFrame>>();
  useLayoutEffect(() => {
    const measure = () => {
      // Not clientWidth: it rounds, and the veil would miss a hairline.
      const { width, height, objectFit } = getComputedStyle(image);
      setFrame(image.complete && image.naturalWidth
        ? imageFrame(parseFloat(width), parseFloat(height), image.naturalWidth, image.naturalHeight, objectFit === "cover")
        : undefined);
    };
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
    <div className="absolute overflow-hidden" style={frame}>
      <Highlights points={points} active={active} shapes={shapes} aspect={frame.width / frame.height} />
    </div>
  </div>;
}

type Light = { key: string; boxes: Region[]; shapes: Shape[] };

/** The finding pointed at, lifted off the picture, and a quiet dot on every
 * place while none is. */
function Highlights({ points, active, shapes, aspect }: Layers & { aspect: number }) {
  // Another key when the outline arrives: it fades in over the soft window.
  const light: Light | undefined = active == null ? undefined
    : { key: `${active}:${shapes[active].map(s => (s ? 1 : 0))}`, boxes: points[active].boxes, shapes: shapes[active] };
  // The one lit now or last, after the one it took over from, still fading.
  const [lit, setLit] = useState<Light[]>([]);
  if (light && lit[lit.length - 1]?.key !== light.key) {
    setLit([...lit.filter(l => l.key !== light.key).slice(-1), light]);
  }
  return (
    <>
      {lit.map(l => <CutOut key={l.key} on={l.key === light?.key} boxes={l.boxes} shapes={l.shapes} aspect={aspect} />)}
      {points.map((p, i) => p.boxes.map(([l, t, r, b], j) => (
        <span key={i + "-" + j} aria-hidden data-region={active === i ? "active" : "idle"}
          className={cn("pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-current opacity-0 shadow-[0_1px_4px_#0009] motion-safe:transition-opacity", p.color,
            active == null && "[[data-insight-scope]:hover_&]:opacity-80")}
          style={{ left: (l + r) * 50 + "%", top: (t + b) * 50 + "%" }} />
      )))}
    </>
  );
}

const pct = (v: number) => v * 100 + "%";

/** A veil over the picture with the shapes left out of it, and a white rim
 * and glow around the real outlines. All of it is drawn outside the shapes:
 * inside them is the picture itself. No viewBox, so lengths are pixels and
 * the rim is as wide on every side whatever the picture's shape. */
function CutOut({ on, boxes, shapes, aspect }: { on: boolean; boxes: Region[]; shapes: Shape[]; aspect: number }) {
  const id = useId();
  const area = { filterUnits: "userSpaceOnUse", x: 0, y: 0, width: "100%", height: "100%", colorInterpolationFilters: "sRGB" } as const;
  const outlines = shapes.map((s, i) => s && (
    <image key={i} href={s.mask} preserveAspectRatio="none" x={pct(s.bounds[0])} y={pct(s.bounds[1])}
      width={pct(s.bounds[2] - s.bounds[0])} height={pct(s.bounds[3] - s.bounds[1])} />
  ));
  return (
    <svg aria-hidden data-lift={shapes.every(Boolean) ? "outline" : shapes.some(Boolean) ? "mixed" : "window"}
      className={cn("pointer-events-none absolute inset-0 h-full w-full will-change-[opacity] motion-safe:transition-[opacity,visibility] motion-safe:duration-[280ms] motion-safe:ease-out",
        on ? "[@starting-style]:opacity-0" : "invisible opacity-0")}>
      <defs>
        <filter id={id + "veil"} {...area}>
          <feFlood floodOpacity=".55" />
          <feComposite operator="out" in2="SourceAlpha" />
        </filter>
        <filter id={id + "rim"} {...area}>
          <feGaussianBlur in="SourceAlpha" stdDeviation="7" result="wide" />
          <feGaussianBlur in="SourceAlpha" stdDeviation="1" result="near" />
          <feFlood floodColor="#fff" result="white" />
          <feComposite in="white" in2="wide" operator="in" result="lit" />
          <feComponentTransfer in="lit" result="glow"><feFuncA type="linear" slope=".9" /></feComponentTransfer>
          <feComposite in="white" in2="near" operator="in" result="edge" />
          <feComponentTransfer in="edge" result="rim"><feFuncA type="linear" slope="2.2" /></feComponentTransfer>
          <feMerge result="both"><feMergeNode in="glow" /><feMergeNode in="rim" /></feMerge>
          <feComposite in="both" in2="SourceAlpha" operator="out" />
        </filter>
        <filter id={id + "soft"}><feGaussianBlur stdDeviation=".7" /></filter>
      </defs>
      <g filter={`url(#${id}veil)`}>
        {outlines}
        {shapes.map((s, i) => {
          if (s) return null;
          const [l, t, r, b] = softWindow(boxes[i], aspect);
          // Rounded, never round: a small one on a phone would be a circle.
          const rx = `min(12px, ${pct(Math.min(r - l, (b - t) / aspect) * 0.3)})`;
          return <rect key={i} filter={`url(#${id}soft)`} x={pct(l)} y={pct(t)} width={pct(r - l)} height={pct(b - t)} style={{ rx } as CSSProperties} />;
        })}
      </g>
      <g filter={`url(#${id}rim)`}>{outlines}</g>
    </svg>
  );
}
