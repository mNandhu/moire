import { expect, it } from "vitest";
import { restore, startOf } from "./generateDraft";
import { DEFAULT_FORM } from "./generateForm";
import { startSize } from "./startImage";

it("takes an image's shape, at no more than a megapixel", () => {
  expect(startSize(832, 1216)).toEqual({ width: 832, height: 1216 });
  expect(startSize(1664, 2432)).toEqual({ width: 848, height: 1240 });
  expect(startSize(null, 100)).toBeUndefined();
});

it("keeps the starting image in the draft, and reads a batch's", () => {
  const start = { image: "L:a.png", denoise: 0.4 };
  expect(restore({ ...DEFAULT_FORM, start }).start).toEqual(start);
  expect(startOf({ of: "L:a.png", denoise: 0.4, scale: 1.5 })).toEqual(start);
  expect(startOf({ of: "L:a.png", denoise: 7 })).toBeNull();
});
