import { describe, expect, it } from "vitest";
import { briefPayload, emptyBrief } from "./brief";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import {
  appliedChanges, baselinePrompt, comparisonsPayload, MAX_SENT, outcomeBody, randomKey, readComparisons, readTrial,
  restoreBaseline, trialOf, validKey, withComparison, withEvidence, type BaselineInfo, type Comparison, type Trial,
} from "./trials";

const KEY = "thread-key-0001";
const labels: Record<string, string> = { base: "#1", t1: "#2", t2: "#3", other: "#4" };
const label = (id: string) => labels[id];

function comparison(over: Partial<Comparison> = {}): Comparison {
  return { id: randomKey(), branch: 1, first: "base", second: "t1", at: 1, effect: "better", batch: 7, ...over };
}

const snap = (o: Partial<Trial["baseline"]> = {}) => ({ source: "batch" as const, seed: 5, index: 0, missing: [], prompt: ["rain", "soft_lighting"], ...o });
const trial: Trial = {
  batch: 7, baseline_image: "base", baseline: snap(), trial: snap({ seed: null, index: null, seeds: [5, 6] }), stored: false,
  diff: [{ field: "prompt", before: "soft_lighting", after: "rim_lighting", by: "proposal" }],
};

describe("keys", () => {
  it("are random and valid for the server", () => {
    const a = randomKey(), b = randomKey();
    expect(a).not.toBe(b);
    expect(validKey(a)).toBe(a);
    expect(validKey("short")).toBeUndefined();
    expect(validKey("../all-the-things")).toBeUndefined();
  });
});

describe("what the user applied before queueing", () => {
  const swap = { field: "Prompt", before: "soft lighting", after: "rim lighting" };
  const turns = [
    { recipe: true, changes: [{ field: "Prompt", before: "", after: "fog" }] },
    { batch: { outputs: ["base"] } },
    { recipe: true, changes: [swap] },
    { batch: { outputs: ["t1"] } },
    { recipe: true, changes: [{ field: "Prompt", before: "", after: "grain" }], private: true },
    { dismissed: true, changes: [{ field: "Prompt", before: "", after: "neon" }] },
    { edits: ["Prompt +haze"] },
  ];

  it("is every change applied since the baseline was made, never a dismissed one", () => {
    // The second trial of a branch: the first's change counts too, the
    // diff being from the baseline.
    expect(appliedChanges(turns, "base").changes).toEqual([
      { field: "Prompt", before: "soft lighting", after: "rim lighting" },
      { field: "Prompt", before: null, after: "grain" },
    ]);
  });

  it("is the whole thread's for a baseline from the library", () => {
    expect(appliedChanges(turns, "L1:elsewhere.png").changes.map(c => c.after)).toEqual(["fog", "rim lighting", "grain"]);
  });

  it("says when any of it came from a private turn", () => {
    expect(appliedChanges(turns, "base").private).toBe(true);
    expect(appliedChanges(turns.slice(0, 4), "base")).toEqual({ changes: [{ ...swap }], private: false });
  });

  it("is empty, not unknown, when only the user edited", () => {
    expect(appliedChanges([{ batch: { outputs: ["base"] } }, {}], "base").changes).toEqual([]);
  });
});

describe("which trial a comparison is about", () => {
  // Built from trial A's output a1, trial B's baseline is a1.
  const A = { id: 1, created: 1, outputs: ["a1", "a2"], trial: { ...trial, batch: 1, baseline_image: "base" } };
  const B = { id: 2, created: 2, outputs: ["b1"], trial: { ...trial, batch: 2, baseline_image: "a1" } };

  it("is the batch whose baseline is one image and whose output is the other, in either order", () => {
    expect(trialOf([A, B], "a1", "b1")?.id).toBe(2);
    expect(trialOf([A, B], "b1", "a1")?.id).toBe(2);
    expect(trialOf([A, B], "base", "a2")?.id).toBe(1);
  });

  it("else the latest trial holding either", () => {
    expect(trialOf([A, B, undefined], "a2", "elsewhere")?.id).toBe(1);
    expect(trialOf([{ id: 3, created: 3, outputs: ["c"] }], "c", "d")).toBeUndefined();
  });
});

