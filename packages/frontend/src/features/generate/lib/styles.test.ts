import { describe, expect, it } from "vitest";
import type { Generator, ModelProfiles, Preset, Style } from "./generate";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { changesOf, changesText, draftOfForm, inStyle, leaveStyle, missingOf, styleOfImage, stylePresets, updateFrom, draftOfStyle, wordOf, wordsOfImage } from "./styles";

const profiles = {
  bases: [{ name: "IL", parent: null, defaults: { prefix: "q", negative: "n", steps: 28 } }, { name: "Anima", parent: null, defaults: {} }],
  checkpoints: [{ name: "fox.safetensors", base: "IL", set: false, defaults: {} }, { name: "sub/owl.safetensors", base: "IL", set: false, defaults: { steps: 33 } },
    { name: "crane.safetensors", base: "Anima", set: false, defaults: {} }],
  loras: [],
} as unknown as ModelProfiles;
const saved = [{ _id: "q", kind: "positive", name: "Quality", text: "masterpiece", updated_at: 0 }, { _id: "n", kind: "negative", name: "Short", text: "lowres", updated_at: 0 }] as Preset[];
const own = { sampler: "euler", scheduler: "normal", steps: 20, cfg: 7, clip_skip: 0 };
const gen = (id: string, over: Partial<Generator> = {}) =>
  ({ _id: id, name: id, kind: "builtin", ready: true, bases: [], slots: { checkpoint: "1", lora_model: "1" }, fixed: {}, sampling: own, ...over }) as unknown as Generator;
const builtin = gen("builtin");
const models = { checkpoints: ["fox.safetensors", "sub/owl.safetensors", "crane.safetensors"], loras: ["s/ink.safetensors", "fine.safetensors", "other.safetensors"], matching: [] };
const book = { profiles, presets: saved, own };
const ink: Style = {
  _id: "1", name: "Ink", checkpoint: "owl", loras: [{ name: "ink", strength: 0.3 }, { name: "fine", strength: 0.5 }],
  words: "inkk style, (soft light:1.2)", negative: "blurry", sampling: { steps: 40, cfg: 7 }, cover: null, workflow: null, images: 0, thumb_url: null, hidden_spans: { words: [], negative: [] },
};
const draft: GenerateForm = {
  ...DEFAULT_FORM, checkpoint: "fox.safetensors", prompt: "1girl, rain", characters: ["eula"], prefix: { id: "q", text: "masterpiece" }, negativePreset: { id: "n", text: "lowres" },
  sampling: { steps: 28, cfg: 9 }, loras: [{ name: "other.safetensors", strength: 1, preset: null }],
};
const world = { generators: [builtin], models, book };
const reading = { gen: builtin, presets: [...saved, ...stylePresets([ink])], loraPresets: [] };
const on = inStyle(draft, ink, world).form;

describe("inStyle", () => {
  it("sets all of the style and leaves the subject", () => {
    expect(on).toMatchObject({
      style: "1", checkpoint: "sub/owl.safetensors", prefix: { id: "style:1", text: ink.words }, negative: "blurry", negativePreset: null,
      loras: [{ name: "s/ink.safetensors", strength: 0.3 }, { name: "fine.safetensors", strength: 0.5 }], prompt: "1girl, rain", characters: ["eula"],
    });
    // What is the workflow's own isn't said, and a hand-set CFG goes.
    expect(on.sampling).toEqual({ steps: 40 });
    expect(changesOf(on, ink, reading)).toEqual([]);
  });

  it("leaves a negative and sampling that aren't its own to the checkpoint's defaults", () => {
    const plain = { ...ink, negative: null, sampling: null };
    const f = inStyle(draft, plain, world).form;
    expect(f.negativePreset?.id).toBe("n");
    expect(f.sampling).toEqual({ steps: 33, cfg: 9 });
    expect(changesOf({ ...f, negative: "more", sampling: {} }, plain, reading)).toEqual([]);
    // The last style's don't stay behind.
    const after = inStyle(on, { ...plain, _id: "2" }, { ...world, last: ink }).form;
    expect(after).toMatchObject({ negative: "", negativePreset: { id: "n" }, sampling: { steps: 33 }, style: "2" });
  });

  it("moves to a workflow that runs it, the style's own first", () => {
    const fixed = gen("fixed", { kind: "custom", slots: {} } as Partial<Generator>), anima = gen("anima", { kind: "custom", bases: ["Anima"] } as Partial<Generator>), mine = gen("mine", { kind: "custom" } as Partial<Generator>);
    const generators = [builtin, fixed, anima, mine];
    for (const workflow of ["fixed", "anima"]) expect(inStyle({ ...draft, workflow }, ink, { ...world, generators }).form.workflow).toBe("builtin");
    const r = inStyle({ ...draft, workflow: "fixed" }, { ...ink, workflow: "mine" }, { ...world, generators });
    expect([r.to?._id, r.form.workflow, r.form.checkpoint]).toEqual(["mine", "mine", "sub/owl.safetensors"]);
    expect(inStyle({ ...draft, workflow: "mine" }, ink, { ...world, generators }).to).toBeUndefined();
  });

  it("goes on starting as the draft does where it can, from text or from an image", () => {
    const fixed = gen("fixed", { kind: "custom", starts: "can", slots: {} }), second = gen("second", { kind: "custom", starts: "needs" });
    const r = inStyle({ ...draft, workflow: "fixed" }, { ...ink, workflow: "second" }, { ...world, generators: [fixed, second, builtin] });
    expect(r.to?._id).toBe("builtin");
    const needs = gen("needs", { kind: "custom", starts: "needs", slots: {} });
    expect(inStyle({ ...draft, workflow: "needs" }, ink, { ...world, generators: [builtin, needs, second] }).to?._id).toBe("second");
  });

  it("keeps the names of what isn't installed, and says so", () => {
    const gone = { ...ink, loras: [{ name: "lost", strength: 1 }] };
    expect(inStyle(draft, gone, world).form.loras[0].name).toBe("lost");
    expect(missingOf(gone, models)).toEqual({ checkpoint: false, loras: ["lost"] });
    expect(missingOf(gone, { checkpoints: [], loras: [], matching: [] }).loras).toEqual([]);
  });
});

