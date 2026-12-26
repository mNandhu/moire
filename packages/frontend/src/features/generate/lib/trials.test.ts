import { describe, expect, it } from "vitest";
import { briefPayload, emptyBrief } from "./brief";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import {
  appliedChanges, baselinePrompt, batchMadePrivately, baselineRest, comparisonsPayload, imageMadePrivately, madePrivately, MAX_SENT, outcomeBody, privateOutput, randomKey, readComparisons, readTrial,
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
    { batch: { id: 1, created: 1, outputs: ["base"] } },
    { recipe: true, changes: [swap] },
    { batch: { id: 2, created: 2, outputs: ["t1"] } },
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
    expect(appliedChanges([{ batch: { id: 1, created: 1, outputs: ["base"] } }, {}], "base").changes).toEqual([]);
  });
});

describe("what a private turn wrote stays private", () => {
  const applied = (over = {}) => ({ recipe: true, changes: [{ field: "Prompt", before: "", after: "fog" }], ...over });
  const run = (id: number, output: string, over = {}) => ({ batch: { id, created: id, outputs: [output], ...over } });

  it("down a chain of continuations, edited only by hand", () => {
    const turns = [applied({ private: true }), run(1, "a"), { recipe: true, took: "a" }, {}, run(2, "b", { source: "a" }), { recipe: true, took: "b" }, {}, run(3, "c", { source: "b" })];
    expect(appliedChanges(turns.slice(0, 3), "a")).toEqual({ changes: [], private: true });
    expect(appliedChanges(turns, "c").private).toBe(true);
    expect(privateOutput(turns, "c")).toBe(true);
  });

  it("from a batch queued on a private turn, or a private trial", () => {
    expect(appliedChanges([run(1, "a", { private: true })], "a").private).toBe(true);
    expect(appliedChanges([run(1, "a", { trial: { private: true } })], "a").private).toBe(true);
  });

  it("when a private output's recipe was taken since the baseline", () => {
    const turns = [applied(), run(1, "clean"), run(2, "secret", { private: true }), { recipe: true, took: "clean" }];
    expect(appliedChanges(turns, "clean").private).toBe(false);
    expect(appliedChanges([...turns, { recipe: true, took: "secret" }], "clean").private).toBe(true);
    // The same shown from the library.
    expect(appliedChanges([...turns, { recipe: true, images: ["secret"] }], "clean").private).toBe(true);
    expect(appliedChanges([...turns, { recipe: true, images: ["elsewhere"] }], "clean").private).toBe(false);
  });

  it("while the baseline's batch still runs, its outputs not listed yet", () => {
    const turns = [applied(), { batch: { id: 1, created: 1, private: true } }, { recipe: true, took: "a" }];
    const live = (id: string) => id === "a" ? { id: 1, created: 1 } : undefined;
    expect(appliedChanges(turns, "a", live)).toEqual({ changes: [], private: true });
    // Its batch not known at all: private, since something before was.
    expect(appliedChanges(turns, "a").private).toBe(true);
    expect(privateOutput(turns, "a")).toBe(true);
  });

  it("and nothing else is", () => {
    const turns = [applied(), run(1, "a"), { recipe: true, took: "a" }, applied({ private: true, dismissed: true }), run(2, "b", { source: "a" })];
    expect(appliedChanges(turns, "b").private).toBe(false);
    // A private turn after the batch doesn't reach back to it.
    expect(privateOutput([...turns, applied({ private: true })], "b")).toBe(false);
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
    const rest = { negative: "blurry", characters: ["alice"] };
    expect(briefPayload(emptyBrief(), "base", label, { baselinePrompt: "rain", baselineRest: rest })).toMatchObject({ baseline_negative: "blurry", baseline_characters: ["alice"] });
    expect(briefPayload(emptyBrief(), "base", label, { baselineRest: rest })).not.toHaveProperty("baseline_negative");
    const got = briefPayload(emptyBrief(), "base", label, { baselinePrompt: "rain, soft_lighting" });
    expect(got).toMatchObject({ baseline_prompt: "rain, soft_lighting", images: { "#1": "base" } });
    expect(got).not.toHaveProperty("comparisons");
    expect(briefPayload(emptyBrief(), "base", label)).not.toHaveProperty("images");
  });

  it("names the baseline's prompt from its own batch, else a trial's snapshot", () => {
    const form = (prompt: string) => ({ ...DEFAULT_FORM, prompt });
    expect(baselinePrompt([{ batch: { id: 1, created: 1, recipe: form("rain, soft"), outputs: ["base"] } }], "base")).toBe("rain, soft");
    expect(baselinePrompt([{ batch: { id: 7, created: 7, recipe: form("x"), outputs: ["t1"], trial } }], "base")).toBe("rain, soft_lighting");
    expect(baselinePrompt([], "base")).toBeUndefined();
    // Its negative and characters only from the recipe itself.
    expect(baselineRest([{ batch: { id: 1, created: 1, recipe: { ...form("rain"), negative: "blurry" }, outputs: ["base"] } }], "base")).toMatchObject({ negative: "blurry" });
    expect(baselineRest([{ batch: { id: 7, created: 7, recipe: form("x"), outputs: ["t1"], trial } }], "base")).toBeUndefined();
    // Never cut: too long, it isn't sent.
    expect(baselinePrompt([{ batch: { id: 1, created: 1, recipe: form("x, ".repeat(2001)), outputs: ["base"] } }], "base")).toBeUndefined();
  });
});

