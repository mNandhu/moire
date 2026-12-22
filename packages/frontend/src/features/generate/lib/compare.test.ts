import { describe, expect, it } from "vitest";
import {
  aspectRows, caveatChips, changeText, countMarks, countText, diffChips, frameRatio, judged, judgmentOf, orderPair,
  readCards, sendable, standingObservations, trialPair, withAspect, withCard, withEffect, withPreference, type Observation,
} from "./compare";
import type { Comparison, Trial } from "./trials";

const snap = { source: "batch" as const, seed: 7, index: 0, missing: [] };
const trial = (over: Partial<Trial> = {}): Trial => ({
  batch: 2, baseline_image: "base", baseline: snap, trial: snap, stored: false,
  diff: [{ field: "prompt", before: "smile", after: null }], ...over,
});
const comparison = (over: Partial<Comparison> = {}): Comparison => ({
  id: "event0001", branch: 1, first: "base", second: "out", at: 1, preference: "second", ...over,
});

describe("cards", () => {
  it("keeps one card per pair and branch, either way round", () => {
    const a = withCard(undefined, { id: "cardaaaa", first: "x", second: "y", branch: 1 });
    expect(a.added).toBe(true);
    const again = withCard(a.cards, { id: "cardbbbb", first: "y", second: "x", branch: 1 });
    expect(again).toMatchObject({ added: false, card: { id: "cardaaaa" } });
    expect(again.cards).toHaveLength(1);
    expect(withCard(a.cards, { id: "cardcccc", first: "x", second: "y", branch: 2 }).added).toBe(true);
  });

  it("reads saved cards, dropping what doesn't read", () => {
    expect(readCards("nope")).toBeUndefined();
    expect(readCards([
      { id: "cardaaaa", first: "x", second: "y", branch: 1, after: 3 },
      { id: "cardaaaa", first: "x", second: "z", branch: 1 },
      { id: "bad", first: "x", second: "y", branch: 1 },
      { id: "cardbbbb", first: "x", second: "x", branch: 1 },
      { id: "cardcccc", first: "x", second: "y" },
    ])).toEqual([{ id: "cardaaaa", first: "x", second: "y", branch: 1, after: 3 }]);
  });

  it("puts the baseline first, else the earlier image", () => {
    const rank = (id: string) => ({ a: 3, b: 1 })[id];
    expect(orderPair("a", "b", "a", rank)).toEqual(["a", "b"]);
    expect(orderPair("b", "a", "a", rank)).toEqual(["a", "b"]);
    expect(orderPair("a", "b", undefined, rank)).toEqual(["b", "a"]);
    expect(orderPair("a", "c", undefined, rank)).toEqual(["a", "c"]);
  });
});

describe("the trial a pair is", () => {
  const run = { outputs: ["out"], trial: trial() };
  it("only the baseline beside one of its outputs, with something changed", () => {
    expect(trialPair([undefined, run], "base", "out")).toBe(run);
    expect(trialPair([run], "out", "base")).toBe(run);
    expect(trialPair([run], "other", "out")).toBeUndefined();
    expect(trialPair([{ outputs: ["out"], trial: trial({ diff: [] }) }], "base", "out")).toBeUndefined();
  });
});

