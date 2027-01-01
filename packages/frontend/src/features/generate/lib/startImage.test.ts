import { expect, test } from "vitest";
import type { BatchInputs, Generator, ModelProfiles, RemixDoc } from "./generate";
import { DEFAULT_FORM } from "./generateForm";
import { canGrow, formFromStart, scalesOf, scaleOf, sizeAt, startNote, startSize, startTarget, takesOf } from "./startImage";

const SIZED = { width: ["5", "width"], height: ["5", "height"] } as Generator["slots"];
const gen = (over: Partial<Generator>): Generator => ({
  _id: "builtin", name: "Built-in", kind: "builtin", ready: true, starts: "can",
  slots: { ...SIZED, checkpoint: ["4", "ckpt_name"], lora_model: ["4", 0] },
  sampling: { steps: 28 }, source: null, defaults: null, fixed: { checkpoint: null, size: null },
  checkpoint_default: null, test: null, bases: [], bases_set: false, ...over,
});
const builtin = gen({ bases: ["Illustrious"] });
const hires = gen({ _id: "hires", name: "Hi-res", kind: "custom", starts: "needs", bases: ["Illustrious"] });
const anima = gen({ _id: "anima", name: "Anima", kind: "custom", starts: "needs", bases: ["Anima"] });
const mine = gen({ _id: "mine", name: "Portrait", kind: "custom", bases: ["Illustrious"] });
const profiles = { checkpoints: [], loras: [], bases: [] } as unknown as ModelProfiles;

const doc: RemixDoc = {
  image_id: "L1:a.png", source: "a1111", workflow: null, seed: 42, batch: null,
  prompt: "maid", prompt_from: "image", negative: "lowres", characters: [], width: 832, height: 1216,
  sampling: { steps: 30, cfg: 5 }, checkpoint: "noob.safetensors", model: "noob", base: "Illustrious",
  loras: [{ name: "gone", strength: 0.8, installed: false }],
};
const image = { width: 832, height: 1216 };

test("the size keeps the image's shape, no larger than a megapixel", () => {
  expect(startSize(832, 1216)).toEqual({ width: 832, height: 1216 });
  expect(startSize(1664, 2432)).toEqual({ width: 848, height: 1240 });
  expect(startSize(null, 100)).toBeUndefined();
});

test("the sizes offered stop at what can be made, and say which one the draft is at", () => {
  expect(sizeAt({ width: 833, height: 1217 }, 1.3)).toEqual({ width: 1080, height: 1584 });
  const { all, on } = scalesOf(image, { width: 1248, height: 1824 });
  expect(all.map((o) => o.scale)).toEqual([1, 1.25, 1.5, 2, 3]);
  expect(on).toBe(1.5);
  expect(scalesOf({ width: 2048, height: 3072 }, image)).toMatchObject({ all: [{ scale: 1 }, { scale: 1.25 }], on: undefined });
});

test("Hires goes to a workflow set up for it, Image to image to the image's own", () => {
  const all = [builtin, anima, mine, hires];
  expect(startTarget(all, doc, mine, "hires", profiles)).toEqual({ target: hires, suits: true });
  expect(startTarget(all, doc, mine, "redraw", profiles)).toEqual({ target: mine, suits: true });
  expect(startTarget([builtin, anima], doc, undefined, "hires", profiles)).toEqual({ target: builtin, suits: true });
});

test("one that can't take its LoRAs, its size or its base model doesn't suit", () => {
  const plain = { ...hires, slots: { ...SIZED } };
  expect(startTarget([builtin, plain], doc, undefined, "hires", profiles)?.target).toBe(builtin);
  const fixed = { ...hires, slots: { lora_model: ["4", 0] as [string, number] } };
  expect(startTarget([fixed], doc, undefined, "hires", profiles)).toBeUndefined();
  expect(startTarget([fixed], doc, undefined, "redraw", profiles)?.target).toBe(fixed);
  expect(startTarget([builtin, anima], { ...doc, base: "Pony" }, undefined, "hires", profiles)).toEqual({ target: builtin, suits: false });
  expect(startTarget([anima], { ...doc, base: null }, undefined, "hires", profiles)).toEqual({ target: anima, suits: false });
  expect(startTarget([{ ...builtin, ready: false }], doc, undefined, "redraw", profiles)).toBeUndefined();
});

test("Hires brings the whole recipe to another workflow, a LoRA ComfyUI lacks included", () => {
  const f = formFromStart(doc, hires, false, "hires", image, DEFAULT_FORM);
  expect(f).toMatchObject({
    workflow: "hires", prompt: "maid", negative: "lowres", checkpoint: "noob.safetensors",
    sampling: { steps: 30 }, width: 1248, height: 1824, count: 1, perRequest: 1, remix: null,
    seed: { mode: "fixed", value: 42 }, start: { image: "L1:a.png", denoise: 0.35 },
  });
  expect(f.loras).toEqual([{ name: "gone", strength: 0.8, preset: null }]);
});

test("without its checkpoint, one of its base model stands in", () => {
  const checkpoints = [{ name: "pony.safetensors", base: "Pony" }, { name: "wai.safetensors", base: "Illustrious" }, { name: "unknown.safetensors", base: null }];
  const known = { ...profiles, checkpoints } as unknown as ModelProfiles;
  const lacking = { ...doc, checkpoint: null };
  expect(formFromStart(lacking, hires, false, "hires", image, DEFAULT_FORM, known).checkpoint).toBe("wai.safetensors");
  const mineFirst = { ...DEFAULT_FORM, checkpoint: "my.safetensors" };
  expect(formFromStart({ ...lacking, base: "Anima" }, builtin, false, "hires", image, mineFirst, known).checkpoint).toBe("my.safetensors");
});

