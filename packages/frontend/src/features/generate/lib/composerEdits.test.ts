import { describe, expect, it } from "vitest";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import {
  setCharacters,
  setOutfitPick,
  settleFresh,
  strikeCharacter,
  switchWorkflow,
  toggleIdentityOff,
  undoStrike,
  startFromImage, takeGuess, withPromptOf
} from "./composerEdits";
import type { Generator, ModelProfiles } from "./generate";
import type { OutfitPick } from "@/features/characters/lib/outfit";

const dress: OutfitPick = { id: "o1", name: "Dress", tags: ["red_dress", "hat"], dropped: [] };

describe("setOutfitPick", () => {
  it("wears the pick or nothing, and settles the character", () => {
    const f: GenerateForm = { ...DEFAULT_FORM, characters: ["a"], fresh: ["a"] };
    const on = setOutfitPick(f, "a", dress);
    expect(on.outfits).toEqual({ a: dress });
    expect(on.fresh).toEqual([]);
    expect(setOutfitPick(on, "a", null).outfits).toEqual({});
  });
});

describe("setCharacters", () => {
  it("drops what the others wore and struck, and marks the new one fresh", () => {
    const f: GenerateForm = {
      ...DEFAULT_FORM,
      characters: ["a", "b"],
      outfits: { a: dress, b: dress },
      identityOff: { a: ["x"], b: ["y"] },
      loraOff: ["a", "b"],
      fresh: ["b"],
    };
    const next = setCharacters(f, ["a", "c"]);
    expect(next.loraOff).toEqual(["a"]);
    expect(next.characters).toEqual(["a", "c"]);
    expect(next.outfits).toEqual({ a: dress });
    expect(next.identityOff).toEqual({ a: ["x"] });
    expect(next.fresh).toEqual(["c"]);
  });
});

describe("settleFresh", () => {
  const f: GenerateForm = { ...DEFAULT_FORM, characters: ["a", "b"], fresh: ["a", "b"], outfits: { b: dress } };

  it("starts a fresh character in the pick", () => {
    const next = settleFresh(f, "a", dress);
    expect(next.fresh).toEqual(["b"]);
    expect(next.outfits).toEqual({ a: dress, b: dress });
  });

  it("keeps an outfit chosen meanwhile, and leaves a settled one alone", () => {
    const other = { ...dress, id: "o2" };
    expect(settleFresh(f, "b", other).outfits.b).toBe(dress);
    const settled = settleFresh(f, "a", null);
    expect(settled.fresh).toEqual(["b"]);
    expect(settled.outfits).toEqual({ b: dress });
    expect(settleFresh(settled, "a", dress)).toBe(settled);
  });
});

describe("switchWorkflow", () => {
  const next = { ready: true, slots: {}, fixed: {}, defaults: { base: "1girl", negative: "bad" } } as Generator;

  it("drops the old graph's settings and fills an empty prompt", () => {
    const f: GenerateForm = { ...DEFAULT_FORM, sampling: { steps: 20 }, perRequest: 2, prompt: " ", negative: "mine" };
    const out = switchWorkflow(f, "g2", next);
    expect(out).toMatchObject({ workflow: "g2", sampling: {}, perRequest: null, prompt: "1girl", negative: "mine" });
    expect(switchWorkflow(f, "gone", undefined).prompt).toBe(" ");
  });

  it("starts an untested workflow on its own checkpoint, and keeps the pick on a tested one", () => {
    const f: GenerateForm = { ...DEFAULT_FORM, checkpoint: "sdxl.safetensors" };
    const anima = { ...next, ready: false, slots: { checkpoint: ["86", "value"] }, checkpoint_default: "anima.safetensors" } as Generator;
    const installed = ["anima.safetensors", "sdxl.safetensors"];
    expect(switchWorkflow(f, "g2", anima, installed).checkpoint).toBe("anima.safetensors");
    expect(switchWorkflow(f, "g2", { ...anima, ready: true }, installed).checkpoint).toBe("sdxl.safetensors");
    expect(switchWorkflow(f, "g2", anima, ["sdxl.safetensors"]).checkpoint).toBe("sdxl.safetensors");
  });
});

it("toggleIdentityOff strikes and brings back one identity tag", () => {
  const off = toggleIdentityOff(DEFAULT_FORM, "a", "red_eyes");
  expect(off.identityOff).toEqual({ a: ["red_eyes"] });
  expect(toggleIdentityOff(off, "a", "red_eyes").identityOff).toEqual({ a: [] });
});

