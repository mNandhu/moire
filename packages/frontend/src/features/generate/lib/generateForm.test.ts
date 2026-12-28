import { afterEach, describe, expect, it } from "vitest";
import {
  replaceCharacter,
  DEFAULT_BLOCKS,
  DEFAULT_COUNT_KEY,
  DEFAULT_FORM,
  defaultCount,
  freshForm,
  insertBlock,
  previewText,
  removeBlock,
  toParts,
  toEstimateBody,
  toQueueBody,
  toggleLoraOff,
  toggleWord,
  loraWords,
  wordsOf,
  fullNegative,
  type GenerateForm,
} from "./generateForm";
import { loadDraft, validLoras } from "./generateDraft";
import { formFromBatch } from "./remixForm";
import { samplingLabel, samplingOf } from "./sampling";
import type { BatchInputs, LoraPreset, Preset } from "./generate";

const presets: Preset[] = [
  { _id: "q", name: "Quality", kind: "positive", text: "masterpiece, best quality", updated_at: 0 },
  { _id: "n", name: "Neg", kind: "negative", text: "lowres", updated_at: 0 },
];

const draft = (d: unknown) => loadDraft({ getItem: () => JSON.stringify(d) });

describe("toQueueBody", () => {
  it("sends a fixed seed only when it has a value", () => {
    const body = toQueueBody({ ...DEFAULT_FORM, seed: { mode: "fixed", value: null } }, "builtin", [], presets);
    expect(body.seed).toEqual({ mode: "random", value: null });
    expect(toQueueBody({ ...DEFAULT_FORM, seed: { mode: "fixed", value: 7 } }, "builtin", [], presets).seed).toEqual({
      mode: "fixed",
      value: 7,
    });
  });
});

describe("layers", () => {
  const form: GenerateForm = {
    ...DEFAULT_FORM,
    prefix: { id: "q", text: "old text" },
    prompt: "(smile:1.2), swing",
    negativePreset: { id: "gone", text: "bad hands" },
    negative: "blurry",
  };

  it("sends parts in layer order, presets at their current text", () => {
    let blocks = insertBlock(form.blocks, 2, "embedding");
    const emb = blocks[2] as { id: string };
    blocks = blocks.map((b) => ("id" in b && b.id === emb.id ? { ...b, name: "pos/aesthetic" } : b));
    const { positive, negative } = toParts({ ...form, blocks }, presets);
    expect(positive).toEqual([
      { kind: "text", role: "prefix", label: "Quality", text: "masterpiece, best quality" },
      { kind: "character" },
      { kind: "embedding", name: "pos/aesthetic" },
      { kind: "text", role: "prompt", text: "(smile:1.2), swing" },
    ]);
    // A deleted preset still sends the text it had when picked.
    expect(negative[0]).toMatchObject({ text: "bad hands" });
    expect(previewText(positive, [["hu_tao_(genshin_impact)"]])).toBe(
      "masterpiece, best quality, hu_tao_\\(genshin_impact\\), embedding:pos/aesthetic, (smile:1.2), swing",
    );
    expect(removeBlock(blocks, emb.id)).toEqual(DEFAULT_BLOCKS);
  });
});

