import { expect, it } from "vitest";
import { shapesOf } from "./outlines";
import type { Region } from "./llmApi";

const HAT: Region = [0.1, 0.1, 0.3, 0.2];
const MUG: Region = [0.5, 0.6, 0.7, 0.8];
const got = (box: Region, mask: string | null = "data:mask") => ({ box, bounds: mask ? box : null, mask });

it("matches outlines by box, not by place in the list", () => {
  const shapes = shapesOf([HAT, MUG], { ready: true, outlines: [got(MUG, "data:mug"), got(HAT, "data:hat")] });
  expect(shapes.map((s) => s?.mask)).toEqual(["data:hat", "data:mug"]);
});

it("gives a soft window where there is no outline yet, none was found, or it was left out", () => {
  expect(shapesOf([HAT], undefined)).toEqual([null]);
  expect(shapesOf([HAT], { ready: false, outlines: [] })).toEqual([null]);
  expect(shapesOf([HAT, MUG], { ready: true, outlines: [got(HAT, null)] })).toEqual([null, null]);
});