describe("keeping comparisons", () => {
  it("keeps the latest judgment of a pair and an event once", () => {
    const first = comparison({ effect: "worse" });
    let list = withComparison(undefined, first);
    list = withComparison(list, { ...first });
    expect(list).toHaveLength(1);
    // The same pair the other way round, judged again.
    list = withComparison(list, comparison({ first: "t1", second: "base", effect: "better" }));
    expect(list.map(c => c.effect)).toEqual(["better"]);
    // On another branch it is another comparison.
    list = withComparison(list, comparison({ branch: 2 }));
    expect(list).toHaveLength(2);
  });

  it("takes the server's evidence and the trial's checkpoint", () => {
    const got = withEvidence(comparison(), {
      outcome: { first: { role: "baseline" }, second: { role: "trial" } },
      evidence: { level: "recipe", reasons: ["different seed"], changes: trial.diff }, stored: false,
    }, { ...trial, trial: { ...trial.trial, checkpoint: "modelA" } });
    expect(got.evidence).toEqual({ level: "recipe", reasons: ["different seed"], changes: trial.diff, roles: ["baseline", "trial"] });
    expect(got).toMatchObject({ checkpoint: "modelA", stored: false });
  });

  it("sends the trial and its outputs only for a trial", () => {
    expect(outcomeBody(comparison({ batch: undefined }), KEY)).not.toHaveProperty("batch");
    const body = outcomeBody(comparison({ created: 3 }), KEY, trial, ["t1", "t2"]);
    expect(body).toMatchObject({ thread: KEY, batch: 7, created: 3, outputs: ["t1", "t2"], preference: null, effect: "better", private: false });
  });

  it("keeps a private trial's judgments private", () => {
    expect(outcomeBody(comparison(), KEY, { ...trial, private: true })).toMatchObject({ private: true });
  });
});

describe("reading saved comparisons and trials", () => {
  it("drops what is malformed, never the rest", () => {
    const good = comparison({ preference: "split", aspects: { framing: "first", light: "second", smell: "lots" } as never });
    const got = readComparisons([
      good,
      { ...comparison(), id: "x" },
      { ...comparison(), preference: undefined, effect: undefined },
      { ...comparison(), second: "base" },
      { ...comparison(), preference: "split", aspects: {}, effect: undefined },
      { ...comparison(), effect: "great" },
      { ...comparison(), evidence: { level: "magic" } },
      "nonsense",
    ]);
    expect(got?.map(c => c.id)).toEqual([good.id, expect.any(String)]);
    expect(got?.[0].aspects).toEqual({ framing: "first", light: "second" });
    expect(got?.[1]).not.toHaveProperty("evidence");
    expect(readComparisons("x")).toBeUndefined();
    expect(readComparisons([])).toBeUndefined();
  });

  it("reads a trial back and drops a broken one", () => {
    expect(readTrial(JSON.parse(JSON.stringify(trial)))).toMatchObject({ batch: 7, diff: trial.diff, trial: { seeds: [5, 6] } });
    expect(readTrial({ ...trial, baseline: { source: "elsewhere" } })).toBeUndefined();
    expect(readTrial({ ...trial, private: true })?.private).toBe(true);
    expect(readTrial({ ...trial, diff: [{ field: "prompt" }, "x"] })?.diff).toEqual([]);
  });
});

