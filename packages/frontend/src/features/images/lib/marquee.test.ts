import { describe, expect, it } from "vitest";
import {
  AUTOSCROLL_MAX_STEP,
  autoscrollStep,
  marqueeSelection,
  passedThreshold,
  rectFrom,
  sameIds,
  tilesInRect,
} from "./marquee";

const tile = (id: string, x: number, y: number, w = 100, h = 100) => ({
  item: { _id: id },
  x,
  y,
  w,
  h,
});

describe("marquee", () => {
  it("normalizes a rectangle dragged in any direction", () => {
    expect(rectFrom({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  });

  it("treats a small wobble as a click", () => {
    expect(passedThreshold({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(false);
    expect(passedThreshold({ x: 0, y: 0 }, { x: 6, y: 8 })).toBe(true);
  });

  it("hits the tiles the rectangle overlaps, including offscreen ones, in tile order", () => {
    const tiles = [tile("a", 0, 0), tile("b", 110, 0), tile("c", 0, 110), tile("d", 110, 2000)];
    expect(tilesInRect(tiles, rectFrom({ x: 50, y: 50 }, { x: 150, y: 150 }))).toEqual(["a", "b", "c"]);
    expect(tilesInRect(tiles, rectFrom({ x: 150, y: 1900 }, { x: 160, y: 2010 }))).toEqual(["d"]);
  });

  it("does not count a rectangle that only touches a tile's edge, or sits in the gap", () => {
    const tiles = [tile("a", 0, 0), tile("b", 110, 0)];
    expect(tilesInRect(tiles, rectFrom({ x: 100, y: 10 }, { x: 110, y: 50 }))).toEqual([]);
  });

  it("adds to or removes from the selection held when the drag began", () => {
    const base = new Set(["a", "x"]);
    expect([...marqueeSelection(base, ["a", "b"], "add")].sort()).toEqual(["a", "b", "x"]);
    expect([...marqueeSelection(base, ["a", "b"], "remove")]).toEqual(["x"]);
    expect([...base].sort()).toEqual(["a", "x"]);
  });

  it("autoscrolls only in the edge bands, faster toward the edge", () => {
    expect(autoscrollStep(500, 0, 1000)).toBe(0);
    expect(autoscrollStep(40, 0, 1000)).toBeLessThan(0);
    expect(autoscrollStep(990, 0, 1000)).toBeGreaterThan(0);
    expect(autoscrollStep(1200, 0, 1000)).toBe(AUTOSCROLL_MAX_STEP);
    expect(autoscrollStep(-50, 0, 1000)).toBe(-AUTOSCROLL_MAX_STEP);
    expect(Math.abs(autoscrollStep(10, 0, 1000))).toBeGreaterThan(Math.abs(autoscrollStep(40, 0, 1000)));
  });

  it("compares hit lists", () => {
    expect(sameIds(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameIds(["a"], ["a", "b"])).toBe(false);
  });
});
