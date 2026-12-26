import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Skeleton } from "@/components/ui/Skeleton";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { cn } from "@/lib/cn";
import { stepsState } from "@/lib/stepList";
import { contextState } from "@/lib/viewContext";
import { ShelfImage } from "@/features/discover/components/DiscoverSection";
import { ImageLink } from "@/features/images/components/ImageLink";
import { imageHref, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { nextStop, shapeOf } from "../../lib/modelPage";

/** How long each image leads the row before it moves on by itself, and how
 * long it waits after being moved by hand. */
const REST_MS = 5000, HELD_MS = 15000;
/** As tall as the screen has room for: the images are the page. */
const HEIGHT = "h-[26rem] sm:h-[clamp(26rem,64vh,42rem)]";

/** A model's best images, large and at their own shape, in a row that
 * moves one image at a time: by itself, by its arrows, a swipe or a sideways
 * scroll. It stays put under the pointer or the keyboard's focus. */
export function BestImages({ items, filters, context }: { items: FeedItem[] | undefined; filters: Filters; context: string }) {
  const location = useLocation();
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 4, right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);
  useEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (row.current) ro.observe(row.current);
    return () => ro.disconnect();
  }, [measure, items]);
  const heldUntil = useRef(0);
  const move = useCallback((by: 1 | -1, wrap = false) => {
    const el = row.current;
    if (!el) return;
    const start = el.getBoundingClientRect().left;
    const lefts = [...el.children].map((c) => c.getBoundingClientRect().left - start + el.scrollLeft);
    const to = nextStop(lefts, el.scrollLeft, el.scrollWidth - el.clientWidth, by);
    if (to != null || wrap) el.scrollTo({ left: to ?? 0, behavior: "smooth" });
  }, []);
  const byHand = useCallback((by: 1 | -1) => {
    heldUntil.current = Date.now() + HELD_MS;
    move(by);
  }, [move]);

  const many = !!items && items.length > 1;
  useEffect(() => {
    const el = row.current;
    if (!many || !el || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let seen = false;
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }, { threshold: 0.5 });
    io.observe(el);
    const timer = window.setInterval(() => {
      const box = el.parentElement!;
      if (seen && !document.hidden && Date.now() >= heldUntil.current && !box.matches(":hover, :focus-within")) move(1, true);
    }, REST_MS);
    const hold = () => { heldUntil.current = Date.now() + HELD_MS; };
    el.addEventListener("touchstart", hold, { passive: true });
    return () => { io.disconnect(); window.clearInterval(timer); el.removeEventListener("touchstart", hold); };
  }, [many, move]);

  // A sideways scroll is one image, however far its momentum would carry it.
  useEffect(() => {
    const el = row.current;
    if (!many || !el) return;
    let last = 0, moved = 0;
    const onWheel = (e: WheelEvent) => {
      const by = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      if (!by || (!e.shiftKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY))) return;
      e.preventDefault();
      const now = Date.now(), fresh = now - last > 120;
      last = now;
      if (!fresh && now - moved < 600) return;
      moved = now;
      byHand(by > 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [many, byHand]);

  if (!items) return <Skeleton className={cn("w-full rounded-xl", HEIGHT)} />;
  if (!items.length) return null;
  const state = { ...withBackgroundLocation(location), ...stepsState({ name: `best:${context}`, items }), ...contextState(context) };
  return (
    <section aria-label="Best images" className="relative min-w-0 max-w-full">
      <div ref={row} onScroll={measure} className="flex snap-x snap-mandatory gap-2 overflow-x-auto rounded-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((img) => (
          <ImageLink key={img._id} to={imageHref(img._id, filters)} state={state} aria-label={img.path} style={{ aspectRatio: shapeOf(img) }}
            className={cn("group relative block max-w-[calc(100vw-2rem)] shrink-0 snap-start snap-always overflow-hidden rounded-xl bg-surface outline-none ring-inset ring-brand-400 focus-visible:ring-2", HEIGHT)}>
            {img.thumb_url && <ShelfImage src={img.thumb_url} blurhash={img.blurhash} />}
          </ImageLink>
        ))}
      </div>
      {more.left && <Arrow label="Previous image" className="left-2" onClick={() => byHand(-1)}><ChevronLeft size={24} /></Arrow>}
      {more.right && <Arrow label="Next image" className="right-2" onClick={() => byHand(1)}><ChevronRight size={24} /></Arrow>}
    </section>
  );
}

function Arrow({ label, className, onClick, children }: { label: string; className: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className={cn("absolute top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white backdrop-blur hover:bg-black/70 [@media(hover:none)]:hidden", className)}>
      {children}
    </button>
  );
}