describe("judgment", () => {
  it("reads the latest comparison of the pair on the branch, in the card's order", () => {
    const list = [comparison(), comparison({ id: "event0002", first: "out", second: "base", preference: "first", effect: "better" })];
    const card = { first: "base", second: "out", branch: 1 };
    expect(judged(list, card)?.id).toBe("event0002");
    // Made the other way round: "first" there is the card's second.
    expect(judgmentOf(judged(list, card), card)).toEqual({ preference: "second", effect: "better" });
    expect(judgmentOf(comparison({ preference: "split", aspects: { light: "first", mood: "both" } }), { first: "out", second: "base" }))
      .toEqual({ preference: "split", aspects: { light: "second", mood: "both" } });
    expect(judged(list, { ...card, branch: 2 })).toBeUndefined();
  });

  it("picks a preference; picked again it goes, the effect staying", () => {
    expect(withPreference({}, "first")).toEqual({ preference: "first" });
    expect(withPreference({ preference: "first" }, "first")).toEqual({});
    expect(withPreference({ preference: "first", effect: "worse" }, "first")).toEqual({ effect: "worse" });
    // A split's aspects go with it.
    expect(withPreference({ preference: "split", aspects: { light: "first" } }, "both")).toEqual({ preference: "both" });
  });

  it("picks an effect apart from the preference", () => {
    expect(withEffect({ preference: "second" }, "worse")).toEqual({ preference: "second", effect: "worse" });
    expect(withEffect({ preference: "second", effect: "worse" }, "worse")).toEqual({ preference: "second" });
    expect(withEffect({ effect: "worse" }, "worse")).toEqual({});
  });

  it("splits by aspect, and with no aspect left drops the split", () => {
    const one = withAspect({ effect: "better" }, "light", "second");
    expect(one).toEqual({ preference: "split", aspects: { light: "second" }, effect: "better" });
    const two = withAspect(one, "framing", "first");
    expect(two.aspects).toEqual({ light: "second", framing: "first" });
    expect(withAspect(two, "light", "both").aspects).toEqual({ light: "both", framing: "first" });
    expect(withAspect(one, "light", "second")).toEqual({ effect: "better" });
    // The last one off clears it.
    expect(withAspect({ preference: "split", aspects: { light: "first" } }, "light", "first")).toEqual({});
    // A preference before is replaced.
    expect(withAspect({ preference: "both" }, "mood", "first")).toEqual({ preference: "split", aspects: { mood: "first" } });
  });

  it("is sendable only with something said, a split naming an aspect", () => {
    expect(sendable({})).toBe(false);
    expect(sendable({ effect: "mixed" })).toBe(true);
    expect(sendable({ preference: "split", aspects: {} })).toBe(false);
  });

  it("shows the starting aspects, then the ones named and added", () => {
    expect(aspectRows({ preference: "split", aspects: { colour: "first" } }, ["texture"]))
      .toEqual(["light", "framing", "mood", "colour", "texture"]);
  });
});

describe("the images' box", () => {
  it("is their own shape, a square only when they lie differently", () => {
    expect(frameRatio(2 / 3, 2 / 3)).toBe(2 / 3);
    expect(frameRatio(1.5, 0.75)).toBe(1);
    expect(frameRatio(1, 1.5)).toBe(1);
    expect(frameRatio(undefined, 0.75)).toBe(0.75);
    expect(frameRatio(undefined, undefined)).toBe(1);
  });
});

describe("chips", () => {
  it("says each change in a few words, the prompt's terms bare", () => {
    expect(changeText({ field: "prompt", before: null, after: "rim_lighting" })).toBe("+rim lighting");
    expect(changeText({ field: "prompt", before: "smile", after: null })).toBe("\u2212smile");
    expect(changeText({ field: "prompt", before: "soft_light", after: "hard_rim" })).toBe("soft light → hard rim");
    expect(changeText({ field: "cfg", before: "5", after: "7" })).toBe("CFG 5 → 7");
  });

  it("folds a long diff past four, never just one", () => {
    const c = (n: number) => Array.from({ length: n }, (_, i) => ({ field: "prompt", before: null, after: "t" + i }));
    expect(diffChips(c(5))).toMatchObject({ chips: { length: 5 }, more: [] });
    expect(diffChips(c(7))).toMatchObject({ chips: { length: 4 }, more: { length: 3 } });
    expect(diffChips([{ field: "prompt", before: null, after: "x", by: "user" }]).chips[0].tone).toBe("user");
  });

  it("says the seeds before the server has, its reasons after", () => {
    expect(caveatChips({ baselineSeed: 7, outputSeed: 7 })).toEqual([{ text: "same seed", tone: "ok" }]);
    expect(caveatChips({ baselineSeed: 7, outputSeed: 8 })).toEqual([{ text: "different seed", tone: "caveat" }]);
    expect(caveatChips({ baselineSeed: null, outputSeed: 8 })).toEqual([]);
    const ev = (level: "change" | "recipe" | "preference", reasons: string[]) => ({ level, reasons, changes: [], roles: ["baseline", "trial"] as ["baseline", "trial"] });
    expect(caveatChips({ evidence: ev("change", []), baselineSeed: 1, outputSeed: 2 })).toEqual([{ text: "same seed", tone: "ok" }]);
    expect(caveatChips({ evidence: ev("recipe", ["3 changes at once", "different seed"]) })).toEqual([{ text: "different seed", tone: "caveat" }]);
    // Only the count of changes: the seed was the same.
    expect(caveatChips({ evidence: ev("recipe", ["2 changes at once"]) })).toEqual([{ text: "same seed", tone: "ok" }]);
    expect(caveatChips({ evidence: ev("preference", ["not a trial"]) })).toEqual([]);
  });
});

