import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recipeKey, type CharacterLora, type Recipe, type RecipePatch } from "./generate";
import { flushStrength, saveRecipe, STRENGTH_SAVE_MS, stepStrength } from "./recipeSaves";

const sent = vi.hoisted(() => [] as { patch: unknown; answer: (r: unknown) => void; fail: (e: Error) => void }[]);
vi.mock("./generate", async (orig) => ({
  ...(await orig<object>()),
  putRecipe: (_tag: string, patch: RecipePatch) =>
    new Promise((answer, fail) => sent.push({ patch, answer, fail })),
}));

let n = 0;
let tag: string;
let qc: QueryClient;
const row = (stem: "a" | "b", strength = 1) => ({ stem, strength, bases: [`base ${stem}`] }) as unknown as CharacterLora;
const recipe = (strength: number, more: object = {}) =>
  ({ tag, lora: row("a", strength), loras: [row("a", strength), row("b", 1)], ...more }) as unknown as Recipe;
const save = (stem: "a" | "b", strength: number) => ({ loras: { [`base ${stem}`]: { lora: stem, strength } } });
const shown = () => qc.getQueryData<Recipe>(recipeKey(tag))!;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  tag = `who${n++}`;
  qc = new QueryClient();
  qc.setQueryData(recipeKey(tag), recipe(0.7));
});
afterEach(() => vi.useRealTimers());

it("shows a run of steps at once and saves it once", async () => {
  stepStrength(qc, tag, 0.75, row("a"));
  stepStrength(qc, tag, 0.8, row("a"));
  expect(shown().lora!.strength).toBe(0.8);
  await tick(STRENGTH_SAVE_MS);
  expect(sent.map((s) => s.patch)).toEqual([save("a", 0.8)]);
  flushStrength(qc, tag);
  expect(sent).toHaveLength(1);
});

it("keeps the newest strength while an older save answers, and saves in order", async () => {
  stepStrength(qc, tag, 0.75, row("a"));
  await tick(STRENGTH_SAVE_MS);
  stepStrength(qc, tag, 0.8, row("a"));
  await tick(STRENGTH_SAVE_MS);
  expect(sent).toHaveLength(1); // the second waits for the first
  sent[0].answer(recipe(0.75));
  await tick();
  expect(shown().lora!.strength).toBe(0.8);
  expect(sent[1].patch).toEqual(save("a", 0.8));
});

it("drops a waiting strength for a new LoRA or a reset, not for another change", async () => {
  stepStrength(qc, tag, 0.75, row("a"));
  void saveRecipe(qc, tag, { loras: { "base a": null } });
  await tick(STRENGTH_SAVE_MS * 2);
  expect(sent.map((s) => s.patch)).toEqual([{ loras: { "base a": null } }]);
  sent[0].answer(recipe(0.7));
  await tick();

  stepStrength(qc, tag, 0.9, row("a"));
  void saveRecipe(qc, tag, { gender: "girl" });
  await tick();
  sent[1].answer(recipe(0.7, { gender: "girl" }));
  await tick();
  expect(shown()).toMatchObject({ gender: "girl", lora: { strength: 0.9 } });
  await tick(STRENGTH_SAVE_MS);
  expect(sent[2].patch).toEqual(save("a", 0.9));
});

it("goes on after a failed save", async () => {
  const failed = saveRecipe(qc, tag, { gender: "boy" });
  const next = saveRecipe(qc, tag, { gender: "girl" });
  await tick();
  sent[0].fail(new Error("no"));
  await expect(failed).rejects.toThrow("no");
  await tick();
  sent[1].answer(recipe(0.7, { gender: "girl" }));
  await next;
  expect(shown()).toMatchObject({ gender: "girl" });
});

it("saves each LoRA's strength to its own base models", async () => {
  stepStrength(qc, tag, 0.6, row("b"));
  expect(shown().lora!.strength).toBe(0.7);
  expect(shown().loras.map((l) => l.strength)).toEqual([0.7, 0.6]);
  // The first's own step doesn't take the waiting one with it.
  stepStrength(qc, tag, 0.9, row("a"));
  await tick(STRENGTH_SAVE_MS);
  sent[0].answer(shown());
  await tick();
  expect(sent.map((s) => s.patch)).toEqual([save("b", 0.6), save("a", 0.9)]);
});
