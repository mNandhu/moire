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

it("sets the weight a change carries", () => {
  // An addition, a reweight, back to 1, and a name with a qualifier.
  expect(applyChanges("(rain:1.2), dusk", [
    { before: "(rain:1.2)", after: "rain" },
    { before: "dusk", after: "(dusk:0.9)" },
    { before: "", after: "(neon_lights:1.1)" },
    { before: "", after: "(rose_\\(flower\\):1.3)" },
  ])).toBe("rain, (dusk:0.9), (neon lights:1.1), (rose \\(flower\\):1.3)");
  // Out of a group, whose weight would come on top.
  expect(applyChanges("(rain, dusk:1.2), fog", [{ before: "(rain:1.2)", after: "(rain:1.1)" }]))
    .toBe("(dusk:1.2), fog, (rain:1.1)");
  // A bare qualifier is a name, not a weight.
  expect(applyChanges("dusk", [{ before: "", after: "rose_(flower)" }])).toBe("dusk, rose \\(flower\\)");
  expect(applyChanges("dusk", [{ before: "", after: "(:3:1.1)" }])).toBe("dusk, (:3:1.1)");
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

it("sets only the occurrence named by its before weight", () => {
  const change = [{ before: "(fog:1.7)", after: "(fog:1.5)" }];
  expect(applyChanges("(fog:1.2), (fog:1.7)", change)).toBe("(fog:1.2), (fog:1.5)");
  expect(applyChanges("(fog:1.7), (fog:1.7)", change)).toBe("(fog:1.7), (fog:1.7)");
  expect(applyChanges("(fog:1.3), (fog:1.6)", change)).toBe("(fog:1.3), (fog:1.6)");
  // The only one there is the one meant, whatever its weight is by now.
  expect(applyChanges("(fog:1.2)", [{ before: "fog", after: "(fog:1.5)" }])).toBe("(fog:1.5)");
});
