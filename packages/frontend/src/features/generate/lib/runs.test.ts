import { describe, expect, it } from "vitest";
import {
  experimentTiles, fitTiles, hiddenTiles, limitFor, markedPrompt, openSection, picked, readRuns, runAt, runInterval, runLine, runLocks, runOutputs, runShape, sameRecipe, stepChange, sweepSections, valueText, withPicked,
  type Run, type RunChange, type RunStage, type RunStep,
} from "./runs";
import { runHref } from "./runHref";
import { DEFAULT_FORM } from "./generateForm";

const change = (field: string, before: string | null, after: string | null, text = ""): RunChange => ({ field, before, after, text });
const step = (n: number, over: Partial<RunStep> = {}): RunStep => ({
  n, state: "done", parent: n ? 0 : null, baseline: n === 0, changes: [], change: [], data: {}, images: 1, batch_id: n + 1, image_id: `lib:${n}.png`, thumb_url: null,
  width: 832, height: 1216, seconds: 10, loading: false, error: null, progress: null, elapsed: null, created_at: 1, settled_at: 2, reading: null, checks: [], ...over,
});
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1", kind: "experiment", mode: "supervised", thread: "t", state: "running", reason: null, detail: "", goal: "More fog", generator: { _id: "builtin", name: null }, seed: 1, checkpoint: null,
  image_id: null, references: [], traits: [], allowed: [], locks: [], images: { used: 1, cap: 8 }, seconds: { used: 1, cap: 600 }, steps: [step(0)], stages: [], pick: null, held: null, unstopped: null,
  best: null, asking: null, summary: null, created_at: 1, ended_at: null, ...over,
});
const stage = (over: Partial<RunStage>): RunStage => ({ setting: "cfg", start: 6, values: [], base: null, pick: null, closer: false, of: null, begun: true, ...over });

describe("a thread's runs", () => {
  it("reads those it can, once each, oldest first", () => {
    expect(readRuns([{ id: "bbbbbbbb", at: 5, after: 2 }, { id: "aaaaaaaa", at: 1 }, { id: "bbbbbbbb", at: 9 }, { id: 4 }, null])).toEqual([{ id: "aaaaaaaa", at: 1 }, { id: "bbbbbbbb", at: 5, after: 2 }]);
    expect(readRuns([])).toBeUndefined();
    expect(readRuns("x")).toBeUndefined();
  });

  it("draws one after its turn, or the last before it once that is gone", () => {
    const turns = [{ id: 1 }, { id: 3 }, { id: 7 }];
    expect(runAt({ id: "a", at: 0 }, turns)).toBe(-1);
    expect(runAt({ id: "a", at: 0, after: 3 }, turns)).toBe(1);
    expect(runAt({ id: "a", at: 0, after: 5 }, turns)).toBe(1);
    expect(runAt({ id: "a", at: 0, after: 0 }, turns)).toBe(-1);
  });
});

it("reads a run again only while something may still come", () => {
  expect(runInterval(undefined)).toBe(false);
  expect(runInterval(run())).toBe(1000);
  expect(runInterval(run({ state: "waiting" }))).toBe(4000);
  expect(runInterval(run({ state: "ended" }))).toBe(false);
  // Ended, with an image not in the library yet.
  expect(runInterval(run({ state: "ended", steps: [step(0, { state: "made" })] }))).toBe(2000);
});

it("says why it isn't going on, with colour only for what needs the user", () => {
  expect(runLine(run())).toBeNull();
  expect(runLine(run({ state: "waiting", reason: "approve" }))).toBeNull();
  const needs = (reason: Run["reason"], detail = "") => runLine(run({ state: "paused", reason, detail }));
  expect(needs("user")).toEqual({ text: "Paused", needs: false });
  expect(needs("failures", "ComfyUI: out of memory.")).toEqual({ text: "Paused after two failed images: ComfyUI: out of memory", needs: true });
  for (const r of ["restart", "stalled", "provider", "comfyui", "outside"] as const) expect(needs(r)?.needs, r).toBe(true);
  const ended = (reason: Run["reason"]) => runLine(run({ state: "ended", reason }));
  expect(ended("budget")).toEqual({ text: "Ended, the image limit is up", needs: false });
  expect(ended("time")?.text).toBe("Ended, the time limit is up");
  expect(ended("stopped")?.text).toBe("Stopped");
  expect(ended("finished")?.text).toBe("Finished");
});

it("words a change and a value", () => {
  expect(stepChange(change("prompt", null, "heavy_fog"))).toBe("+heavy fog");
  expect(stepChange(change("prompt", null, "fog:1.2"))).toBe("+fog 1.2");
  expect(stepChange(change("prompt", "mist", null))).toBe("\u2212mist");
  expect(stepChange(change("prompt", "fog", "fog:1.2"))).toBe("fog 1 → 1.2");
  expect(stepChange(change("negative", "fog:1.2", "rain"))).toBe("Negative fog 1.2 → rain");
  expect(stepChange(change("cfg", "6", "7", "CFG 6 → 7"))).toBe("CFG 6 → 7");
  expect(valueText(6.5)).toBe("6.5");
  expect(valueText("SDXL/hazel_v1.safetensors")).toBe("hazel_v1");
  expect(valueText({ sampler: "euler_ancestral", scheduler: "karras" })).toBe("euler a karras");
  expect(valueText({ sampler: "euler", scheduler: "normal" })).toBe("euler");
});

