import { describe, expect, it } from "vitest";
import type { GeneratorSetup, SeedGroup, TextInput } from "./generate";
import {
  canSave,
  checklist,
  defaultName,
  finalSlots,
  groupTicked,
  leaveOut,
  pickPrompt,
  pickStart,
  pickerOptions,
  readsWeights,
  setReadsWeights,
  tickGroup,
  workflowOrigin,
} from "./generatorSetup";

const input = (over: Partial<TextInput>): TextInput => ({
  path: ["1", "text"],
  class_type: "CLIPTextEncode",
  title: "Positive",
  text: "1girl",
  replaces_link: false,
  reaches: "positive",
  ...over,
});

const setup = (over: Partial<GeneratorSetup> = {}): GeneratorSetup => ({
  bases: null,
  bases_read: [],
  slots: {},
  proposed: {},
  strengths: [],
  found: { sampler: { node: "3", title: "KSampler" } },
  text_inputs: [
    input({ path: ["7", "text"], title: "Negative", reaches: "negative" }),
    input({ path: ["6", "text"] }),
    input({ path: ["31", "wildcard"], title: "FaceDetailer", reaches: null }),
  ],
  seeds: [],
  outputs: [{ node: "9", title: "Save Image", saves: true, prefix: "out" }],
  input_images: [],
  source: { kind: "image", image_id: "L:a.png", family: "f", family_name: "Portrait", workflow_sig: "s" },
  defaults: { base: "", negative: "" },
  offer: [],
  base_without: "",
  ...over,
});

describe("pickerOptions", () => {
  it("lists what reaches the side first and dims the rest with why", () => {
    const opts = pickerOptions(setup(), "positive");
    expect(opts.map((o) => [o.label, o.dim, o.hint])).toEqual([
      ["Positive", false, undefined],
      ["Negative", true, "Feeds the negative"],
      ["FaceDetailer", true, "Not used by the sampler"],
    ]);
    expect(opts[0].group).toBe("Reach the sampler's positive");
    expect(opts[1].group).toBe("Other text inputs");
  });

  it("lists everything plainly without a sampler", () => {
    const opts = pickerOptions(setup({ found: { sampler: null } }), "negative");
    expect(opts.every((o) => !o.dim && o.group === "Text inputs")).toBe(true);
  });

  it("marks a joined input", () => {
    const s = setup({ text_inputs: [input({ path: ["11", "text"], replaces_link: true })] });
    expect(pickerOptions(s, "positive")[0].detail).toBe("#11 text, joined");
  });
});

describe("pickPrompt", () => {
  it("overwrites a link only for a joined input", () => {
    const joined = pickPrompt({}, "positive", input({ path: ["11", "text"], replaces_link: true }));
    expect(joined).toMatchObject({ positive: ["11", "text"], replace_links: ["positive"] });
    const plain = pickPrompt(joined, "positive", input({ path: ["50", "text"] }));
    expect(plain).toMatchObject({ positive: ["50", "text"], replace_links: [] });
  });
});

describe("seed groups", () => {
  const g: SeedGroup = {
    value: 1,
    inputs: [
      { path: ["3", "seed"], value: 1, used_by: [] },
      { path: ["31", "seed"], value: 1, used_by: [] },
    ],
  };
  it("ticks and unticks a whole group, leaving others", () => {
    const on = tickGroup({ seeds: [["40", "seed"]] }, g, true);
    expect(groupTicked(on, g)).toBe(true);
    const off = tickGroup(on, g, false);
    expect(off.seeds).toEqual([["40", "seed"]]);
    expect(groupTicked(off, g)).toBe(false);
  });
});

describe("checklist", () => {
  it("blocks without prompts or a Save Image, notes the rest", () => {
    const items = checklist(setup({ outputs: [], input_images: [{ node: "72", title: "Load Image", image: "a.png" }] }), {});
    expect(items.map((i) => [i.label, i.ok])).toEqual([
      ["Positive prompt: choose a node", false],
      ["Negative prompt: choose a node", false],
      ["No Save Image node: add one in ComfyUI", false],
      ["No LoRA insertion point: LoRAs are off", true],
      ["No seed is randomized: every image repeats", true],
      ["Always uses its own input image: Load Image #72", true],
    ]);
    expect(canSave(items)).toBe(false);
  });

  it("is saveable with both prompts", () => {
    const items = checklist(setup(), {
      positive: ["6", "text"],
      negative: ["7", "text"],
      seeds: [["3", "seed"]],
      lora_model: ["4", 0],
    });
    expect(canSave(items)).toBe(true);
    expect(items.filter((i) => i.note)).toEqual([]);
  });

  it("blocks one input picked for both prompts, as the server does", () => {
    const items = checklist(setup(), { positive: ["6", "text"], negative: ["6", "text"] });
    expect(items.filter((i) => !i.ok).map((i) => i.label)).toEqual([
      "Positive and negative can't be the same input",
    ]);
  });
});

it("defaultName prefers the family, then the file", () => {
  expect(defaultName(setup())).toBe("Portrait");
  expect(defaultName(setup({ source: { kind: "upload", filename: "flow.json" } }))).toBe("flow");
  expect(defaultName(setup({ source: { kind: "upload", filename: null }, outputs: [] }))).toBe("Workflow");
});

