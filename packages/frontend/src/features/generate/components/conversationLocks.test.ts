import { describe, expect, it } from "vitest";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { MAX_CHARACTERS } from "../lib/generationLimits";
import { applyProposal, fitting, misfits, type Proposal, type Suggestion } from "./conversationLocks";

const misfit = (c: Suggestion, from: GenerateForm, now: GenerateForm) => misfits([c], [], from, now)[0];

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
    // Of two, the one the change names.
    const two = { ...base, prompt: "fog, (fog:1.3)" };
    expect(misfit(prompt("(fog:1.3)", "(fog:1.4)"), two, { ...two, prompt: "(fog:1.2), (fog:1.3)" })).toBeNull();
    expect(misfit(prompt("(fog:1.3)", "(fog:1.4)"), two, { ...two, prompt: "fog, (fog:1.5)" })).toBe("changed");
  });

  it("a tag the user added again meanwhile: which one was meant can't be told", () => {
    const now = { ...base, prompt: "smile, (fog:1.2), rain, (fog:1.3), smile, (rain:1.1)" };
    for (const c of [prompt("rain", ""), prompt("(fog:1.2)", "fog"), prompt("smile", "grin")]) expect(misfit(c, base, now)).toBe("more");
    expect(misfit(prompt("", "snow"), base, now)).toBeNull();
    // Twice already when it was proposed: both were meant.
    const twice = { ...base, prompt: "fog, rain, (fog:1.3)" };
    expect(misfit(prompt("fog", ""), twice, { ...twice, prompt: "fog, (fog:1.3), hat" })).toBeNull();
    expect(misfit({ field: "Negative", before: "blurry", after: "" }, base, { ...base, negative: "blurry, (blurry:1.2)" })).toBe("more");
  });

  it("characters added past the last free slot, by the ones still taken", () => {
    const one = { ...base, characters: Array.from({ length: MAX_CHARACTERS - 1 }, (_, i) => `c${i}`) };
    const both = [cast("", "jean"), prompt("", "snow"), cast("", "lisa")];
    expect(misfits(both, [], one, one)).toEqual([null, null, "full"]);
    // Left out, or locked, it gives its slot to the next; it can still be taken instead.
    expect(misfits(both, [0], one, one)).toEqual([null, null, null]);
    expect(misfits(both, [], one, one, ["tag:jean"])).toEqual([null, null, null]);
    // A character taken out makes room, unless that is left out too.
    const swap = [cast("", "jean"), cast("", "lisa"), cast("c0", "")];
    expect(misfits(swap, [], one, one)).toEqual([null, null, null]);
    expect(misfits(swap, [2], one, one)).toEqual([null, "full", null]);
    // A written prompt's: one picked already takes no slot.
    expect(misfits([cast("", "c0"), ...both], [], one, one, [], true)).toEqual([null, null, null, "full"]);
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

it("removes nothing the user added since, and applies the rest", () => {
  const p: Proposal = { reply: "", title: "", dropped: [], images: [], calls: [], changes: [prompt("fog", ""), prompt("rain", ""), prompt("", "snow")] };
  const from = { ...base, prompt: "fog, rain" }, now = { ...base, prompt: "fog, rain, (fog:1.3)" };
  expect(applyProposal(now, fitting(p, [], from, now).proposal.changes, []).prompt).toBe("fog, (fog:1.3), snow");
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

it("fits a change of how often a tag is there while the draft has it as often", () => {
  const once: Suggestion = { field: "Prompt", before: "fog, fog", after: "fog" };
  const twice = { ...DEFAULT_FORM, prompt: "rain, fog, fog" };
  expect(misfit(once, twice, twice)).toBeNull();
  expect(misfit(once, twice, { ...twice, prompt: "rain, fog" })).toBe("changed");
  expect(misfit(once, twice, { ...twice, prompt: "rain" })).toBe("gone");
});