it("takes the shape from the first step that has one", () => {
  expect(runShape(run()).shape).toBe("portrait");
  expect(runShape(run({ steps: [step(0, { width: null }), step(1, { width: 1216, height: 832 })] })).shape).toBe("landscape");
  expect(runShape(run({ steps: [step(0, { width: 1024, height: 1000 })] })).shape).toBe("square");
  expect(runShape(run({ steps: [] }))).toEqual({ ratio: 1, shape: "square" });
});

describe("an experiment's tiles", () => {
  const kinds = (r: Run) => experimentTiles(r).map(t => `${t.key} ${t.kind}`);
  it("keep one place for the next image while it is chosen, asked about and made", () => {
    expect(kinds(run())).toEqual(["s0 step", "s1 next"]);
    expect(kinds(run({ steps: [step(0), step(1, { state: "proposed" })], state: "waiting", held: { n: 1, change: [change("prompt", null, "mist")], positive: "", negative: null, before_positive: null, before_negative: null } }))).toEqual(["s0 step", "s1 held"]);
    expect(kinds(run({ steps: [step(0), step(1, { state: "queued", image_id: null })] }))).toEqual(["s0 step", "s1 step"]);
    expect(kinds(run({ steps: [step(0), step(1)], asking: { step: 1, against: 0 }, state: "waiting" }))).toEqual(["s0 step", "s1 step", "asked asked"]);
  });

  it("leave out skipped ones, and hold no place once the images are used", () => {
    expect(kinds(run({ steps: [step(0), step(1, { state: "skipped" })] }))).toEqual(["s0 step", "s2 next"]);
    expect(kinds(run({ images: { used: 8, cap: 8 } }))).toEqual(["s0 step"]);
    expect(kinds(run({ state: "paused" }))).toEqual(["s0 step"]);
  });

  it("number only images that were made", () => {
    expect(runOutputs(run({ steps: [step(0), step(1, { state: "queued" }), step(2, { image_id: null, state: "failed" }), step(3)] }))).toEqual(["lib:0.png", "lib:3.png"]);
  });
});

describe("a calibration's tiles", () => {
  const sweep = (over: Partial<Run> = {}) => run({
    kind: "sweep", stages: [stage({ values: [4, 8] }), stage({ setting: "steps", start: 28, values: [20], begun: false }), stage({ values: [7], closer: true, of: 0, base: 0, begun: false })],
    steps: [step(0), step(1, { data: { stage: 0, setting: "cfg", value: 4 } })], ...over,
  });
  it("have all values in their place from the start, in order of size", () => {
    const [cfg, ...rest] = sweepSections(sweep());
    expect(rest).toEqual([]);
    expect(cfg.tiles.map(t => [t.value, t.kind, !!t.now])).toEqual([[4, "step", false], [6, "step", true], [8, "planned", false]]);
  });

  it("take a closer look into the same row, and the last try of a value", () => {
    const s = sweep();
    s.stages[2].begun = true;
    s.steps.push(step(2, { state: "failed", data: { stage: 2, value: 7 } }), step(3, { data: { stage: 2, value: 7 } }));
    const [cfg] = sweepSections(s);
    expect(cfg.stages).toEqual([0, 2]);
    expect(cfg.tiles.map(t => t.value)).toEqual([4, 6, 7, 8]);
    expect(cfg.tiles[2].step?.n).toBe(3);
  });

  it("once ended show only what was tried, and what was picked", () => {
    const s = sweep({ state: "ended" });
    s.stages[0].pick = 1;
    expect(sweepSections(s)[0].tiles.map(t => t.value)).toEqual([4, 6]);
    expect(picked(s)).toEqual([{ setting: "cfg", value: 4 }]);
    // The one in use picked: kept.
    s.stages[0].pick = 0;
    expect(picked(s)).toEqual([{ setting: "cfg", value: 6 }]);
  });
});