describe("what a request carries", () => {
  const judged = (over: Partial<Comparison> = {}) => comparison({
    preference: "first", effect: "worse", aspect: "light",
    evidence: { level: "change", reasons: [], changes: trial.diff, roles: ["baseline", "trial"] }, ...over,
  });

  it("sends the branch's comparisons by label, ids only in the server's map", () => {
    const { comparisons, images } = comparisonsPayload([judged(), judged({ branch: 2, second: "t2" })], 1, label);
    expect(comparisons).toEqual([{
      first: "#1", second: "#2", first_role: "baseline", second_role: "trial", level: "change",
      preference: "first", effect: "worse", aspect: "light", trial: "7@", changes: trial.diff, reasons: [],
    }]);
    expect(images).toEqual({ "#1": "base", "#2": "t1" });
  });

  it("keeps preference and effect apart and leaves out unnumbered images", () => {
    const { comparisons } = comparisonsPayload([judged({ second: "unnumbered" }), judged({ preference: "second", effect: "worse" })], 1, label);
    expect(comparisons).toHaveLength(1);
    expect(comparisons[0]).toMatchObject({ preference: "second", effect: "worse" });
  });

  it("is bounded to the latest", () => {
    const many = Array.from({ length: 20 }, (_, i) => judged({ first: "base", second: i % 2 ? "t1" : "t2", at: i, id: randomKey() }));
    expect(comparisonsPayload(many, 1, label).comparisons).toHaveLength(MAX_SENT);
  });

  it("goes in the brief payload even when the brief is empty", () => {
    const extras = { ...comparisonsPayload([judged()], 1, label), baselinePrompt: "rain, soft_lighting" };
    const got = briefPayload(emptyBrief(), "base", label, extras);
    expect(got).toMatchObject({ baseline: "#1", baseline_prompt: "rain, soft_lighting", images: { "#1": "base", "#2": "t1" } });
    expect(got?.comparisons).toHaveLength(1);
    expect(briefPayload(emptyBrief(), undefined, label, { comparisons: [] })).toBeUndefined();
  });

  it("sends the baseline's prompt with its id to recheck, before any comparison", () => {
    const got = briefPayload(emptyBrief(), "base", label, { baselinePrompt: "rain, soft_lighting" });
    expect(got).toMatchObject({ baseline_prompt: "rain, soft_lighting", images: { "#1": "base" } });
    expect(got).not.toHaveProperty("comparisons");
    expect(briefPayload(emptyBrief(), "base", label)).not.toHaveProperty("images");
  });

  it("names the baseline's prompt from its own batch, else a trial's snapshot", () => {
    const form = (prompt: string) => ({ ...DEFAULT_FORM, prompt });
    expect(baselinePrompt([{ batch: { id: 1, recipe: form("rain, soft"), outputs: ["base"] } }], "base")).toBe("rain, soft");
    expect(baselinePrompt([{ batch: { id: 7, recipe: form("x"), outputs: ["t1"], trial } }], "base")).toBe("rain, soft_lighting");
    expect(baselinePrompt([], "base")).toBeUndefined();
    // Never cut: too long, it isn't sent.
    expect(baselinePrompt([{ batch: { id: 1, recipe: form("x, ".repeat(2001)), outputs: ["base"] } }], "base")).toBeUndefined();
  });
});

describe("going back to the baseline", () => {
  const recipe: GenerateForm = { ...DEFAULT_FORM, prompt: "rain, soft", seed: { mode: "random", value: null }, count: 4, perRequest: 2 };
  const info = (over: Partial<BaselineInfo> = {}): BaselineInfo => ({
    state: "ok", recipe: snap(), batch: { id: 1, generator_id: "builtin", inputs: {}, seed: 5, images: 2, index: 1 }, ...over,
  });

  it("loads what the baseline ran with, never the branch's draft, its request again", () => {
    const got = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, recipe, outputs: ["base"] } }], seed: 5, info: info() });
    expect(got).toMatchObject({ from: "turn", state: "ok", exact: true });
    expect(got.form).toMatchObject({ prompt: "rain, soft", seed: { mode: "fixed", value: 5 }, count: 2, perRequest: 2 });
  });

  it("falls back to the server's batch, then the file's metadata", () => {
    const fromBatch = () => ({ ...recipe, prompt: "from batch" });
    expect(restoreBaseline({ baseline: "base", turns: [], info: info(), fromBatch })).toMatchObject({ from: "batch", form: { prompt: "from batch" } });
    const metadata = { ...recipe, prompt: "from file" };
    expect(restoreBaseline({ baseline: "base", turns: [], info: info({ batch: null }), metadata })).toMatchObject({ from: "metadata", exact: false });
  });

  it("says when the baseline is deleted or hidden", () => {
    const gone = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, recipe, outputs: ["base"] } }], info: info({ state: "deleted" }) });
    expect(gone).toMatchObject({ state: "deleted", from: "turn" });
    expect(restoreBaseline({ baseline: "base", turns: [], info: info({ state: "hidden", batch: null }) })).toEqual({ from: "none", state: "hidden", exact: false });
  });

  it("is not exact without the seed, or without knowing the request's size", () => {
    const got = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, recipe, outputs: ["base"] } }] });
    expect(got).toMatchObject({ exact: false, form: { seed: { mode: "random" } } });
    const unset = { ...recipe, perRequest: null };
    expect(restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, recipe: unset, outputs: ["base"] } }], seed: 5 }).exact).toBe(false);
  });
});