describe("style LoRAs", () => {
  const loraPresets: LoraPreset[] = [
    { _id: "g", stem: "niji", name: "glitch", text: "0__11Xx_illu, glitch", strength: 0.6, updated_at: 0 },
  ];
  const form: GenerateForm = {
    ...DEFAULT_FORM,
    prompt: "swing",
    loras: [
      { name: "niji.safetensors", strength: 0.6, preset: { id: "g", text: "old" } },
      { name: "detail.safetensors", strength: 0.5, preset: null },
      { name: "gone.safetensors", strength: 1, preset: { id: "x", text: "flat color" } },
    ],
  };

  it("sends each LoRA's words where the Style layer sits, and the LoRAs without presets", () => {
    const body = toQueueBody(form, "builtin", [], presets, loraPresets);
    expect(body.positive.slice(-2)).toEqual([
      { kind: "text", role: "prompt", text: "swing" },
      { kind: "text", role: "style", text: "0__11Xx_illu, glitch, flat color" },
    ]);
    expect(body.loras[0]).toEqual({ name: "niji.safetensors", strength: 0.6 });
  });

  it("brings the presets back with the batch", () => {
    const sent = toQueueBody(form, "builtin", [], presets, loraPresets);
    const f = formFromBatch({ ...({} as BatchInputs), ...sent, seed: sent.seed, composer: sent.composer } as BatchInputs, null);
    expect(f.loras.map((l) => l.preset?.id ?? null)).toEqual(["g", null, "x"]);
  });

  it("brings a character's batch-only strikes back with the batch", () => {
    const struck = { ...form, characters: ["a"], identityOff: { a: ["red_eyes"] } };
    const sent = toQueueBody(struck, "builtin", [{ tag: "a", label: "A", tags: ["a"], lora: null }], presets, loraPresets);
    const f = formFromBatch({ ...({} as BatchInputs), ...sent, seed: sent.seed, composer: sent.composer } as BatchInputs, null);
    expect(f.identityOff).toEqual({ a: ["red_eyes"] });
  });

  it("keeps a draft's presets", () => {
    expect(draft({ loras: form.loras }).loras).toEqual(form.loras);
  });

  const switched: GenerateForm = {
    ...form,
    loras: form.loras.map((l, i) => (i === 0 ? { ...l, off: true } : l)),
    characters: ["a"],
    loraOff: ["a"],
  };

  it("sends neither a switched-off LoRA nor its words", () => {
    const body = toQueueBody(switched, "builtin", [], presets, loraPresets);
    expect(body.loras.map((l) => l.name)).toEqual(["detail.safetensors", "gone.safetensors"]);
    expect(body.positive[body.positive.length - 1]).toEqual({ kind: "text", role: "style", text: "flat color" });
  });

  it("brings switched-off LoRAs back with the batch and the draft, still off", () => {
    const sent = toQueueBody(switched, "builtin", [{ tag: "a", label: "A", tags: ["a"], lora: null }], presets, loraPresets);
    const f = formFromBatch({ ...({} as BatchInputs), ...sent, seed: sent.seed, composer: sent.composer } as BatchInputs, null);
    // Back in its place, first.
    expect(f.loras.map((l) => [l.name, !!l.off, l.preset?.id ?? null])).toEqual([
      ["niji.safetensors", true, "g"],
      ["detail.safetensors", false, null],
      ["gone.safetensors", false, "x"],
    ]);
    expect(f.loraOff).toEqual(["a"]);
    const d = draft({ loras: switched.loras, characters: ["a", "b"], loraOff: ["a", "z"] });
    expect(d.loras[0].off).toBe(true);
    expect(d.loraOff).toEqual(["a"]);
  });

  it("switches a character's LoRA off and back on", () => {
    const f = toggleLoraOff({ ...DEFAULT_FORM, characters: ["a"] }, "a");
    expect(f.loraOff).toEqual(["a"]);
    expect(toggleLoraOff(f, "a").loraOff).toEqual([]);
  });
});

it("replaceCharacter changes, removes, and never shows a tag twice", () => {
  expect(replaceCharacter(["a", "b", "c"], 1, "x")).toEqual(["a", "x", "c"]);
  expect(replaceCharacter(["a", "b", "c"], 1, null)).toEqual(["a", "c"]);
  // Picking "a" on row 2 moves it there.
  expect(replaceCharacter(["a", "b", "c"], 2, "a")).toEqual(["b", "a"]);
});

describe("sampling", () => {
  it("round-trips through the queue body, a batch and the draft", () => {
    const form = { ...DEFAULT_FORM, sampling: { sampler: "dpmpp_2m", steps: 20 } };
    const sent = toQueueBody(form, "builtin", [], presets);
    expect(sent.sampling).toEqual({ sampler: "dpmpp_2m", steps: 20 });
    const f = formFromBatch({ ...({} as BatchInputs), ...sent, seed: sent.seed } as BatchInputs, null);
    expect(f.sampling).toEqual({ sampler: "dpmpp_2m", steps: 20 });
    expect(draft({ sampling: { steps: 20, cfg: "x", junk: 1 } }).sampling).toEqual({ steps: 20 });
    expect(samplingOf({ steps: 20.5, cfg: 31 })).toEqual({});
    expect(samplingLabel({ scheduler: "sgm_uniform" })).toBe("sgm uniform scheduler");
    expect(draft({}).sampling).toEqual({});
    expect(toQueueBody({ ...DEFAULT_FORM, perRequest: 2 }, "builtin", [], presets).per_request).toBe(2);
    expect(draft({ perRequest: 3 }).perRequest).toBe(3);
    expect(draft({ perRequest: 100 }).perRequest).toBeNull();
    const back = formFromBatch({ ...({} as BatchInputs), ...sent, per_request: 2, per_request_asked: null } as BatchInputs, null);
    expect(back.perRequest).toBeNull();
    expect(samplingOf(null)).toEqual({});
  });
});