describe("picking one", () => {
  const values = (r: Run, salt: string) => hiddenTiles(sweepSections(r)[0].tiles, salt);
  const five = (closer = false) => run({
    kind: "sweep", steps: [step(0)],
    stages: [stage({ values: [2, 4, 8, 10] }), ...(closer ? [stage({ values: [5, 7], closer: true, of: 0 })] : [])],
  });

  it("hides values under letters, shuffled the same way until hidden again", () => {
    const a = values(five(), "a");
    expect(a.map(t => t.caption)).toEqual(["A", "B", "C", "D", "E"]);
    expect(a.some(t => t.now)).toBe(false);
    expect(values(five(), "a")).toEqual(a);
    const orders = new Set(["a", "b", "c", "d", "e", "f"].map(salt => values(five(), salt).map(t => t.value).join()));
    expect(orders.size).toBeGreaterThan(3);
  });

  it("keeps the letters when a closer look adds to them", () => {
    const before = values(five(), "a"), after = values(five(true), "a");
    expect(after.slice(0, 5).map(t => [t.caption, t.value])).toEqual(before.map(t => [t.caption, t.value]));
    expect(new Set(after.slice(5).map(t => t.value))).toEqual(new Set([5, 7]));
  });

  it("is about the setting asked for, or the one being made, and none once picked", () => {
    expect(openSection(five())?.setting).toBe("cfg");
    const done = five();
    done.stages[0].pick = 0;
    expect(openSection(done)).toBeUndefined();
    expect(openSection({ ...five(), state: "ended" })).toBeUndefined();
    expect(openSection({ ...five(), state: "ended", pick: { stage: 0, steps: [], next: null, closer: {} } })?.setting).toBe("cfg");
  });

  it("makes the images as wide as the space lets all of them be", () => {
    const at = { gap: 10, under: 34, least: 200 };
    expect(fitTiles(5, 832 / 1216, 2400, 1000, at)).toEqual({ columns: 5, size: 472 });
    expect(fitTiles(4, 1216 / 832, 1300, 900, at).columns).toBe(2);
    // Too many to all fit: they scroll, no smaller than that.
    const many = fitTiles(12, 832 / 1216, 1000, 400, at);
    expect(many.columns).toBe(4);
    expect(many.size).toBeGreaterThanOrEqual(200);
  });
});

describe("the marked prompt", () => {
  const marks = (...a: Parameters<typeof markedPrompt>) => markedPrompt(...a).map(m => m.mark ? `[${m.mark} ${m.text}]` : m.text).join("");
  it("marks what comes in, spelled either way", () => {
    expect(marks("street, heavy fog, lamps", [change("prompt", null, "heavy_fog")], "prompt")).toBe("street, [added heavy fog], lamps");
    expect(marks("street, (fog:1.2)", [change("prompt", "fog", "fog:1.2")], "prompt")).toBe("street, [added (fog:1.2)]");
  });
  it("puts what goes out back in its old place, or at the end", () => {
    const out = [change("prompt", "mist", null)];
    expect(marks("street, lamps", out, "prompt", "street, mist, lamps")).toBe("street, [removed mist]lamps");
    expect(marks("street, lamps", out, "prompt")).toBe("street, lamps[removed mist]");
    expect(markedPrompt("street,  lamps", out, "prompt", "street, mist, lamps")
      .filter(m => m.mark !== "removed").map(m => m.text).join("")).toBe("street,  lamps");
  });
  it("marks only the field it shows", () => {
    expect(marks("fog", [change("negative", null, "fog")], "prompt")).toBe("fog");
  });
});

it("gives a time limit with room, and the composer section and tag locks", () => {
  expect(limitFor(null)).toBe(1800);
  expect(limitFor(10)).toBe(600);
  expect(limitFor(400)).toBe(1200);
  expect(limitFor(1e9)).toBe(240 * 60);
  expect(runLocks(["tag:lanterns", "Prompt", "Checkpoint"])).toEqual(["tag:lanterns", "Prompt"]);
  expect(runLocks(["tag:blurry", "Negative"])).toEqual(["tag:blurry", "Negative"]);
});

it("links to where a run is shown", () => {
  expect(runHref("r1", "t 1")).toBe("/generate?mode=conversation&thread=t%201&run=r1");
  expect(runHref("r1", null)).toBe("/generate?run=r1");
});

describe("the draft", () => {
  it("is still an image's recipe whatever its count and seed", () => {
    expect(sameRecipe(DEFAULT_FORM, { ...DEFAULT_FORM, count: 9, seed: { mode: "fixed", value: 12 } })).toBe(true);
    expect(sameRecipe(DEFAULT_FORM, { ...DEFAULT_FORM, prompt: "fog" })).toBe(false);
  });
  it("takes what was picked, on its checkpoint", () => {
    const got = withPicked(DEFAULT_FORM, [{ setting: "cfg", value: 4 }, { setting: "sampler", value: { sampler: "euler", scheduler: null } }], "a.safetensors");
    expect(got.sampling).toEqual({ ...DEFAULT_FORM.sampling, cfg: 4, sampler: "euler" });
    expect(got.checkpoint).toBe("a.safetensors");
    expect(withPicked(DEFAULT_FORM, [{ setting: "checkpoint", value: "b.safetensors" }], "a.safetensors").checkpoint).toBe("b.safetensors");
    expect(withPicked({ ...DEFAULT_FORM, checkpoint: "own" }, [], null).checkpoint).toBe("own");
  });
});
