import { describe, expect, it } from "vitest";
import { stepsAround } from "./steps";

const items = Array.from({ length: 200 }, (_, i) => ({ _id: `l:${i}`, width: 1, height: 1, thumb_url: null, tags: ["a"] }));

describe("stepsAround", () => {
  it("takes the images around the one compared, and only what a step needs", () => {
    const list = stepsAround(items, "l:100")!;
    expect(list.items).toHaveLength(121);
    expect(list.items[60]).toEqual({ _id: "l:100", width: 1, height: 1, thumb_url: null });
  });

  it("stops at the ends, and is nothing for an image not in the list", () => {
    expect(stepsAround(items, "l:2")!.items[0]._id).toBe("l:0");
    expect(stepsAround(items, "l:nope")).toBeUndefined();
  });
});
