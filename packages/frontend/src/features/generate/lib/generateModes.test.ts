import { beforeEach, describe, expect, it } from "vitest";
import type { Generator, ModelProfiles } from "./generate";
import { freshForm, type GenerateForm } from "./generateForm";
import { fromImage, keepSetup, readSetups, switchMode, workflowsFor } from "./generateModes";
import { withStart } from "./startImage";

const gen = (over: Partial<Generator>): Generator => ({
  _id: "builtin", name: "Built-in", kind: "builtin", ready: true, starts: "can", bases: [], sampling: { steps: 20 }, fixed: {},
  slots: { checkpoint: ["4", "ckpt_name"], width: ["5", "width"], height: ["5", "height"] }, ...over,
} as unknown as Generator);
const builtin = gen({});
const plain = gen({ _id: "plain", name: "Plain", kind: "custom", starts: null });
const hires = gen({ _id: "hires", name: "Hi-res", kind: "custom", starts: "needs", bases: ["Illustrious"] });
const anima = gen({ _id: "anima", name: "Anima", kind: "custom", starts: "needs", bases: ["Anima"] });
const all = [builtin, plain, hires, anima];
const profiles = {
  bases: [{ name: "Illustrious", parent: null, defaults: {} }, { name: "Anima", parent: null, defaults: {} }],
  checkpoints: [{ name: "ill.safetensors", base: "Illustrious", defaults: {} }, { name: "anima.safetensors", base: "Anima", defaults: {} }],
  loras: [],
} as unknown as ModelProfiles;
const installed = ["ill.safetensors", "anima.safetensors"];
const draft = (over: Partial<GenerateForm> = {}): GenerateForm => ({ ...freshForm(), checkpoint: "ill.safetensors", prompt: "a pier", width: 832, height: 1216, ...over });
const to = (f: GenerateForm, side: "text" | "image", setups = readSetups(), id?: string) => switchMode(f, side, all, setups, installed, { profiles }, id);
const start = { image: "lib:a.png", denoise: 0.35 };

beforeEach(() => localStorage.clear());

describe("switchMode", () => {
  it("opens on the image workflow of the checkpoint's base model, the prompt with it", () => {
    expect(to(draft(), "image")).toMatchObject({ workflow: "hires", prompt: "a pier", checkpoint: "ill.safetensors", start: null, width: 832 });
    expect(to(draft({ checkpoint: "anima.safetensors" }), "image").workflow).toBe("anima");
  });

  it("keeps a workflow that can start from an image where none is made for it, and leaves one that can't", () => {
    const some = [builtin, plain, anima];
    expect(switchMode(draft(), "image", some, {}, installed, { profiles }).workflow).toBe("builtin");
    expect(switchMode(draft({ workflow: "plain" }), "image", some, {}, installed, { profiles }).workflow).toBe("builtin");
  });

  it("gives each mode back its workflow, size, image and sampling", () => {
    const manual = draft({ workflow: "plain", sampling: { steps: 33 } });
    keepSetup(manual, all);
    const image = { ...to(manual, "image"), start, width: 1248, height: 1824, sampling: { steps: 12 }, prompt: "a cove" };
    keepSetup(image, all);
    const back = to(image, "text");
    expect(back).toMatchObject({ workflow: "plain", width: 832, height: 1216, sampling: { steps: 33 }, start: null, prompt: "a cove" });
    expect(to(back, "image")).toMatchObject({ workflow: "hires", width: 1248, height: 1824, sampling: { steps: 12 }, start });
  });

  it("doesn't go back to a workflow that can't run the checkpoint picked since", () => {
    keepSetup(draft({ workflow: "hires", start }), all);
    expect(to(draft({ checkpoint: "anima.safetensors" }), "image")).toMatchObject({ workflow: "anima", start, checkpoint: "anima.safetensors" });
  });

  it("leaves a hires size behind when text was never set up", () => {
    const f = to(draft({ workflow: "hires", start, width: 1664, height: 2432 }), "text");
    expect(f).toMatchObject({ workflow: "builtin", start: null });
    expect(f.width * f.height).toBeLessThan(1.1 * 1024 * 1024);
  });

  it("opens on an image workflow before a checkpoint is picked, but guesses none for one whose base model isn't read yet", () => {
    expect(switchMode(draft({ checkpoint: null }), "image", all, {}, [], {}).workflow).toBe("hires");
    expect(switchMode(draft(), "image", all, {}, installed, {}).workflow).toBe("builtin");
  });

  it("brings text's setup back after the image was taken off", () => {
    keepSetup(draft({ workflow: "plain" }), all);
    const off = withStart(draft({ workflow: "builtin", start, width: 1248, height: 1824 }), null);
    expect(fromImage(off, all)).toBe(true);
    keepSetup(off, all);
    const back = to(off, "text");
    expect(back).toMatchObject({ workflow: "plain", width: 832, height: 1216 });
    expect(fromImage(back, all)).toBe(false);
  });

  it("goes to the one asked for", () => {
    expect(to(draft(), "image", {}, "anima").workflow).toBe("anima");
  });
});

it("offers text no workflow that needs an image, and images none that can't start from one", () => {
  const ids = (mode: "manual" | "image" | "conversation", chosen = "builtin") => workflowsFor(mode, all, chosen).map((g) => g._id);
  expect(ids("manual")).toEqual(["builtin", "plain"]);
  expect(ids("conversation", "hires")).toEqual(["builtin", "plain", "hires"]);
  expect(ids("image")).toEqual(["builtin", "hires", "anima"]);
});

it("tells a draft over an image by its image or its workflow", () => {
  expect(fromImage(draft(), all)).toBe(false);
  expect(fromImage(draft({ start }), all)).toBe(true);
  expect(fromImage(draft({ workflow: "hires" }), all)).toBe(true);
});

it("reads stored setups that are broken as none", () => {
  localStorage.setItem("moire.generate.modes", "{nope");
  expect(readSetups()).toEqual({});
  localStorage.setItem("moire.generate.modes", JSON.stringify({ image: { workflow: 4, start: { image: 1 } } }));
  expect(readSetups().image).toMatchObject({ workflow: "builtin", start: null });
});
