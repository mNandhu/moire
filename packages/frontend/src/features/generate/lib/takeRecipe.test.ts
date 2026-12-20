import { expect, it } from "vitest";
import { DEFAULT_FORM } from "./generateForm";
import { takeRecipe } from "./takeRecipe";

const recipe = {
  ...DEFAULT_FORM, prompt: "sky", workflow: "w", checkpoint: "a.safetensors", width: 832, height: 1216,
  sampling: { steps: 30 }, count: 9, perRequest: 9, name: "Theirs",
};
const form = { ...DEFAULT_FORM, prompt: "clouds", count: 2, perRequest: 1, name: "Mine" };
const seed = { mode: "fixed" as const, value: 42 };

it("takes settings and seed, keeping the draft's prompt", () => {
  expect(takeRecipe(recipe, seed, form, false)).toEqual({
    ...form, workflow: "w", checkpoint: "a.safetensors", width: 832, height: 1216, sampling: { steps: 30 }, seed,
  });
});

it("takes the prompt too when asked, keeping the draft's count and batch size", () => {
  expect(takeRecipe(recipe, seed, form, true)).toEqual({ ...recipe, seed, count: 2, perRequest: 1, name: null });
});
