import { expect, it } from "vitest";
import { applyChanges, castChanges, editContext } from "./promptChanges";

it("preserves weights and untouched syntax across successive edits", () => {
  const first = applyChanges("1girl, (red dress:1.25), daytime, <lora:style:1>", [
    { before: "red_dress", after: "blue_dress" },
    { before: "daytime", after: "" },
    { before: "", after: "sunset" },
  ]);
  expect(first).toBe("1girl, (blue dress:1.25), <lora:style:1>, sunset");
  expect(applyChanges(first, [{ before: "sunset", after: "night" }])).toBe(
    "1girl, (blue dress:1.25), <lora:style:1>, night",
  );
});

it("keeps scheduled edits and active outfit context separate from editable tags", () => {
  const ctx = editContext("forest, [day:night:0.5]", [
    { key: "c", label: "Cast", tags: [{ tag: "hat" }, { tag: "dress", dropped: true }] },
  ]);
  expect(ctx.tags).toEqual(["forest"]);
  expect(ctx.layers).toBe("Cast: hat");
});

it("reads a proposed cast as swaps, removals and additions", () => {
  expect(castChanges(["a", "b"], ["a", "c"])).toEqual([{ slot: 1, before: "b", after: "c" }]);
  expect(castChanges(["a", "b"], ["b"])).toEqual([{ slot: 0, before: "a", after: "" }]);
  expect(castChanges(["a"], ["a", "b"])).toEqual([{ before: "", after: "b" }]);
  expect(castChanges([], ["a"])).toEqual([{ before: "", after: "a" }]);
  expect(castChanges(["a", "b"], ["b", "a"])).toEqual([]);
});
