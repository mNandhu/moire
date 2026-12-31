import { expect, it } from "vitest";
import { bestGrid, sharedRatio } from "./layout";

it("puts tall images in a row on a wide stage, and one above the other on a tall one", () => {
  expect(bestGrid(2, { width: 1000, height: 600 }, 2 / 3, 10)).toEqual({ cols: 2, width: 400, height: 600 });
  expect(bestGrid(2, { width: 390, height: 700 }, 3 / 2, 10).cols).toBe(1);
  expect(bestGrid(6, { width: 1000, height: 900 }, 2 / 3, 10).cols).toBe(3);
});

it("has a size to give before the stage does", () => {
  expect(bestGrid(3, { width: 0, height: 0 }, 1, 10)).toEqual({ cols: 1, width: 0, height: 0 });
});

it("frames images of one shape as they are, tall and wide ones in a square", () => {
  expect(sharedRatio([{ width: 832, height: 1216 }, null, { width: 1664, height: 2432 }])).toBeCloseTo(832 / 1216);
  expect(sharedRatio([{ width: 832, height: 1216 }, { width: 1216, height: 832 }])).toBe(1);
  expect(sharedRatio([undefined])).toBe(1);
});
