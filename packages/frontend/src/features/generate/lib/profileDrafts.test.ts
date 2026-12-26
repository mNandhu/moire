import { describe, expect, it } from "vitest";
import { changeDraft, isChanged } from "./profileDrafts";

const saved = { name: "fox.safetensors", base: "SDXL", set: false, defaults: { steps: 28 } };

describe("changeDraft", () => {
  it("keeps only what differs from what is saved", () => {
    const d = changeDraft({}, { steps: 30, cfg: 5 }, saved);
    expect(d).toEqual({ steps: 30, cfg: 5 });
    const back = changeDraft(d, { steps: 28, cfg: null }, saved);
    expect(back).toEqual({});
    expect(isChanged(back)).toBe(false);
  });
  it("takes the base model the file says as one set only once it is picked", () => {
    expect(changeDraft({}, { bases: null }, saved)).toEqual({});
    expect(changeDraft({}, { bases: ["SDXL"] }, saved)).toEqual({ bases: ["SDXL"] });
    expect(changeDraft({}, { bases: ["SDXL"] }, { ...saved, set: true })).toEqual({});
    expect(changeDraft({}, { bases: null }, { ...saved, set: true })).toEqual({ bases: null });
  });
  it("keeps text as typed, and takes back what is undefined", () => {
    const typed = changeDraft({ prefix: "a" }, { prefix_text: "soft light", prefix: undefined }, saved);
    expect(typed).toEqual({ prefix_text: "soft light" });
    expect(changeDraft(typed, { prefix_text: "" }, saved)).toEqual({ prefix_text: "" });
    expect(changeDraft(typed, { prefix: "b", prefix_text: undefined }, saved)).toEqual({ prefix: "b" });
  });
  it("compares a LoRA's base models in any order, and its file", () => {
    const lora = { stem: "ink", bases: ["Anima", "SDXL"], set: true };
    expect(changeDraft({}, { bases: ["SDXL", "Anima"] }, lora)).toEqual({});
    expect(changeDraft({}, { file: "a/ink.safetensors" }, lora, "a/ink.safetensors")).toEqual({});
    expect(changeDraft({}, { file: "b/ink.safetensors" }, lora, "a/ink.safetensors")).toEqual({ file: "b/ink.safetensors" });
  });
});
