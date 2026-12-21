import { describe, expect, it } from "vitest";
import { nudgeIntoView, scrolledAway } from "./viewportFit";

const box = (left: number, top: number, w: number, h: number) => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
});

describe("nudgeIntoView", () => {
  it("leaves a box that fits alone", () => {
    expect(nudgeIntoView(box(20, 20, 200, 200), 375, 812)).toEqual({ x: 0, y: 0 });
  });

  it("pulls a box past the left edge back in", () => {
    expect(nudgeIntoView(box(-248, 100, 256, 200), 375, 812).x).toBe(256);
  });

  it("pulls a box past the right edge back in", () => {
    expect(nudgeIntoView(box(200, 100, 256, 200), 375, 812).x).toBe(-89);
  });

  it("lifts a box that runs off the bottom", () => {
    expect(nudgeIntoView(box(20, 700, 180, 220), 375, 812).y).toBe(-116);
  });

  it("keeps the start edge when the box is wider than the viewport", () => {
    expect(nudgeIntoView(box(-40, 10, 400, 100), 375, 812).x).toBe(48);
  });

  it("keeps the top when the box is taller than the viewport", () => {
    expect(nudgeIntoView(box(10, 300, 100, 900), 375, 812).y).toBe(-292);
  });
});

describe("scrolledAway", () => {
  const scroller = { left: 0, top: 100, right: 300, bottom: 500 };
  it("is true only once nothing of the box can be seen", () => {
    expect(scrolledAway({ left: 10, top: 90, right: 90, bottom: 120 }, [scroller])).toBe(false);
    expect(scrolledAway({ left: 10, top: 60, right: 90, bottom: 100 }, [scroller])).toBe(true);
    expect(scrolledAway({ left: 10, top: 500, right: 90, bottom: 530 }, [scroller])).toBe(true);
  });
});