describe("strikeCharacter", () => {
  const r = { tag: "a", identity: [{ tag: "red_eyes", dropped: false, added: false }] };
  const f: GenerateForm = { ...DEFAULT_FORM, characters: ["a"], outfits: { a: dress } };

  it("strikes identity and worn tags, and the undo brings them back", () => {
    const struck = strikeCharacter(f, r, ["red_eyes", "hat", "smile"]);
    expect(struck.identityOff).toEqual({ a: ["red_eyes"] });
    expect(struck.outfits.a.dropped).toEqual(["hat"]);
    const back = undoStrike(struck, r, ["red_eyes", "hat", "smile"], dress);
    expect(back.identityOff).toEqual({ a: [] });
    expect(back.outfits.a.dropped).toEqual([]);
  });

  it("leaves an outfit changed since the strike as it is", () => {
    const struck = strikeCharacter(f, r, ["hat"]);
    const other = { ...dress, id: "o2", dropped: ["hat"] };
    const swapped = { ...struck, outfits: { a: other } };
    expect(undoStrike(swapped, r, ["hat"], dress).outfits.a).toBe(other);
    expect(undoStrike(struck, r, ["hat"], undefined).outfits.a).toBe(struck.outfits.a);
  });
});

describe("a CivitAI image taken into Generate", () => {
  const from = { page: "https://civitai.com/images/1", thumb: "https://civitai.com/t/1.png", by: "someone" };
  const builtin = { _id: "builtin", kind: "builtin", ready: true, slots: { checkpoint: ["1", "a"], lora_model: ["1", "b"], width: ["1", "c"], height: ["1", "d"] }, fixed: {}, sampling: { sampler: "euler", steps: 20, cfg: 7 } } as unknown as Generator;
  const plain = { _id: "g2", kind: "custom", ready: true, slots: {}, fixed: { checkpoint: "own.safetensors" }, sampling: {} } as unknown as Generator;
  const profiles = {
    bases: [{ name: "Anima", parent: null, defaults: {} }, { name: "SDXL", parent: null, defaults: {} }],
    checkpoints: [{ name: "a.safetensors", base: "Anima", set: false, defaults: {} }, { name: "x.safetensors", base: "SDXL", set: false, defaults: {} }],
    loras: [{ stem: "civitai_4_ink", bases: ["Anima"], set: false }],
  } as unknown as ModelProfiles;
  const recipe = { prompt: "harbour", negative: "lowres", characters: [], width: 832, height: 1216, sampling: { steps: 24, scheduler: "karras" }, checkpoint: null, loras: [{ name: "civitai_4_ink.safetensors", strength: 0.8 }], lost: [] };
  const draft: GenerateForm = { ...DEFAULT_FORM, workflow: "g2", checkpoint: "x.safetensors", prompt: "mine", negative: "bad", prefix: { id: "p", text: "best" }, characters: ["a"] };

  it("moves to a workflow and a checkpoint its LoRAs work with, and takes only the settings that one has", () => {
    const { form, to } = startFromImage(recipe, from, draft, [builtin, plain], ["a.safetensors", "x.safetensors"], { profiles, presets: [] });
    expect(to).toBe(builtin);
    expect(form).toMatchObject({ workflow: "builtin", checkpoint: "a.safetensors", prompt: "harbour", negative: "lowres", prefix: null, characters: [], sampling: { steps: 24 }, from });
    expect(form.loras).toEqual([{ name: "civitai_4_ink.safetensors", strength: 0.8, preset: null }]);
  });

  it("takes the prompt alone, and leaves the rest of the draft", () => {
    const out = withPromptOf({ prompt: "<lora:ink:0.8>, harbour, <lora:b:1> dusk", negative: null }, from, draft);
    expect(out).toMatchObject({ prompt: "harbour, dusk", negative: "bad", prefix: null, checkpoint: "x.safetensors", characters: ["a"], from });
  });

  it("takes the characters the prompt names in place of the picked ones, in what it says they wear", () => {
    const f = { ...draft, outfits: { a: dress }, fresh: ["a"] };
    const out = withPromptOf({ prompt: "smile", negative: null, characters: ["hu_tao_(genshin_impact)"] }, from, f);
    expect(out).toMatchObject({ prompt: "smile", characters: ["hu_tao_(genshin_impact)"], outfits: {}, fresh: [] });
    expect(withPromptOf({ prompt: "", negative: null, characters: ["b"] }, from, f).prompt).toBe("");
  });
});

describe("takeGuess", () => {
  const f: GenerateForm = { ...DEFAULT_FORM, prompt: "1girl, hu tao \\(genshin impact\\), (red eyes:1.1), hat, smile" };
  const guess = { tag: "hu_tao_(genshin_impact)", by: "name" as const, words: ["hu_tao_(genshin_impact)", "hu_tao", "red_eyes"] };

  it("picks them, and what their block says leaves the prompt", () => {
    expect(takeGuess(f, guess)).toMatchObject({ prompt: "1girl, hat, smile", characters: [guess.tag], fresh: [guess.tag] });
  });

  it("leaves one from an image in what its prompt says, and a full or same cast as it is", () => {
    const from = { page: "p", thumb: "t", by: null };
    expect(takeGuess({ ...f, from }, guess).fresh).toEqual([]);
    const had = { ...f, characters: [guess.tag] };
    expect(takeGuess(had, guess)).toBe(had);
  });
});
