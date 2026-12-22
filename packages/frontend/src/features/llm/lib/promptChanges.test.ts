import { expect, it } from "vitest";
import { applyProposal } from "@/features/generate/components/conversationLocks";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import mergeCases from "../../../../../backend/tests/fixtures/mirrored/open_suggestion.json";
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
  expect(castChanges(["a", "b"], ["a", "c"])).toEqual([{ before: "b", after: "c" }]);
  expect(castChanges(["a", "b"], ["b"])).toEqual([{ before: "a", after: "" }]);
  expect(castChanges(["a"], ["a", "b"])).toEqual([{ before: "", after: "b" }]);
  expect(castChanges([], ["a"])).toEqual([{ before: "", after: "a" }]);
  expect(castChanges(["a", "b"], ["b", "a"])).toEqual([]);
});

it("gives a proposed cast's order when its changes are taken", () => {
  const cast = ["a", "b", "c", "d"];
  // Every cast an edit can make: each slot kept, swapped or emptied, then some added.
  for (let n = 0; n < 81; n++) for (const more of [[], ["x"], ["x", "y"]]) {
    const after = [...cast.flatMap((c, i) => [[c], ["new" + i], []][Math.floor(n / 3 ** i) % 3]), ...more];
    const changes = castChanges(cast, after).map(c => ({ ...c, field: "Characters" as const }));
    expect(applyProposal({ ...DEFAULT_FORM, characters: cast }, changes, []).characters).toEqual(after);
  }
});

it("leaves a character of the user's own in its place, whatever moved around it", () => {
  // ann swapped for xia, then bea for ann: only additions at the end can be said.
  const changes = castChanges(["ann", "bea"], ["xia", "ann"]).map(c => ({ ...c, field: "Characters" as const }));
  expect(applyProposal({ ...DEFAULT_FORM, characters: ["ann", "bea"] }, changes, []).characters).toEqual(["ann", "xia"]);
});

it.each(mergeCases)("takes a merged suggestion as the server means it: $draft", ({ draft, on, taken, edits, changes, result }) => {
  const weights = (text: string) => Object.fromEntries(promptTerms(text).map(t => [t.name, t.weight ?? 1]));
  expect(weights(applyChanges(draft, on))).toEqual(weights(taken));
  expect(weights(applyChanges(taken, edits))).toEqual(result);
  expect(weights(applyChanges(draft, changes))).toEqual(result);
});

it("sets only the occurrence named by its before weight", () => {
  const change = [{ before: "(fog:1.7)", after: "(fog:1.5)" }];
  expect(applyChanges("(fog:1.2), (fog:1.7)", change)).toBe("(fog:1.2), (fog:1.5)");
  expect(applyChanges("(fog:1.7), (fog:1.7)", change)).toBe("(fog:1.7), (fog:1.7)");
  expect(applyChanges("(fog:1.3), (fog:1.6)", change)).toBe("(fog:1.3), (fog:1.6)");
  // The only one there is the one meant, whatever its weight is by now.
  expect(applyChanges("(fog:1.2)", [{ before: "fog", after: "(fog:1.5)" }])).toBe("(fog:1.5)");
});
