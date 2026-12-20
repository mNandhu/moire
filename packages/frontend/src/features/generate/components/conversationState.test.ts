import { expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import { conversationContext, newThread, recipeEdits } from "./conversationState";

it("lists the user's recipe edits by part, leaving out what the model has no use for", () => {
  const before = { ...DEFAULT_FORM, prompt: "1girl, hat, (smile:1.2)", checkpoint: "a.safetensors", sampling: { steps: 20 } };
  const after = {
    ...before, prompt: "1girl, (smile:1.2), red_scarf", negative: "blurry", characters: ["furina_(genshin_impact)"],
    checkpoint: "b.safetensors", width: 1024, height: 1024, sampling: { steps: 30, cfg: 5 },
    seed: { mode: "fixed" as const, value: 42 }, count: 8, name: "Mine",
  };
  expect(recipeEdits(before, after)).toEqual([
    "Prompt +red_scarf, −hat",
    "Negative +blurry",
    "Characters +furina_(genshin_impact)",
    "Checkpoint a.safetensors → b.safetensors",
    `Size ${DEFAULT_FORM.width}×${DEFAULT_FORM.height} → 1024×1024`,
    "Steps 20 → 30",
    "Cfg default → 5",
    "Seed random → 42",
  ]);
  expect(recipeEdits(before, { ...before, count: 3 })).toEqual([]);
  expect(recipeEdits({ ...before, checkpoint: null }, before)).toEqual([]);
});

it("gives the model the edits the user made", () => {
  const t = { ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", edits: ["Prompt +hat", "Steps 20 → 30"] }] };
  expect(conversationContext(t, DEFAULT_FORM)).toContain("User edited the recipe: Prompt +hat; Steps 20 → 30");
});

it("tells the model which suggestions the user dismissed or turned down", () => {
  const c = (after: string) => ({ field: "Prompt" as const, before: "", after });
  const t = { ...newThread(1, DEFAULT_FORM), turns: [
    { message: "a", reply: "Try a hat", changes: [c("hat")], dismissed: true },
    { message: "b", reply: "Scarf and gloves", changes: [c("scarf")], declined: [c("gloves")], recipe: true },
  ] };
  const text = conversationContext(t, DEFAULT_FORM);
  expect(text).toContain("User dismissed the suggestion, nothing applied: Prompt +hat");
  expect(text).toContain("User applied: Prompt +scarf");
  expect(text).toContain("User turned down: Prompt +gloves");
});
