import { expect, it } from "vitest";
import { DEFAULT_FORM } from "./generateForm";
import { partsText, TAKE_PARTS, takeParts } from "./takeRecipe";

const recipe = {
  ...DEFAULT_FORM, prompt: "sky", workflow: "w", checkpoint: "a.safetensors", width: 832, height: 1216,
  sampling: { steps: 30 }, count: 9, perRequest: 9, name: "Theirs",
};
const form = { ...DEFAULT_FORM, prompt: "clouds", count: 2, perRequest: 1, name: "Mine" };
const seed = { mode: "fixed" as const, value: 42 };

it("takes settings and seed, keeping the draft's prompt", () => {
  expect(takeParts({ ...recipe, seed }, form, ["checkpoint", "sampling", "size", "seed"])).toEqual({
    ...form, workflow: "w", checkpoint: "a.safetensors", width: 832, height: 1216, sampling: { steps: 30 }, seed,
  });
});

it("takes the seed alone", () => {
  expect(takeParts({ ...recipe, seed }, form, ["seed"])).toEqual({ ...form, seed });
});

it("takes the prompt without the characters, settings or seed", () => {
  const mine = { ...form, checkpoint: "b.safetensors", characters: ["fern"], seed };
  expect(takeParts({ ...recipe, characters: ["eula"] }, mine, ["prompt"])).toEqual({ ...mine, prompt: "sky", name: null });
});

it("takes any mix, the rest of the draft kept", () => {
  const mine = { ...form, loras: [{ name: "mine", strength: 1, preset: null }] };
  expect(takeParts({ ...recipe, characters: ["eula"] }, mine, ["characters", "checkpoint", "size"]))
    .toEqual({ ...mine, characters: ["eula"], workflow: "w", checkpoint: "a.safetensors", width: 832, height: 1216, name: null });
});

it("takes everything but the draft's count and batch size", () => {
  expect(takeParts({ ...recipe, seed }, form, TAKE_PARTS)).toEqual({ ...recipe, seed, count: 2, perRequest: 1, name: null });
});

it("gives the draft's characters and LoRAs a layer when the taken prompt has none", () => {
  const loras = [{ name: "mine", strength: 1, preset: null }];
  const next = takeParts({ ...recipe, blocks: [{ kind: "prompt" }] }, { ...form, characters: ["fern"], loras }, ["prompt"]);
  expect(next.blocks).toEqual([{ kind: "character" }, { kind: "prompt" }, { kind: "style" }]);
});

it("says what was taken", () => {
  expect(partsText(["seed"])).toBe("seed");
  expect(partsText(["prompt", "size", "seed"])).toBe("prompt, size and seed");
  expect(partsText(["checkpoint", "sampling", "size", "seed"])).toBe("settings and seed");
  expect(partsText(TAKE_PARTS)).toBe("prompt, settings and seed");
});

it("takes the style with the prompt whose prefix its words are", () => {
  const theirs = { ...recipe, style: "b" }, mine = { ...form, style: "a" };
  expect(takeParts(theirs, mine, TAKE_PARTS).style).toBe("b");
  expect(takeParts(recipe, mine, ["prompt"]).style).toBeUndefined();
  expect(takeParts(theirs, mine, ["loras", "checkpoint"]).style).toBe("a");
});