describe("the baseline's prompt before its batch settles", () => {
  const recipe = { ...DEFAULT_FORM, prompt: "rain, (fog:1.1)" };
  const running = { batch: { id: 1, created: 1, recipe } };
  const trialOn = (over: Partial<Trial["baseline"]>) => ({ batch: { id: 7, created: 7, recipe, trial: { ...trial, baseline: snap(over) } } });

  it("is its own recipe's, weights and all", () => {
    const live = (id: string) => id === "base" ? { id: 1, created: 1 } : undefined;
    expect(baselinePrompt([running, trialOn({ prompt: ["masterpiece", "rain", "fog:1.1"] })], "base", live)).toBe("rain, (fog:1.1)");
  });

  it("else a snapshot's as prompt text: weights in parens, names escaped, emoticons as they are", () => {
    expect(baselinePrompt([trialOn({ prompt: ["fog:1.1", ":3", ":3:1.2", "lamp_(object)", "lamp_(object):0.9", "2023", ">:("] })], "base"))
      .toBe("(fog:1.1), :3, (:3:1.2), lamp_\\(object\\), (lamp_\\(object\\):0.9), 2023, >:(");
  });

  it("never a cut one", () => {
    expect(baselinePrompt([trialOn({ missing: ["prompt cut to 200 terms"] })], "base")).toBeUndefined();
    expect(baselinePrompt([trialOn({ prompt: ["rain", "x".repeat(200)] })], "base")).toBeUndefined();
    expect(baselinePrompt([trialOn({ missing: ["seed"] })], "base")).toBe("rain, soft_lighting");
  });
});

describe("going back to the baseline", () => {
  const recipe: GenerateForm = { ...DEFAULT_FORM, prompt: "rain, soft", seed: { mode: "random", value: null }, count: 4, perRequest: 2 };
  const info = (over: Partial<BaselineInfo> = {}): BaselineInfo => ({
    state: "ok", recipe: snap(), batch: { id: 1, generator_id: "builtin", inputs: {}, seed: 5, images: 2, index: 1 }, ...over,
  });

  it("loads what the baseline ran with, never the branch's draft, its request again", () => {
    const got = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, created: 1, recipe, outputs: ["base"] } }], seed: 5, info: info() });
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
    const gone = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, created: 1, recipe, outputs: ["base"] } }], info: info({ state: "deleted" }) });
    expect(gone).toMatchObject({ state: "deleted", from: "turn" });
    expect(restoreBaseline({ baseline: "base", turns: [], info: info({ state: "hidden", batch: null }) })).toEqual({ from: "none", state: "hidden", exact: false });
  });

  it("is not exact without the seed, or without knowing the request's size", () => {
    const got = restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, created: 1, recipe, outputs: ["base"] } }] });
    expect(got).toMatchObject({ exact: false, form: { seed: { mode: "random" } } });
    const unset = { ...recipe, perRequest: null };
    expect(restoreBaseline({ baseline: "base", turns: [{ batch: { id: 1, created: 1, recipe: unset, outputs: ["base"] } }], seed: 5 }).exact).toBe(false);
  });
});

it("excludes private comparisons and saved comparisons of privately made images", () => {
  const label = (image: string) => "#" + image;
  const saved = [comparison({ first: "secret" }), comparison({ private: true }), comparison({ second: "visible" })];
  const got = comparisonsPayload(saved, 1, label, image => image === "secret");
  expect(got.comparisons).toHaveLength(1);
  expect(got.comparisons[0].second).toBe("#visible");
  expect(got.images).not.toHaveProperty("#secret");
});

it("knows an image or a batch a private turn made in any conversation, and what was built from it", () => {
  const threads = [{ turns: [] }, { turns: [
    { batch: { id: 1, created: 5, outputs: ["a"] } },
    { batch: { id: 2, created: 6, outputs: ["b"], private: true } },
    { batch: { id: 3, created: 7, outputs: ["c"], source: "b" } },
  ] }];
  expect(["a", "b", "c", "elsewhere"].map(image => madePrivately(threads, { image }))).toEqual([false, true, true, false]);
  expect(madePrivately(threads, { id: 2, created: 6 })).toBe(true);
  expect(madePrivately(threads, { id: 2, created: 99 })).toBe(false);
  // Its outputs not on the turn yet: Conversation was left before it settled.
  const left = [{ turns: [{ batch: { id: 1, created: 5 } }, { batch: { id: 4, created: 8, private: true } }] }];
  expect(madePrivately(left, { image: "d", batch: 4 })).toBe(true);
  expect(madePrivately(left, { image: "d", batch: 1 })).toBe(false);
  expect(madePrivately(left, { image: "elsewhere" })).toBe(false);
  // More seeds queued from the image view: no conversation lists them, what they are of tells.
  const image = (id: number, inputs = {}) => ({ image_id: "new", batch: { id, inputs } });
  expect(imageMadePrivately(left, image(9, { seeds: { of: "d", batch: 4 } }))).toBe(true);
  expect(imageMadePrivately(left, image(9, { seeds: { of: "x", batch: 1 } }))).toBe(false);
  expect(imageMadePrivately(left, image(4))).toBe(true);
});

it("goes by the mark on the batch or the image when no conversation knows it", () => {
  const batch = (inputs = {}) => ({ _id: 7, created_at: 9, inputs });
  expect(batchMadePrivately([], batch({ private: true }))).toBe(true);
  expect(batchMadePrivately([], batch())).toBe(false);
  expect(batchMadePrivately([{ turns: [{ batch: { id: 7, created: 9, private: true } }] }], batch())).toBe(true);
  expect(imageMadePrivately([], { image_id: "a", private: true, batch: null })).toBe(true);
  expect(imageMadePrivately([], { image_id: "a", private: false, batch: null })).toBe(false);
});