it("defaultName falls back to the matched file, then the save prefix", () => {
  const img = { kind: "image" as const, image_id: "a", family: "f", family_name: null, workflow_sig: "s" };
  expect(defaultName(setup({ source: { ...img, file_name: "Portrait v3.json" } }))).toBe("Portrait v3");
  expect(defaultName(setup({ source: img, outputs: [{ node: "9", title: "Save", saves: true, prefix: "VPS/hires" }] }))).toBe("hires");
});

describe("missing models", () => {
  const s = setup({
    found: {
      sampler: { node: "3", title: "KSampler" },
      checkpoint: { path: ["4", "ckpt_name"], value: "old.safetensors", installed: false },
      loras: [
        { node: "8", name: "gone.safetensors", strength: 1, installed: false },
        { node: "9", name: "here.safetensors", strength: 1, installed: true },
      ],
    },
  });
  const base = { positive: ["6", "text"] as [string, string], negative: ["7", "text"] as [string, string] };
  it("blocks until the checkpoint is chosen in Generate and missing LoRAs are left out", () => {
    const labels = checklist(s, base).filter((i) => !i.ok).map((i) => i.label);
    expect(labels).toEqual([
      "Its checkpoint isn't on ComfyUI: choose one in Generate",
      "1 of its LoRAs isn't on ComfyUI: leave it out",
    ]);
    const fixed = leaveOut({ ...base, checkpoint: ["4", "ckpt_name"] }, "8", true);
    expect(fixed.drop_loras).toEqual(["8"]);
    expect(canSave(checklist(s, fixed))).toBe(true);
    expect(leaveOut(fixed, "8", false).drop_loras).toEqual([]);
  });
});

describe("finalSlots", () => {
  const lora = {
    loader: { node: "4", title: "Loader" },
    model: { ref: ["4", 0] as [string, number], title: "Loader" },
    clip: { ref: ["4", 1] as [string, number], title: "Loader" },
  };
  const slots = { positive: ["6", "text"] as [string, string], lora_model: ["1", 0] as [string, number], lora_clip: ["1", 1] as [string, number], lora_text: true };

  it("drops the LoRA refs with LoRAs off or no insertion point", () => {
    for (const out of [finalSlots(slots, false, lora), finalSlots(slots, true, undefined)]) {
      expect(out.lora_model).toBeUndefined();
      expect(out.lora_clip).toBeUndefined();
      expect(out.lora_text).toBe(true);
      expect(out.positive).toEqual(["6", "text"]);
    }
  });

  it("takes the insertion point's refs and drops prompt-text LoRAs with LoRAs on", () => {
    const out = finalSlots(slots, true, lora);
    expect(out.lora_model).toEqual(["4", 0]);
    expect(out.lora_clip).toEqual(["4", 1]);
    expect(out.lora_text).toBeUndefined();
    expect(finalSlots(slots, true, { ...lora, clip: null }).lora_clip).toBeNull();
  });

  it("leaves the input alone", () => {
    finalSlots(slots, false, lora);
    expect(slots.lora_model).toEqual(["1", 0]);
  });
});

it("workflowOrigin names the family, the matched file or the upload", () => {
  const img = { kind: "image" as const, image_id: "a", family: "f", family_name: null, workflow_sig: "s" };
  expect(workflowOrigin({ ...img, family_name: "Portrait" })).toBe("From Portrait");
  expect(workflowOrigin({ ...img, file_name: "Portrait v3" })).toBe("From Portrait v3");
  expect(workflowOrigin({ ...img, family_name: "", file_name: "my_flow.json" })).toBe("From my_flow.json");
  expect(workflowOrigin(img)).toBe("From an image");
  expect(workflowOrigin({ kind: "upload", filename: "flow.json" })).toBe("flow.json");
  expect(workflowOrigin({ kind: "upload", filename: null })).toBe("Uploaded file");
  expect(workflowOrigin(undefined)).toBeUndefined();
});

it("the weights switch follows the graph until the user says otherwise", () => {
  const told = (reads_weights?: boolean) => setup({ found: { sampler: null, reads_weights } });
  expect([true, false, undefined].map(r => readsWeights(told(r), {}))).toEqual([true, false, true]);
  const off = setReadsWeights(told(true), {}, false);
  expect(off).toEqual({ reads_weights: false });
  expect(readsWeights(told(true), off)).toBe(false);
  // Back to what the graph tells: nothing of the user's is kept.
  expect(setReadsWeights(told(true), off, true)).toEqual({});
  expect(setReadsWeights(told(false), {}, true)).toEqual({ reads_weights: true });
});

describe("a starting image", () => {
  const images = [{ node: "5", title: "Load Image", image: "a.png" }, { node: "6", title: "Mask", image: "b.png" }];
  const one = [{ path: ["3", "denoise"] as [string, string], title: "KSampler", value: 0.5 }];

  it("takes the only strength there is with the image, and both go together", () => {
    const s = setup({ input_images: images, strengths: one });
    const on = pickStart(s, {}, "5");
    expect(on).toEqual({ image: ["5", "image"], denoise: ["3", "denoise"] });
    expect(pickStart(s, on, null)).toEqual({});
  });

  it("asks where the strength goes when that isn't clear", () => {
    const s = setup({ input_images: images, strengths: [...one, { ...one[0], path: ["4", "denoise"] }] });
    const on = pickStart(s, {}, "5");
    expect(on).toEqual({ image: ["5", "image"] });
    const labels = checklist(s, on).map((i) => i.label);
    expect(labels).toContain("Starting image: choose where its strength goes");
    expect(labels.filter((l) => l.includes("input image"))).toHaveLength(1);
  });
});
