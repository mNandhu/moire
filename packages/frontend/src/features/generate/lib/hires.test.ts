import { describe, expect, it } from "vitest";
import type { HiresOptions } from "./generate";
import { choiceFor, hiresText, parseChoices, scalesFor, sizeAt } from "./hires";

const o: HiresOptions = {
  base: "Illustrious", checkpoint: "a", checkpoints: ["a"], width: 832, height: 1216, max_scale: 4096 / 1216,
  workflows: [{ _id: "g1", name: "One", picks_checkpoint: true }, { _id: "g2", name: "Two", picks_checkpoint: true }],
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
  it("drops what storage holds wrong", () => {
    expect(parseChoices('{"A":{"scale":2,"denoise":0.45},"B":{"scale":"x"},"D":{"scale":2,"denoise":0.9},"C":null}')).toEqual({ A: { scale: 2, denoise: 0.45 } });
    expect(parseChoices("[]")).toEqual({});
  });
});
