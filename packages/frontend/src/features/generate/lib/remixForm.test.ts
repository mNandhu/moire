import { describe, expect, it } from "vitest";
import { DEFAULT_FORM, toQueueBody } from "./generateForm";
import { loadDraft } from "./generateDraft";
import { formFromBatch, formFromRemix } from "./remixForm";
import type { BatchInputs, Generator, Preset, RemixDoc } from "./generate";

const builtin: Generator = {
  _id: "builtin",
  name: "Built-in",
  kind: "builtin",
  ready: true,
  starts: "can",
  slots: {},
  sampling: { sampler: "euler", steps: 28 },
  source: null,
  defaults: null,
  fixed: { checkpoint: null, size: null },
  checkpoint_default: null,
  test: null,
  bases: [],
  bases_set: false,
};

const custom: Generator = {
  ...builtin,
  _id: "g1",
  name: "Portrait",
  kind: "custom",
  slots: { positive: ["1", "text"], negative: ["2", "text"] },
  sampling: { steps: 40 },
};

const doc: RemixDoc = {
  image_id: "L1:a.png",
  source: "comfyui",
  workflow: { family: "fam", family_name: "Portrait", file_name: null, workflow_sig: "s" },
  prompt: "maid, smile",
  prompt_from: "image",
  negative: "lowres",
  characters: ["furina"],
  seed: 42,
  width: 832,
  height: 1216,
  sampling: { sampler: "euler", steps: 30, cfg: 5 },
  checkpoint: "noob.safetensors",
  model: "noob",
  base: null,
  loras: [{ name: "flat.safetensors", strength: 0.7, installed: true }],
  batch: null,
};

const current = { ...DEFAULT_FORM, checkpoint: "mine.safetensors", width: 1024, height: 1024, prompt: "old" };

describe("formFromRemix", () => {
  it("takes everything with the built-in", () => {
    const f = formFromRemix(doc, builtin, "same", current);
    expect(f.workflow).toBe("builtin");
    expect(f.prompt).toBe("maid, smile");
    expect(f.negative).toBe("lowres");
    expect(f.characters).toEqual(["furina"]);
    expect(f.checkpoint).toBe("noob.safetensors");
    expect([f.width, f.height]).toEqual([832, 1216]);
    expect(f.sampling).toEqual({ sampler: "euler", steps: 30, cfg: 5 });
    expect(f.loras).toEqual([{ name: "flat.safetensors", strength: 0.7, preset: null }]);
    expect(f.seed).toEqual({ mode: "fixed", value: 42 });
    expect(f.count).toBe(1);
    expect(f.remix).toEqual({ image: "L1:a.png", seed: 42 });
  });

  it("leaves a custom workflow its own LoRAs, checkpoint, size and sampling", () => {
    const f = formFromRemix(doc, custom, "new", current);
    expect(f.loras).toEqual([]);
    expect(f.checkpoint).toBe("mine.safetensors");
    expect([f.width, f.height]).toEqual([1024, 1024]);
    expect(f.sampling).toEqual({ steps: 30 });
    expect(f.seed).toEqual({ mode: "random", value: null });
    expect(f.remix).toEqual({ image: "L1:a.png", seed: null });
  });

  it("takes the image's checkpoint only into its own workflow, else the workflow's default", () => {
    const anima = { ...custom, slots: { ...custom.slots, checkpoint: ["86", "value"] }, checkpoint_default: "anima.safetensors" } as Generator;
    expect(formFromRemix(doc, anima, "new", current, true).checkpoint).toBe("noob.safetensors");
    expect(formFromRemix(doc, anima, "new", current).checkpoint).toBe("anima.safetensors");
    expect(formFromRemix(doc, { ...anima, checkpoint_default: null }, "new", current).checkpoint).toBe("mine.safetensors");
  });

  it("keeps the draft's checkpoint when ComfyUI lacks the image's", () => {
    expect(formFromRemix({ ...doc, checkpoint: null }, builtin, "new", current).checkpoint).toBe("mine.safetensors");
  });

  it("replays a Moiré batch with its own workflow, the whole request on the same seed", () => {
    const inputs = {
      base: "",
      extra: [],
      negative_base: "",
      negative_extra: [],
      checkpoint: "c",
      loras: [],
      width: 832,
      height: 1216,
      seed: { mode: "random", value: null },
      count: 8,
      per_request: 2,
      per_request_asked: 2,
      composer: { v: 2, prompt: "from batch", blocks: [] },
      positive_text: "",
      negative_text: "",
    } as unknown as BatchInputs;
    const batch = { id: 1, name: "B", auto_name: true, generator_id: "builtin", inputs, seed: 9, images: 2, index: 1 };
    const f = formFromRemix({ ...doc, batch }, builtin, "same", current);
    expect(f.prompt).toBe("from batch");
    expect(f.seed).toEqual({ mode: "fixed", value: 9 });
    expect(f.count).toBe(2);
    expect(f.perRequest).toBe(2);
    expect(f.remix).toEqual({ image: "L1:a.png", seed: 9 });
    // Another workflow: the image's values instead.
    expect(formFromRemix({ ...doc, batch }, custom, "same", current).prompt).toBe("maid, smile");
  });
});

