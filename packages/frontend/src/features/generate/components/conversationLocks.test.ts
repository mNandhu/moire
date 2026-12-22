import { describe, expect, it } from "vitest";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { MAX_CHARACTERS } from "../lib/generationLimits";
import { applyProposal, fitting, misfit, type Proposal, type Suggestion } from "./conversationLocks";

const base: GenerateForm = {
  ...DEFAULT_FORM, prompt: "smile, (fog:1.2), rain", negative: "blurry", characters: ["amber", "lisa"],
};
const prompt = (before: string, after: string): Suggestion => ({ field: "Prompt", before, after });
const cast = (before: string, after: string): Suggestion => ({ field: "Characters", before, after });
const negative = (after: string): Suggestion => ({ field: "Negative", before: "", after });

describe("misfit", () => {
  const all = [prompt("smile", "grin"), prompt("rain", ""), prompt("", "snow"), prompt("(fog:1.2)", "fog"), cast("lisa", "jean"), negative("text")];

  it.each<[string, Partial<GenerateForm>]>([
    ["a prefix", { prefix: { id: "p", text: "masterpiece, snow" } }],
    ["a negative preset", { negativePreset: { id: "n", text: "lowres" } }],
    ["a style LoRA", { loras: [{ name: "ink", strength: 1 } as GenerateForm["loras"][number]] }],
    ["the checkpoint", { checkpoint: "other.safetensors" }],
    ["the workflow and settings", { workflow: "w2", width: 512, sampling: { steps: 12 } }],
    ["other tags in the prompt", { prompt: "hat, smile, (fog:1.2), rain, night" }],
    ["another character", { characters: ["amber", "lisa", "barbara"] }],
  ])("nothing stops fitting for %s", (_, patch) => {
    expect(all.map(c => misfit(c, base, { ...base, ...patch }))).toEqual(all.map(() => null));
  });

  it("a tag it replaces or removes that is gone", () => {
    const now = { ...base, prompt: "fog" };
    expect(misfit(prompt("smile", "grin"), base, now)).toBe("gone");
    expect(misfit(prompt("rain", ""), base, now)).toBe("gone");
    expect(misfit(cast("lisa", "jean"), base, { ...base, characters: ["amber"] })).toBe("gone");
  });

  it("what it adds that is already there, in the preset's negative too", () => {
    expect(misfit(prompt("", "snow"), base, { ...base, prompt: "smile, (snow:1.3)" })).toBe("there");
    expect(misfit(prompt("smile", "grin"), base, { ...base, prompt: "smile, grin" })).toBe("there");
    expect(misfit({ ...prompt("", "(deep snow:1.1)"), literal: true }, base, { ...base, prompt: "deep snow" })).toBe("there");
    expect(misfit(negative("text"), base, { ...base, negativePreset: { id: "n", text: "text, lowres" } })).toBe("there");
    expect(misfit(cast("", "jean"), base, { ...base, characters: ["jean"] })).toBe("there");
  });

  it("a weight the user set meanwhile is theirs, a swap of the tag is not in its way", () => {
    const now = { ...base, prompt: "(smile:1.3), (fog:1.4), rain" };
    expect(misfit(prompt("(fog:1.2)", "fog"), base, now)).toBe("changed");
    expect(misfit(prompt("rain", "(rain:1.1)"), base, { ...base, prompt: "(rain:1.5)" })).toBe("changed");
    expect(misfit(prompt("smile", "grin"), base, now)).toBeNull();
  });

  it("a character over the limit", () => {
    const full = Array.from({ length: MAX_CHARACTERS }, (_, i) => `c${i}`);
    expect(misfit(cast("", "jean"), base, { ...base, characters: full })).toBe("full");
    expect(misfit(cast("c1", "jean"), base, { ...base, characters: full })).toBeNull();
  });
});

describe("fitting", () => {
  it("keeps the changes that fit, with what was unticked among them renumbered", () => {
    const p: Proposal = { reply: "", title: "", dropped: [], images: [], calls: [],
      changes: [prompt("gone", "x"), prompt("rain", ""), prompt("", "snow")] };
    const got = fitting(p, [0, 2], base, base);
    expect(got.proposal.changes).toEqual([prompt("rain", ""), prompt("", "snow")]);
    expect(got.skipped).toEqual([1]);
  });
});

describe("applyProposal", () => {
  it("swaps the character it named, wherever the user moved it", () => {
    const now = { ...base, characters: ["barbara", "amber", "lisa"] };
    expect(applyProposal(now, [cast("lisa", "jean")], []).characters).toEqual(["barbara", "amber", "jean"]);
    expect(applyProposal(now, [cast("amber", "")], []).characters).toEqual(["barbara", "lisa"]);
  });

  it("never brings back a character the user took out", () => {
    expect(applyProposal({ ...base, characters: ["amber"] }, [cast("lisa", "jean")], []).characters).toEqual(["amber"]);
  });
});