it("keeps the switched-off LoRAs of a draft just saved as it", () => {
  const off = { name: "other.safetensors", strength: 1, preset: null, off: true };
  const f = { ...on, loras: [off, ...on.loras] };
  expect(inStyle(f, ink, { ...world, kept: true }).form.loras.slice(2)).toEqual([off]);
  expect(inStyle(f, ink, world).form.loras).toHaveLength(2);
});

describe("changesOf", () => {
  const of = (patch: Partial<GenerateForm>) => changesOf({ ...on, ...patch }, ink, reading);
  it("names each part that is otherwise", () => {
    expect(of({ checkpoint: "fox.safetensors" })).toEqual(["Checkpoint"]);
    expect(of({ loras: [...on.loras].reverse() })).toEqual([]);
    expect(of({ loras: on.loras.map((l, i) => (i ? { ...l, off: true } : l)) })).toEqual(["LoRAs"]);
    expect(of({ prefix: null })).toEqual(["Words"]);
    expect(of({ negative: "", sampling: { steps: 41 } })).toEqual(["Negative", "Sampling"]);
    expect(of({ prompt: "another", characters: [], width: 64 })).toEqual([]);
    expect(changesText(["Checkpoint"])).toBe("Checkpoint changed");
    expect(changesText(["A", "B", "C"])).toBe("A, B and C changed");
  });
});

describe("leaveStyle", () => {
  it("gives what is still the style's back to the defaults, and keeps the rest", () => {
    const f = leaveStyle({ ...on, negative: "mine", loras: [...on.loras, draft.loras[0]] }, ink, book);
    expect(f).toMatchObject({ style: null, checkpoint: "sub/owl.safetensors", prefix: { id: "q" }, negative: "mine", sampling: { steps: 33 }, prompt: "1girl, rain" });
    expect(f.loras.map((l) => l.name)).toEqual(["other.safetensors"]);
  });
});

it("brings the default prefix back after a style without words", () => {
  const bare = { ...ink, words: "" };
  expect(leaveStyle(inStyle(draft, bare, world).form, bare, book).prefix?.id).toBe("q");
});

describe("saving", () => {
  it("marks the words of a saved one the filter hides", () => {
    const d = draftOfStyle({ ...ink, words: "rain, fog", hidden_spans: { words: [[6, 9]], negative: [[0, 2]] } });
    expect(d.words.map((w) => !!w.hidden)).toEqual([false, true]);
    expect(d.negativeHidden).toBe(true);
  });

  it("takes the draft's look, its prompt's words there to add", () => {
    const d = draftOfForm({ ...draft, loras: [{ name: "ink", strength: 0.4, preset: { id: "p", text: "drips, 1girl" } }] }, reading);
    expect(d.words.map((w) => [w.label, w.on])).toEqual([["masterpiece", true], ["drips", true], ["1girl", true], ["rain", false]]);
    expect(d).toMatchObject({ checkpoint: "fox.safetensors", loras: [{ name: "ink", strength: 0.4 }], negative: "lowres", sampling: { sampler: "euler", steps: 28, cfg: 9 }, workflow: "builtin" });
  });

  it("updates what the style sets, and is then unchanged", () => {
    const f = { ...on, checkpoint: "fox.safetensors", sampling: { steps: 30 } };
    const next = { ...ink, ...updateFrom(f, ink, reading) } as Style;
    expect(next.checkpoint).toBe("fox.safetensors");
    expect(changesOf(f, next, reading)).toEqual([]);
    expect(updateFrom(f, { ...ink, negative: null, sampling: null }, reading)).not.toHaveProperty("negative");
  });

  it("reads a word's weight apart from it", () => {
    expect(wordOf("(soft_light:1.2)", true)).toEqual({ text: "(soft_light:1.2)", label: "soft light", weight: 1.2, on: true });
    expect(wordOf("fern \\(plant\\)", false)).toMatchObject({ label: "fern (plant)", weight: null });
    const words = wordsOfImage("(embedding:glow:0.8), (soft light:1.2), rain", { prompts: 2, sampling: {}, words: [{ term: "soft_light", weight: 1.2, style: true, seen: 2 }, { term: "fern_(plant)", weight: 1, style: false, seen: 1 }] });
    expect(words.map((w) => [w.text, w.label, w.on])).toEqual([["(embedding:glow:0.8)", "glow", true], ["(soft light:1.2)", "soft light", true], ["fern_\\(plant\\)", "fern (plant)", false]]);
  });

  it("knows an image's style by its models", () => {
    const loras = [{ name: "fine", strength: 0.5 }, { name: "ink", strength: 0.3 }];
    expect(styleOfImage({ model: "Owl.safetensors", loras }, [ink])).toBe(ink);
    expect(styleOfImage({ model: "owl", loras: [{ name: "ink", strength: 0.125 }] }, [{ ...ink, loras: [{ name: "ink", strength: 0.12 }] }])).toBeDefined();
    expect(styleOfImage({ model: "owl", loras: loras.slice(1) }, [ink])).toBeUndefined();
    expect(styleOfImage({ model: "owl", loras: [] }, [{ ...ink, loras: [] }])).toBeUndefined();
  });
});