describe("draft remix", () => {
  it("round-trips and drops a malformed one", () => {
    const store = (v: unknown) => ({ getItem: () => JSON.stringify(v) });
    expect(loadDraft(store({ remix: { image: "L1:a.png", seed: 3 } })).remix).toEqual({ image: "L1:a.png", seed: 3 });
    expect(loadDraft(store({ remix: { image: 4 } })).remix).toBeNull();
  });
});

const presets: Preset[] = [{ _id: "q", name: "Quality", kind: "positive", text: "masterpiece, best quality", updated_at: 0 }];

describe("formFromBatch", () => {
  const base = {
    base: "b",
    extra: ["x"],
    negative_base: "n",
    negative_extra: [],
    checkpoint: "c.safetensors",
    loras: [{ name: "l", strength: 0.5 }],
    width: 1024,
    height: 1024,
    seed: { mode: "fixed", value: 5 },
    count: 8,
    per_request: 2,
    positive_text: "b, x",
    negative_text: "n",
  } as BatchInputs;

  it("brings an old batch's text back as the Prompt", () => {
    const f = formFromBatch(base, null);
    expect(f).toMatchObject({ prompt: "b, x", negative: "n", count: 8, seed: { mode: "fixed", value: 5 }, name: null });
  });

  it("brings back the parts of a batch queued without a composer", () => {
    const inputs = {
      ...base, base: "", extra: [], negative_base: "", composer: null,
      positive: [{ kind: "text", role: "prefix", text: "masterpiece" }, { kind: "character" }, { kind: "embedding", name: "glow" }, { kind: "text", role: "prompt", text: "(swing, forest:1.1)" }],
      negative: [{ kind: "text", role: "prompt", text: "blurry" }],
    } as BatchInputs;
    const batch = { id: 1, name: "b", auto_name: false, generator_id: "builtin", inputs, seed: 5, images: 1, index: 0 };
    const text = { prompt: "masterpiece, embedding:glow, (swing, forest:1.1)", negative: "blurry", prefix: null, negativePreset: null };
    expect(formFromBatch(inputs, null)).toMatchObject(text);
    expect(formFromRemix({ ...doc, batch }, builtin, "same", current)).toMatchObject(text);
  });

  it("brings back every character, or the one an older batch had", () => {
    const one = { tag: "a", label: "A", tags: ["a"], lora: null };
    const two = { tag: "b", label: "B", tags: ["b"], lora: null };
    expect(formFromBatch({ ...base, character: one, characters: [one, two] }, null).characters).toEqual(["a", "b"]);
    expect(formFromBatch({ ...base, character: one }, null).characters).toEqual(["a"]);
  });

  // Queued before New character unescaped the name: no character has that
  // key now, so Generate would wait on it for good.
  const esc = "yuzuriha_\\(jigokuraku\\)";
  const escaped = {
    tag: esc,
    label: "yuzuriha \\(jigokuraku\\)",
    tags: [esc, "red_eyes"],
    lora: null,
    outfit: { id: "default", name: "Default", tags: ["kimono"] },
  };

  it("brings a character queued under a prompt-escaped name back under its own", () => {
    const f = formFromBatch(
      { ...base, characters: [escaped], composer: { v: 2, identityOff: { [esc]: ["red_eyes"] }, loraOff: [esc] } },
      null,
    );
    expect(f.characters).toEqual(["yuzuriha_(jigokuraku)"]);
    expect(Object.keys(f.outfits)).toEqual(["yuzuriha_(jigokuraku)"]);
    expect(f.identityOff).toEqual({ "yuzuriha_(jigokuraku)": ["red_eyes"] });
    expect(f.loraOff).toEqual(["yuzuriha_(jigokuraku)"]);
  });

  it("remixing an image of that batch does the same", () => {
    const batch = { id: 162, name: "b", auto_name: true, generator_id: "builtin", inputs: { ...base, characters: [escaped] }, seed: 5, images: 1, index: 0 };
    const f = formFromRemix({ ...doc, batch }, builtin, "same", current);
    expect(f.characters).toEqual(["yuzuriha_(jigokuraku)"]);
    expect(f.remix).toEqual({ image: doc.image_id, seed: 5 });
  });

  it("an image remixed from its own values unescapes its characters too", () => {
    const f = formFromRemix({ ...doc, characters: [esc, "yuzuriha_(jigokuraku)", "furina"] }, builtin, "new", current);
    expect(f.characters).toEqual(["yuzuriha_(jigokuraku)", "furina"]);
  });

  it("restores a layered batch's composer", () => {
    const sent = toQueueBody({ ...DEFAULT_FORM, prompt: "swing", prefix: { id: "q", text: "t" } }, "builtin", [], presets);
    const f = formFromBatch({ ...base, composer: sent.composer }, "Mine");
    expect(f).toMatchObject({ prompt: "swing", prefix: { id: "q", text: "t" }, name: "Mine" });
  });
});
