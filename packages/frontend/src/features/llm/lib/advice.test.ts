import { describe, expect, it } from "vitest";
import { byState, changeLine, drawsText, readAdvice, splitUsed, verdictsText, type TagState } from "./advice";

const marks = (...states: TagState[]) => states.map((state, i) => ({ state, tag: ["fog", "night_sky", "rain", "sea", "sun"][i] }));

describe("a row in words", () => {
  it("counts the tags by state, leaving out states with none", () => {
    expect(drawsText(marks("usually", "rarely", "usually", "unknown"))).toBe("draws 2 of 4 tags usually, 1 rarely (night sky), 1 too few images to tell");
    expect(drawsText(marks("rarely", "rarely", "rarely", "rarely", "rarely"))).toBe("draws 0 of 5 tags usually, 5 rarely (fog, night sky, rain, 2 more)");
    expect(drawsText(marks("sometimes"))).toBe("draws 0 of 1 tag usually, 1 sometimes");
    expect(drawsText([])).toBe("");
  });
  it("counts every state, none left out", () => {
    expect(byState(marks("rarely", "usually")).map(s => s.n)).toEqual([1, 0, 1, 0]);
  });
});

describe("changeLine", () => {
  it.each([
    ["Prompt fog → fog:1.2", "fog 1.0 → 1.2"],
    ["Prompt rim_lighting:1.15 → rim_lighting", "rim lighting 1.15 → 1.0"],
    ["Prompt +rim_lighting", "+rim lighting"],
    ["Prompt +fog:1.2", "+fog 1.2"],
    ["Prompt -smile (the user's own edit)", "\u2212smile"],
    ["Prompt soft_light → rim_light", "soft light → rim light"],
    ["Negative +blurry", "Negative +blurry"],
    ["LoRA flat_color:0.8 → flat_color:0.6", "LoRA flat_color 0.8 → 0.6"],
    ["CFG 5 → 7", "CFG 5 → 7"],
  ])("%s", (said, want) => expect(changeLine(said)).toBe(want));
});

it("says the verdicts on both sides, and the rest", () => {
  expect(verdictsText({ helped: 2, hurt: 1, total: 3 })).toBe("2 better · 1 worse");
  expect(verdictsText({ helped: 0, hurt: 0, total: 2 })).toBe("2 no clear effect");
});

it("tells trials from notes among what a turn used", () => {
  expect(splitUsed(["a1", "obs_1"])).toEqual({ notes: ["a1"], observations: ["obs_1"] });
});

describe("readAdvice", () => {
  const side = (key: string) => ({ key, name: key, images: 4, scores: { count: 1, mean: 4, stars: [0, 0, 0, 1, 0] } });
  const mark = { state: "rarely", rate: 0.2, n: 9, seen: 1, unsure: false };
  it("keeps what is shown and drops what doesn't read", () => {
    const got = readAdvice({
      verdict: "differs", current: { ...side("a"), installed: true }, other: side("b"),
      tags: [{ tag: "fog", current: mark, other: { ...mark, rate: null } }, { tag: "bad", current: { state: "often" } }, 7], of: 8,
    });
    expect(got).toEqual({ current: side("a"), other: side("b"), tags: [{ tag: "fog", current: mark, other: { ...mark, state: "unknown", rate: null } }], of: 8 });
    expect(readAdvice({ current: side("a"), scored: true })?.scored).toBe(true);
    // Read again as saved, it is the same.
    expect(readAdvice(JSON.parse(JSON.stringify(got)))).toEqual(got);
  });
  it("is none without a checkpoint in use", () => {
    for (const x of [null, undefined, [], {}, { current: { key: 1 } }]) expect(readAdvice(x)).toBeUndefined();
    expect(readAdvice({ current: side("a"), other: null, tags: null })).toEqual({ current: side("a"), other: null, tags: [], of: 0 });
  });
});