describe("observations", () => {
  const obs = (over: Partial<Observation>): Observation => ({
    checkpoint: "m", aspect: null, level: "change", changes: [], supporting: [], conflicting: [], other: [],
    helped: 0, hurt: 0, total: 0, lead: false, confidence: "normal", summary: "", ...over,
  });
  const entry = (trial: string) => ({ trial, effect: null, outputs: 1, reasons: [] });

  it("finds those a trial counts in, the largest first", () => {
    const small = obs({ supporting: [entry("t1")] });
    const big = obs({ supporting: [entry("t2")], conflicting: [entry("t1"), entry("t3")] });
    const of = (list: Observation[] | undefined) => standingObservations(list, "t1", { id: 2, created: 5 }, undefined);
    expect(of([small, big, obs({ other: [entry("t9")] })])).toEqual([big, small]);
    expect(of(undefined)).toEqual([]);
  });

  it("drops a count whose effect was cleared, not one a sibling output still backs", () => {
    const o = obs({ supporting: [{ ...entry("t1"), effect: "better" }], helped: 1, total: 1 });
    const run = { id: 2, created: 5 };
    const sibling = comparison({ effect: "better", batch: 2, created: 5 });
    expect(standingObservations([o], "t1", run, [sibling])).toEqual([o]);
    expect(standingObservations([o], "t1", run, [{ ...sibling, effect: undefined }])).toEqual([]);
    expect(standingObservations([o], "t1", run, [{ ...sibling, created: 9 }])).toEqual([]);
    // Another trial's effect is not this one's to clear.
    const other = obs({ supporting: [{ ...entry("t2"), effect: "better" }], other: [entry("t1")], helped: 1, total: 1 });
    expect(standingObservations([other], "t1", run, undefined)).toEqual([other]);
  });

  it("counts as the chip says it", () => {
    expect(countText(obs({ helped: 2, total: 3 }))).toBe("helped 2 of 3");
    expect(countText(obs({ helped: 1, hurt: 1, total: 3 }))).toBe("1 better, 1 worse of 3");
    expect(countText(obs({ hurt: 2, total: 2 }))).toBe("worse 2 of 2");
    expect(countText(obs({ total: 1 }))).toBe("no clear effect in 1");
    expect(countText(obs({}))).toBe("not judged yet");
    expect(countMarks(obs({ helped: 2, total: 3 }))).toEqual([{ effect: "better", text: "2/3" }]);
    expect(countMarks(obs({ helped: 1, hurt: 1, total: 3 }))).toEqual([{ effect: "better", text: "1" }, { effect: "worse", text: "1" }]);
    expect(countMarks(obs({ hurt: 2, total: 2 }))).toEqual([{ effect: "worse", text: "2/2" }]);
    expect(countMarks(obs({ total: 1 }))).toEqual([{ effect: "unchanged", text: "1" }]);
    expect(countMarks(obs({ total: 1, other: [{ ...entry("t1"), effect: "mixed" }] }))).toEqual([{ effect: "mixed", text: "1" }]);
    expect(countMarks(obs({}))).toEqual([]);
  });
});
