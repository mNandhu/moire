import { useRef, type TouchEvent } from "react";

const FAR = 50;
/** Sideways by this much more than up or down. */
const RATIO = 1.5;

/** A sideways swipe with one finger, on the element given these handlers.
 * `from`: whether one may start there; a second finger (a pinch) ends it. */
export function useSwipe(onLeft: () => void, onRight: () => void, from: (e: TouchEvent<HTMLElement>) => boolean = () => true) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (e: TouchEvent<HTMLElement>) => {
      const { clientX: x, clientY: y } = e.touches[0] ?? {};
      start.current = e.touches.length === 1 && from(e) ? { x, y } : null;
    },
    onTouchCancel: () => { start.current = null; },
    onTouchEnd: (e: TouchEvent<HTMLElement>) => {
      const at = start.current, end = e.changedTouches[0];
      start.current = null;
      if (!at || !end || e.touches.length) return;
      const dx = end.clientX - at.x;
      if (Math.abs(dx) < FAR || Math.abs(dx) < RATIO * Math.abs(end.clientY - at.y)) return;
      (dx < 0 ? onLeft : onRight)();
    },
  };
}
