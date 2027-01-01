import { describe, expect, it } from "vitest";
import type { HiresOptions, HiresWorkflow } from "./generate";
import { choiceFor, hiresText, parseChoices, scalesFor, sizeAt } from "./hires";

const workflow = (_id: string, suits: boolean): HiresWorkflow => ({ _id, name: _id, suits, picks_checkpoint: true, checkpoints: ["a"], checkpoint: "a" });
const o: HiresOptions = {
  base: "Illustrious", checkpoint: "a", prompt_from: "image", width: 832, height: 1216, max_scale: 4096 / 1216,
  workflows: [workflow("g1", true), workflow("g2", true), workflow("g3", false)],
};

describe("hires", () => {
  it("starts on 1.5x, light, the first workflow", () => {
    const c = choiceFor(o, undefined);
    expect(c).toEqual({ scale: 1.5, denoise: 0.35, workflow: "g1" });
    expect(hiresText(c, null)).toBe("1.5x, 0.35 denoise, same model");
    expect(sizeAt(o, 1.5)).toBe("1248×1824");
  });
  it("keeps the last choice, held to what the image can take", () => {
    expect(choiceFor(o, { scale: 3, denoise: 0.6, workflow: "g2" })).toEqual({ scale: 3, denoise: 0.6, workflow: "g2" });
    const big = { ...o, max_scale: 1.6 };
    expect(scalesFor(big)).toEqual([1.25, 1.5]);
    expect(choiceFor(big, { scale: 3, denoise: 0.35, workflow: "gone" })).toEqual({ scale: 1.5, denoise: 0.35, workflow: "g1" });
  });
  it("assumes a workflow only when one suits the image", () => {
    const last = { scale: 2, denoise: 0.45, workflow: "g3" };
    expect(choiceFor(o, last).workflow).toBe("g1");
    expect(choiceFor(o, last, "g3").workflow).toBe("g3");
    const none = { ...o, base: null, workflows: [workflow("g3", false), workflow("g4", false)] };
    expect(choiceFor(none, undefined).workflow).toBeUndefined();
    // Chosen for one like it before.
    expect(choiceFor(none, last).workflow).toBe("g3");
  });
  it("drops what storage holds wrong", () => {
    expect(parseChoices('{"A":{"scale":2,"denoise":0.45},"B":{"scale":"x"},"D":{"scale":2,"denoise":0.9},"C":null}')).toEqual({ A: { scale: 2, denoise: 0.45 } });
    expect(parseChoices("[]")).toEqual({});
  });
});
