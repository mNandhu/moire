import { describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import { editStale, mergeProposal } from "./describe";
import type { EditRequest } from "./llmApi";

const sent: EditRequest = {
  text: "bluer",
  variants: 1,
  current: "smile, rain",
  tags: ["smile", "rain"],
  layers: "Prompt: smile, rain",
  negative_tags: ["blurry"],
  characters: ["hu_tao_(genshin_impact)"],
  reference_id: "L1:a.png",
  checkpoint: "model.safetensors",
  workflow: "builtin",
};

describe("editStale", () => {
  it("is fresh for the same draft, whatever is asked", () => {
    const now: Omit<EditRequest, "text" | "variants"> = { ...sent };
    expect(editStale({ ...sent, text: "redder", variants: 3 }, now)).toBe(false);
  });

  it.each([
    ["the prompt", { current: "smile" }],
    ["the layers", { layers: "Prompt: smile" }],
    ["the negative", { negative_tags: [] }],
    ["the cast", { characters: [] }],
    ["the attachment", { reference_id: undefined }],
    ["the checkpoint", { checkpoint: null }],
    ["the workflow", { workflow: "other" }],
  ])("goes stale when %s changes", (_, patch) => {
    expect(editStale(sent, { ...sent, ...patch })).toBe(true);
  });
});

describe("mergeProposal", () => {
  const form = { ...DEFAULT_FORM, prompt: "smile, " };

  it("replaces the prompt, or appends after it without a doubled comma", () => {
    expect(mergeProposal(form, "rain, night", "replace", []).prompt).toBe("rain, night");
    expect(mergeProposal(form, "rain, night", "append", []).prompt).toBe("smile, rain, night");
    expect(mergeProposal({ ...form, prompt: " " }, "rain", "append", []).prompt).toBe("rain");
  });

  it("leaves the prompt alone when no term was usable", () => {
    expect(mergeProposal(form, "", "append", []).prompt).toBe("smile, ");
    expect(mergeProposal(form, "", "replace", ["nahida_(genshin_impact)"])).toMatchObject({
      prompt: "smile, ",
      characters: ["nahida_(genshin_impact)"],
    });
  });

  it("adds new characters to the cast, up to the limit", () => {
    const full = Array.from({ length: MAX_CHARACTERS }, (_, i) => `c${i}`);
    expect(mergeProposal({ ...form, characters: ["a"] }, "rain", "append", ["a", "b"]).characters).toEqual(["a", "b"]);
    expect(mergeProposal({ ...form, characters: full }, "rain", "append", ["z"]).characters).toEqual(full);
  });
});