test("a large image is only taken as far as can be made", () => {
  expect(formFromStart(doc, hires, false, "hires", { width: 2048, height: 3072 }, DEFAULT_FORM)).toMatchObject({ width: 2560, height: 3840 });
});

test("Image to image starts at the image's shape on a new seed", () => {
  expect(formFromStart(doc, builtin, false, "redraw", { width: 1664, height: 2432 }, DEFAULT_FORM)).toMatchObject({
    width: 848, height: 1240, seed: { mode: "random" }, start: { denoise: 0.5 },
  });
});

test("an image Moiré made keeps its composer, with what its workflow loaded itself", () => {
  const inputs = {
    base: "maid", positive_text: "maid <lora:typed:1>", negative_base: "", checkpoint: "noob.safetensors", sampling: { steps: 20 },
    loras: [{ name: "a/sent.safetensors", strength: 0.5 }], characters: [{ tag: "furina", label: "Furina", tags: [], lora: { name: "furina_v1.safetensors", strength: 1 } }],
    width: 832, height: 1216, seed: { mode: "fixed", value: 7 }, count: 4,
  } as unknown as BatchInputs;
  const batch = { id: 1, name: "x", auto_name: true, generator_id: "mine", inputs, seed: 9 } as RemixDoc["batch"];
  const loras = ["sent", "typed", "furina_v1", "baked"].map((name) => ({ name, strength: 1, installed: true }));
  const moved = formFromStart({ ...doc, batch, loras }, hires, false, "hires", image, DEFAULT_FORM);
  expect(moved.characters).toEqual(["furina"]);
  expect(moved.loras.map((l) => l.name)).toEqual(["a/sent.safetensors", "baked"]);
  expect(moved).toMatchObject({ seed: { value: 9 }, count: 1, sampling: { steps: 30 }, workflow: "hires" });
  const same = formFromStart({ ...doc, batch, loras }, mine, true, "hires", image, DEFAULT_FORM);
  expect(same.loras.map((l) => l.name)).toEqual(["a/sent.safetensors"]);
  expect(same.sampling).toEqual({ steps: 20 });
});

test("what the user is told", () => {
  expect(startNote(doc, true)).toBeNull();
  expect(startNote(doc, false)).toContain("set up for Illustrious");
  expect(startNote({ ...doc, base: null, model: null, checkpoint: null, prompt_from: "ai_tags" }, false)).toMatch(/which model made.*AI tags/);
  expect(startNote({ ...doc, checkpoint: null }, true)).toBe("ComfyUI doesn't have its checkpoint, noob.");
  expect(startNote({ ...doc, checkpoint: null }, true, "wai.safetensors")).toContain("The draft is on wai.");
});

test("the tries of an image, newest first, without what can't be shown", () => {
  const out = (image_id: string, over = {}) => ({ image_id, in_library: true, hidden: false, quarantined: false, ...over });
  const batch = (denoise: number, outputs: object[]) => ({ inputs: { start: { of: "L1:a.png", denoise } }, requests: [{ outputs }] }) as unknown as Parameters<typeof takesOf>[0][number];
  const all = takesOf([batch(0.5, [out("c"), out("d")]), undefined, batch(0.35, [out("a", { quarantined: true }), out("b"), out("x", { hidden: true }), out("y", { in_library: false })])]);
  expect(all.map((t) => [t.out.image_id, t.denoise])).toEqual([["d", 0.5], ["c", 0.5], ["b", 0.35]]);
});

test("without its checkpoint, the image's own workflow runs one of its base model too, and the note names that one", () => {
  const known = { checkpoints: [{ name: "wai.safetensors", base: "Illustrious" }, { name: "my.safetensors", base: "Anima" }], loras: [], bases: [] } as unknown as ModelProfiles;
  const lacking = { ...doc, checkpoint: null, model: "noob" };
  const f = formFromStart(lacking, mine, true, "redraw", image, { ...DEFAULT_FORM, checkpoint: "my.safetensors" }, known);
  expect(f.checkpoint).toBe("wai.safetensors");
  expect(startNote(lacking, true, f.checkpoint)).toContain("The draft is on wai.");
  expect(startNote(lacking, true, "noob.safetensors")).not.toContain("The draft is on");
});

test("on a checkpoint of another base model its LoRAs are kept, switched off, and its sampling isn't", () => {
  const known = { checkpoints: [{ name: "my.safetensors", base: "Anima", defaults: { steps: 12 } }], loras: [], bases: [] } as unknown as ModelProfiles;
  const f = formFromStart({ ...doc, checkpoint: null }, gen({}), false, "hires", image, { ...DEFAULT_FORM, checkpoint: "my.safetensors" }, known);
  expect(f).toMatchObject({ checkpoint: "my.safetensors", sampling: { steps: 12 }, loras: [{ name: "gone", off: "base" }] });
});

test("an image at the largest side can't be made larger", () => {
  expect(canGrow(image)).toBe(true);
  expect(canGrow({ width: 3328, height: 4864 })).toBe(false);
});

test("how much larger it was drawn, the steps of 8 left aside", () => {
  expect(scaleOf(832, 1248)).toBe(1.5);
  expect(scaleOf(833, 1040)).toBe(1.25);
  expect(scaleOf(833, 832)).toBeNull();
  expect(scaleOf(null, 832)).toBeNull();
});
