import { expect, it } from "vitest";
import { applyProposal, misfits } from "@/features/generate/components/conversationLocks";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import mergeCases from "../../../../../backend/tests/fixtures/mirrored/open_suggestion.json";
import { applyChanges, castChanges, editContext, weightChange } from "./promptChanges";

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

it("says which of a character's tags are the outfit, and its name", () => {
  const miko = { key: "m", label: "Miko: SF", tags: [{ tag: "miko", self: true }, { tag: "ahoge" }, { tag: "dress", worn: true }, { tag: "hat", worn: true, dropped: true }] };
  expect(editContext("", [{ ...miko, outfit: "Summer: day" }]).layers).toBe("Miko SF: miko, ahoge\nMiko SF outfit (Summer day): dress");
  expect(editContext("", [{ ...miko, tags: miko.tags.slice(0, 2) }]).layers).toBe("Miko SF: miko, ahoge");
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

it("weighs a tag of a group where it is, the rest as it was", () => {
  const group = "rose \\(flower\\), (rain, fog:1.2), hat";
  // The text test_llm_weights.py takes on to the graph and the trial.
  const up = applyChanges(group, [{ before: "(fog:1.2)", after: "(fog:1.3)" }]);
  expect(up).toBe("rose \\(flower\\), (rain, (fog:1.3):1.2), hat");
  const weights = (text: string) => promptTerms(text).map(t => [t.name, t.weight ?? 1]);
  expect(weights(up)).toEqual([["rose_(flower)", 1], ["rain", 1.2], ["fog", 1.3], ["hat", 1]]);
  // At 1 it is written out: the group's weight would count for it.
  const reset = applyChanges(up, [{ before: "(fog:1.3)", after: "fog" }]);
  expect(reset).toBe("rose \\(flower\\), (rain, (fog:1):1.2), hat");
  expect(weights(reset)[2]).toEqual(["fog", 1]);
  expect(applyChanges(reset, [{ before: "fog", after: "(fog:1.1)" }])).toBe("rose \\(flower\\), (rain, (fog:1.1):1.2), hat");
  expect(applyChanges("(rain, rose \\(flower\\):1.2)", [{ before: "(rose_\\(flower\\):1.2)", after: "(rose_\\(flower\\):1.1)" }]))
    .toBe("(rain, (rose \\(flower\\):1.1):1.2)");
});

it("says a change of a weight alone as one", () => {
  expect(weightChange({ before: "fog", after: "(fog:1.1)" })).toBe("fog 1.0 → 1.1");
  expect(weightChange({ before: "(fog:1.25)", after: "fog" })).toBe("fog 1.25 → 1.0");
  expect(weightChange({ before: "(rose_\\(flower\\):1.2)", after: "(rose_\\(flower\\):1.3)" })).toBe("rose_(flower) 1.2 → 1.3");
  for (const [before, after] of [["", "(fog:1.1)"], ["(fog:1.1)", ""], ["fog", "mist"], ["(fog:1.1)", "(mist:1.1)"]])
    expect(weightChange({ before, after })).toBeUndefined();
});

it("sets only the occurrence named by its before weight", () => {
  const change = [{ before: "(fog:1.7)", after: "(fog:1.5)" }];
  expect(applyChanges("(fog:1.2), (fog:1.7)", change)).toBe("(fog:1.2), (fog:1.5)");
  expect(applyChanges("(fog:1.7), (fog:1.7)", change)).toBe("(fog:1.7), (fog:1.7)");
  expect(applyChanges("(fog:1.3), (fog:1.6)", change)).toBe("(fog:1.3), (fog:1.6)");
  // The only one there is the one meant, whatever its weight is by now.
  expect(applyChanges("(fog:1.2)", [{ before: "fog", after: "(fog:1.5)" }])).toBe("(fog:1.5)");
});

it("sets how often a tag is there, where the first one is", () => {
  const set = (text: string, before: string, after: string) => applyChanges(text, [{ before, after }]);
  expect(set("fog, rain, fog", "fog, fog", "fog")).toBe("fog, rain");
  expect(set("1girl, fog, rain", "fog", "fog, (fog:1.2)")).toBe("1girl, fog, (fog:1.2), rain");
  expect(set("(fog:1.2), rain, (fog:1.2)", "(fog:1.2), (fog:1.2)", "(fog:1.2), (fog:1.5)")).toBe("(fog:1.2), (fog:1.5), rain");
  expect(set("rain", "fog, fog", "fog")).toBe("rain");
  expect(applyChanges("rain", [{ before: "", after: "fog" }, { before: "", after: "fog" }])).toBe("rain, fog, fog");
});

it("removes free text a change names whole", () => {
  // As the server names it: with its spaces.
  const change = { before: "The wind is blowing through the trees.", after: "" };
  expect(applyChanges("rain, The wind is blowing through the trees.", [change])).toBe("rain");
  const form = { ...DEFAULT_FORM, prompt: "rain, The wind is blowing through the trees." };
  expect(misfits([{ ...change, field: "Prompt" }], [], form, form)).toEqual([null]);
});

it("tells two characters of one name apart by their tags", () => {
  const layer = (tag: string) => ({ key: tag, label: "Rin", tags: [{ tag, self: true }, { tag: "coat", worn: true }] });
  expect(editContext("", [layer("rin_a"), layer("rin_b")]).layers).toBe("Rin (rin_a): rin_a\nRin (rin_a) outfit: coat\nRin (rin_b): rin_b\nRin (rin_b) outfit: coat");
});
