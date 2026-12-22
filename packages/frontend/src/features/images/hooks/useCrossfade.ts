import { useCallback, useEffect, useRef, useState } from "react";

// Must match the `duration-300` class on the crossfade layers that render
// this: a frame counts as on screen once its fade in has played, and the exit
// fade waits this long before the <img> nodes unmount.
export const CROSSFADE_MS = 300;

/** The fade's length: none where the layers cut (their `motion-safe`). */
const fadeMs = () => (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : CROSSFADE_MS);

/**
 * Two stacked layers that swap which one is "front" on every new `next`, so
 * each step (including a wrap back to an earlier frame) is a dissolve between
 * the previous frame and the next rather than a hard cut. A single <img>
 * whose src is swapped in place can't do this: only a fresh element (or a
 * genuinely new opacity target) retriggers a CSS transition.
 *
 * `front` is the layer to show at opacity-100; `null` means neither, both fade
 * to opacity-0. That happens only when `next` goes null, so the layers stay
 * mounted long enough to actually play the fade before they clear.
 *
 * A frame comes to the front once its thumbnail has loaded (the caller's
 * <img> reports it through `onLoad`), and `on` is the frame on screen: the
 * one before until the new one has faded in. Null: neither layer covers what
 * is under them.
 */
export function useCrossfade<T extends { thumb_url: string | null }>(next: T | null) {
  const src = next?.thumb_url ?? null;
  const [layers, setLayers] = useState<[string | null, string | null]>([null, null]);
  const [front, setFront] = useState<0 | 1 | null>(0);
  const [on, setOn] = useState<T | null>(null);
  const nextRef = useRef(next);
  nextRef.current = next;
  // The state above as of now, for the timers and load events.
  const now = useRef({
    src: null as string | null,
    layers: [null, null] as [string | null, string | null],
    loaded: [null, null] as [string | null, string | null],
    front: 0 as 0 | 1 | null,
    back: 1 as 0 | 1,
    /** Puts the frame fading in on screen, before its fade has ended. */
    settle: null as (() => void) | null,
    raf: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });

  const flip = useCallback(() => {
    const s = now.current;
    const frame = nextRef.current;
    cancelAnimationFrame(s.raf);
    // Paint the new frame into the hidden layer first, then flip which layer
    // is front on the next tick; flipping in the same update risks the
    // browser coalescing both style changes and skipping the transition.
    s.raf = requestAnimationFrame(() => {
      s.front = s.back;
      setFront(s.back);
      s.settle = () => {
        clearTimeout(s.timer);
        s.settle = null;
        setOn(frame);
      };
      s.timer = setTimeout(s.settle, fadeMs());
    });
  }, []);

  const onLoad = useCallback(
    (layer: 0 | 1, loaded: string) => {
      const s = now.current;
      if (s.layers[layer] !== loaded || s.loaded[layer] === loaded) return;
      s.loaded[layer] = loaded;
      if (layer === s.back && loaded === s.src) flip();
    },
    [flip],
  );

  useEffect(() => {
    const s = now.current;
    if (src === s.src) return;
    cancelAnimationFrame(s.raf);
    // The layer the last frame came from is about to change under it.
    s.settle?.();
    clearTimeout(s.timer);
    s.src = src;
    if (!src) {
      // Fade the visible layer out to opacity-0 rather than unmounting both
      // <img> layers in the same commit; removing the nodes immediately
      // skipped the opacity transition and hard-cut straight back.
      s.front = null;
      setFront(null);
      s.timer = setTimeout(() => {
        s.layers = [null, null];
        s.loaded = [null, null];
        setLayers(s.layers);
        setOn(null);
      }, fadeMs());
      return;
    }
    s.back = s.front === 0 ? 1 : 0;
    s.layers = s.back ? [s.layers[0], src] : [src, s.layers[1]];
    setLayers(s.layers);
    // Back to a frame the layer still holds: it won't load again.
    if (s.loaded[s.back] === src) flip();
  }, [src, flip]);

  useEffect(() => {
    const s = now.current;
    return () => {
      cancelAnimationFrame(s.raf);
      clearTimeout(s.timer);
    };
  }, []);

  return { layers, front, on, onLoad };
}