describe("toEstimateBody", () => {
  it("keeps only what decides how long a batch takes", () => {
    const f = { ...DEFAULT_FORM, prompt: "1girl", count: 6, perRequest: 2, checkpoint: "a.safetensors" };
    expect(toEstimateBody(f, "builtin")).toEqual({
      generator_id: "builtin",
      checkpoint: "a.safetensors",
      sampling: DEFAULT_FORM.sampling,
      width: DEFAULT_FORM.width,
      height: DEFAULT_FORM.height,
      count: 6,
      per_request: 2,
    });
  });
});

it("reads the negative as sent: the preset's text, then the extra", () => {
  expect(fullNegative({ negativePreset: { id: "n", text: "lowres" }, negative: "blurry" })).toBe("lowres, blurry");
  expect(fullNegative({ negativePreset: null, negative: "blurry" })).toBe("blurry");
  expect(fullNegative({ negativePreset: null, negative: "" })).toBe("");
});

describe("default Images", () => {
  afterEach(() => localStorage.removeItem(DEFAULT_COUNT_KEY));
  it("is Settings' number for a new draft, the built-in when unset or unusable", () => {
    expect(freshForm().count).toBe(DEFAULT_FORM.count);
    localStorage.setItem(DEFAULT_COUNT_KEY, "12");
    expect(freshForm().count).toBe(12);
    expect(loadDraft(null).count).toBe(12);
    for (const bad of ["0", "9999", "x", "2.5"]) {
      localStorage.setItem(DEFAULT_COUNT_KEY, bad);
      expect(defaultCount()).toBe(DEFAULT_FORM.count);
    }
  });
  it("leaves a saved draft's own count", () => {
    localStorage.setItem(DEFAULT_COUNT_KEY, "12");
    expect(loadDraft({ getItem: () => JSON.stringify({ count: 3 }) }).count).toBe(3);
  });
});

describe("a LoRA's struck words", () => {
  const lora = (text: string, struck?: string[]) => ({ name: "ink", strength: 1, preset: { id: "p", text }, struck });
  it("splits at the commas between words only", () => {
    expect(wordsOf(lora("ink, fern \\(a, b\\), (soft, wet:1.2),, ink"), [])).toEqual(["ink", "fern \\(a", "b\\)", "(soft, wet:1.2)"]);
  });
  it("sends the preset as written until one is struck", () => {
    expect(loraWords(lora("ink,  coat,"), [])).toBe("ink,  coat,");
    expect(loraWords(lora("ink,  coat, hat", ["coat", "gone"]), [])).toBe("ink, hat");
  });
  it("strikes a word and brings it back", () => {
    const off = toggleWord(lora("ink, coat"), "coat");
    expect(off.struck).toEqual(["coat"]);
    expect(toggleWord(off, "coat").struck).toBeUndefined();
  });
  it("comes back with the draft and with a batch", () => {
    const l = { ...lora("ink, coat", ["coat"]), off: true };
    expect(validLoras([l])[0].struck).toEqual(["coat"]);
    const f = { ...DEFAULT_FORM, checkpoint: "c", loras: [lora("ink, coat", ["coat"]), { ...l, name: "two" }] };
    const body = toQueueBody(f, "builtin", [], [], []);
    expect(body.positive.find((p) => p.role === "style")?.text).toBe("ink");
    const back = formFromBatch({ ...body, seed: { mode: "fixed", value: 1 } } as never, null);
    expect(back.loras.map((x) => [x.name, x.struck, x.off])).toEqual([["ink", ["coat"], undefined], ["two", ["coat"], true]]);
  });
});
