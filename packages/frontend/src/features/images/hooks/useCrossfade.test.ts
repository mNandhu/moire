import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CROSSFADE_MS, useCrossfade } from "./useCrossfade";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const tick = (ms = 20) => act(() => void vi.advanceTimersByTime(ms));
const frame = (src: string | null) => (src ? { thumb_url: src } : null);

function fading(src: string | null) {
  const h = renderHook(({ src }) => useCrossfade(frame(src)), { initialProps: { src } });
  return {
    now: () => h.result.current,
    on: () => h.result.current.on?.thumb_url ?? null,
    to: (src: string | null) => h.rerender({ src }),
    load: (layer: 0 | 1, src: string) => act(() => h.result.current.onLoad(layer, src)),
  };
}

describe("useCrossfade", () => {
  it("loads each new frame in the back layer, then flips it to the front", () => {
    const f = fading(null);
    expect(f.now()).toMatchObject({ layers: [null, null], front: 0, on: null });

    f.to("a");
    expect(f.now().layers).toEqual([null, "a"]);
    tick(1000);
    expect(f.now().front).toBe(0);
    f.load(1, "a");
    tick();
    expect(f.now().front).toBe(1);

    f.to("b");
    expect(f.now().layers).toEqual(["b", "a"]);
    f.load(0, "b");
    tick();
    expect(f.now().front).toBe(0);
  });

  it("is on the frame before until the new one has faded in", () => {
    const f = fading("a");
    f.load(1, "a");
    tick();
    expect(f.on()).toBeNull();
    tick(CROSSFADE_MS);
    expect(f.on()).toBe("a");
    f.to("b");
    tick(1000);
    expect(f.on()).toBe("a");
    f.load(0, "b");
    tick(CROSSFADE_MS / 2);
    expect(f.on()).toBe("a");
    tick(CROSSFADE_MS);
    expect(f.on()).toBe("b");
  });

  it("a frame that never loads is passed over, and one still held needs no load", () => {
    const f = fading("a");
    f.load(1, "a");
    tick(CROSSFADE_MS + 20);
    f.to("broken");
    tick(1000);
    expect(f.now().front).toBe(1);
    f.to("b");
    // The broken one's layer: a load of it now would be stale.
    f.load(0, "broken");
    tick(1000);
    expect(f.now().front).toBe(1);
    f.load(0, "b");
    tick(CROSSFADE_MS + 20);
    expect(f.on()).toBe("b");
    // Back to a, which its layer still shows.
    f.to("a");
    tick(CROSSFADE_MS + 20);
    expect(f.now().front).toBe(1);
    expect(f.on()).toBe("a");
  });

  it("a step during the fade is off the frame that was fading out", () => {
    const f = fading("a");
    f.load(1, "a");
    tick(CROSSFADE_MS + 20);
    f.to("b");
    f.load(0, "b");
    tick(100);
    // c takes a's layer: b is what's left to see until c is in.
    f.to("c");
    expect(f.now().layers).toEqual(["b", "c"]);
    expect(f.on()).toBe("b");
  });

  it("fades both layers out, then clears them after the transition", () => {
    const f = fading("a");
    f.load(1, "a");
    tick(CROSSFADE_MS + 20);
    f.to(null);
    expect(f.now().front).toBeNull();
    expect(f.now().layers).toEqual([null, "a"]);
    expect(f.on()).toBe("a");
    tick(CROSSFADE_MS);
    expect(f.now().layers).toEqual([null, null]);
    expect(f.on()).toBeNull();
  });
});
