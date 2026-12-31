import { describe, expect, it } from "vitest";
import baseFits from "../../../../../backend/tests/fixtures/mirrored/base_fits.json";
import { baseOf, defaultsOf, fitLoras, fits, fittingCheckpoint, followDefaults, goingWith, loraFor, sentLora, switchCheckpoint, withLora, withPatch, type Book } from "./baseModels";
import { startOnCheckpoint, startWithLora, switchWorkflow } from "./composerEdits";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import type { Generator, ModelProfiles, Preset, Recipe } from "./generate";

const base = (name: string, parent: string | null = null, defaults = {}) => ({ name, parent, defaults });
const profiles = {
  bases: [
    base("SDXL", null, { steps: 20 }),
    base("Illustrious", "SDXL", { prefix: "quality", steps: 28, cfg: 5 }),
    base("NoobAI", "Illustrious"),
    base("Anima", null, { cfg: 4, sampler: "er_sde" }),
  ],
  checkpoints: [
    { name: "fox_il.safetensors", base: "Illustrious", set: false, defaults: {} },
    { name: "hare_il.safetensors", base: "Illustrious", set: false, defaults: { cfg: 6, negative: "short" } },
    { name: "owl_noob.safetensors", base: "NoobAI", set: false, defaults: {} },
    { name: "crane_anima.safetensors", base: "Anima", set: false, defaults: {} },
    { name: "mystery.safetensors", base: null, set: false, defaults: {} },
  ],
  loras: [
    { stem: "ink", bases: ["Anima"], set: false },
    { stem: "flat", bases: ["SDXL"], set: false },
    { stem: "any", bases: [], set: false },
  ],
} as unknown as ModelProfiles;
const presets = [
  { _id: "quality", kind: "positive", name: "Quality", text: "masterpiece" },
  { _id: "short", kind: "negative", name: "Short", text: "lowres" },
] as unknown as Preset[];
const own = { sampler: "euler", scheduler: "normal", steps: 25, cfg: 7 };
const book: Book = { profiles, presets, own };
const form = (f: Partial<GenerateForm> = {}): GenerateForm => ({ ...DEFAULT_FORM, checkpoint: "mystery.safetensors", ...f });
const lora = (name: string, off?: boolean | "base") => ({ name: `${name}.safetensors`, strength: 1, preset: null, ...(off === undefined ? {} : { off }) });

describe("goingWith", () => {
  const checkpoints = profiles.checkpoints.map((c) => c.name), loras = ["style/ink.safetensors", "flat.safetensors", "any.safetensors"];
  it("lists what is known to run with a base model, built on it or under it", () => {
    expect(goingWith(["Illustrious"], checkpoints, loras, profiles)).toEqual({
      checkpoints: ["fox_il.safetensors", "hare_il.safetensors", "owl_noob.safetensors"], loras: ["flat.safetensors"],
    });
    expect(goingWith(["Anima"], checkpoints, loras, profiles)).toEqual({ checkpoints: ["crane_anima.safetensors"], loras: ["style/ink.safetensors"] });
  });
  it("lists nothing for a model nothing is known of", () => {
    expect(goingWith([], checkpoints, loras, profiles)).toEqual({ checkpoints: [], loras: [] });
  });
});

describe("fits", () => {
  it("takes what is built on a supported base model, not the other way round", () => {
    expect(fits(["SDXL"], "NoobAI", profiles)).toBe(true);
    expect(fits(["Illustrious"], "NoobAI", profiles)).toBe(true);
    expect(fits(["NoobAI"], "Illustrious", profiles)).toBe(false);
    expect(fits(["SDXL"], "Anima", profiles)).toBe(false);
  });
  it("holds nothing against what isn't known", () => {
    expect(fits([], "Anima", profiles)).toBe(true);
    expect(fits(["SDXL"], null, profiles)).toBe(true);
    expect(fits(["Mine"], "Mine", profiles)).toBe(true);
  });
});

describe("defaultsOf", () => {
  it("is a checkpoint's own over its base model's, never the one below that", () => {
    expect(defaultsOf("hare_il.safetensors", profiles)).toEqual({ prefix: "quality", steps: 28, cfg: 6, negative: "short" });
    expect(defaultsOf("owl_noob.safetensors", profiles)).toEqual({});
    expect(defaultsOf(null, profiles)).toEqual({});
  });
});

describe("switchCheckpoint", () => {
  it("brings a checkpoint's defaults and takes the last one's away", () => {
    const il = switchCheckpoint(form(), "hare_il.safetensors", book);
    expect(il.prefix).toEqual({ id: "quality", text: "masterpiece" });
    expect(il.negativePreset?.id).toBe("short");
    expect(il.sampling).toEqual({ steps: 28, cfg: 6 });
    const anima = switchCheckpoint(il, "crane_anima.safetensors", book);
    expect(anima.prefix).toBeNull();
    expect(anima.negativePreset).toBeNull();
    expect(anima.sampling).toEqual({ sampler: "er_sde", cfg: 4 });
    expect(switchCheckpoint(anima, "mystery.safetensors", book).sampling).toEqual({});
  });
  it("keeps what the user changed", () => {
    const il = switchCheckpoint(form(), "fox_il.safetensors", book);
    const mine = { ...il, prefix: { id: "own", text: "sketch" }, sampling: { ...il.sampling, steps: 40 } };
    const next = switchCheckpoint(mine, "crane_anima.safetensors", book);
    expect(next.prefix?.id).toBe("own");
    expect(next.sampling).toEqual({ steps: 40, sampler: "er_sde", cfg: 4 });
  });
  it("leaves the LoRAs alone on the same base model, one made for another included", () => {
    const f = form({ checkpoint: "fox_il.safetensors", loras: [lora("ink"), lora("flat")] });
    const next = switchCheckpoint(f, "hare_il.safetensors", book);
    expect(next.loras).toEqual(f.loras);
    // A base model of its own is another matter.
    expect(switchCheckpoint(next, "crane_anima.safetensors", book).loras.map((l) => l.off)).toEqual([undefined, "base"]);
    expect(switchCheckpoint(form({ ...f, checkpoint: "crane_anima.safetensors" }), "fox_il.safetensors", book).loras[0].off).toBe("base");
  });
  it("sets nothing the workflow doesn't let Moiré set", () => {
    expect(switchCheckpoint(form(), "crane_anima.safetensors", { ...book, own: { steps: 25 } }).sampling).toEqual({});
  });
  it("changes the checkpoint alone before the profiles are read", () => {
    expect(switchCheckpoint(form(), "fox_il.safetensors", {})).toEqual(form({ checkpoint: "fox_il.safetensors" }));
  });
});

it("a default changed on the Models page is followed where it still stood", () => {
  const f = form({ sampling: { steps: 28, cfg: 9 } });
  expect(followDefaults(f, { steps: 28, cfg: 5 }, { steps: 30, cfg: 4 }, book).sampling).toEqual({ steps: 30, cfg: 9 });
});

describe("fitLoras", () => {
  it("switches off what doesn't fit and brings only that back", () => {
    const off = fitLoras([lora("ink"), lora("flat", true), lora("any")], "Illustrious", profiles);
    expect(off.map((l) => l.off)).toEqual(["base", true, undefined]);
    expect(fitLoras(off, "Anima", profiles).map((l) => l.off)).toEqual([undefined, true, undefined]);
  });
});

describe("a workflow's base models", () => {
  const gen = { _id: "g", bases: ["Anima"], ready: true, slots: { checkpoint: ["1", "x"] }, fixed: {}, sampling: own } as unknown as Generator;
  const installed = profiles.checkpoints.map((c) => c.name).reverse();
  it("moves off a checkpoint it can't take, to one known to fit", () => {
    expect(fittingCheckpoint("fox_il.safetensors", gen, installed, profiles)).toBe("crane_anima.safetensors");
    expect(fittingCheckpoint("mystery.safetensors", gen, installed, profiles)).toBe("mystery.safetensors");
    expect(fittingCheckpoint("fox_il.safetensors", gen, ["fox_il.safetensors"], profiles)).toBe("fox_il.safetensors");
  });
  it("brings the checkpoint's defaults and LoRAs along", () => {
    const next = switchWorkflow(form({ checkpoint: "fox_il.safetensors", loras: [lora("flat")] }), "g", gen, installed, { profiles, presets });
    expect(next.checkpoint).toBe("crane_anima.safetensors");
    expect(next.sampling).toEqual({ sampler: "er_sde", cfg: 4 });
    expect(next.loras[0].off).toBe("base");
  });
});

describe("loraFor", () => {
  const of = (stem: string | null, bases: string[], file: string | null = `${stem}.safetensors`) => ({ stem, file: stem && file, bases });
  const a = of("girl_il", ["Illustrious"]), b = of("girl_anima", ["Anima"]);
  const r = { lora: a, loras: [a, b] } as unknown as Pick<Recipe, "lora" | "loras">;
  it("is the one made for the checkpoint", () => {
    expect(loraFor(r, "Anima", profiles).lora?.stem).toBe("girl_anima");
    expect(loraFor(r, "NoobAI", profiles).lora?.stem).toBe("girl_il");
    expect(sentLora(r, null, profiles)?.stem).toBe("girl_il");
  });
  it("shows one that doesn't fit but never sends it", () => {
    const only = { lora: a, loras: [a] } as unknown as typeof r;
    expect(loraFor(only, "Anima", profiles)).toEqual({ lora: a, misfit: ["Illustrious"] });
    expect(sentLora(only, "Anima", profiles)).toBeNull();
  });
  it("is the nearest base model's, or none where that says none", () => {
    const xl = of("girl_xl", ["SDXL"]), any = of(null, []);
    const rows = (...loras: unknown[]) => ({ lora: a, loras }) as unknown as typeof r;
    expect(sentLora(rows(xl, a), "NoobAI", profiles)?.stem).toBe("girl_il");
    expect(sentLora(rows(xl, a), "SDXL", profiles)?.stem).toBe("girl_xl");
    expect(loraFor(rows(xl, a, of(null, ["NoobAI"])), "NoobAI", profiles)).toEqual({ lora: null, misfit: null });
    expect(loraFor(rows(a, any), "Anima", profiles)).toEqual({ lora: null, misfit: null });
    expect(sentLora(rows(a, any), "Illustrious", profiles)?.stem).toBe("girl_il");
    // No telling what the checkpoint is: what is said of any goes.
    expect(sentLora(rows(a, any), null, profiles)).toBeNull();
  });
  it("goes past one that isn't installed", () => {
    const gone = of("girl_il2", ["Illustrious"], null), xl = of("girl_xl", ["SDXL"]);
    const rows = (...loras: unknown[]) => ({ lora: gone, loras }) as unknown as typeof r;
    expect(sentLora(rows(gone, xl), "Illustrious", profiles)?.stem).toBe("girl_xl");
    expect(loraFor(rows(gone), "Illustrious", profiles)).toEqual({ lora: gone, misfit: null });
  });
});

it("withPatch sets, clears and leaves the rest", () => {
  let p = withPatch(profiles, "checkpoint", "mystery.safetensors", { bases: ["Anima"], steps: 12 });
  expect(baseOf("mystery.safetensors", p)).toBe("Anima");
  expect(defaultsOf("mystery.safetensors", p)).toEqual({ cfg: 4, sampler: "er_sde", steps: 12 });
  p = withPatch(p, "checkpoint", "mystery.safetensors", { steps: null });
  expect(defaultsOf("mystery.safetensors", p)).toEqual({ cfg: 4, sampler: "er_sde" });
  p = withPatch(p, "base", "Anima", { cfg: 3 });
  expect(defaultsOf("crane_anima.safetensors", p).cfg).toBe(3);
  expect(withPatch(p, "lora", "x/ink.safetensors", { bases: ["SDXL"] }).loras[0].bases).toEqual(["SDXL"]);
});

describe("withLora", () => {
  const add = (checkpoint: string, file: string, used: string[]) => withLora(form({ checkpoint, loras: [] }), file, 0.6, used, book);

  it("stays on a checkpoint the LoRA works with", () => {
    const f = add("hare_il.safetensors", "flat.safetensors", ["fox_il.safetensors"]);
    expect(f.checkpoint).toBe("hare_il.safetensors");
    expect(f.loras).toEqual([{ name: "flat.safetensors", strength: 0.6, preset: null }]);
  });
  it("goes to the first it was used with that it works with, else stays", () => {
    const f = add("hare_il.safetensors", "ink.safetensors", ["fox_il.safetensors", "crane_anima.safetensors"]);
    expect(f.checkpoint).toBe("crane_anima.safetensors");
    expect(f.loras.map((l) => !!l.off)).toEqual([false]);
    expect(add("hare_il.safetensors", "ink.safetensors", []).checkpoint).toBe("hare_il.safetensors");
  });
  it("adds it once", () => {
    const f = withLora(form({ loras: [lora("any")] }), "any.safetensors", 0.6, [], book);
    expect(f.loras).toEqual([lora("any")]);
  });
  it("switches one back on that was off, at its own strength", () => {
    const f = withLora(form({ loras: [{ ...lora("any"), strength: 0.3, off: true }] }), "any.safetensors", 0.6, [], book);
    expect(f.loras).toEqual([{ ...lora("any"), strength: 0.3 }]);
  });
});

describe("Use in Generate on a workflow that can't", () => {
  const gen = (id: string, more: object) =>
    ({ _id: id, kind: "custom", bases: [], ready: true, slots: { checkpoint: ["1", "x"], lora_model: ["1", 0] }, fixed: { checkpoint: null }, sampling: {}, ...more }) as unknown as Generator;
  const builtin = gen("builtin", { kind: "builtin" });
  const sdxl = gen("sdxl", { bases: ["SDXL"] });
  const own = gen("own", { slots: { lora_model: ["1", 0] }, fixed: { checkpoint: "fox_il.safetensors" } });
  const all = [builtin, sdxl, own];
  const names = profiles.checkpoints.map((c) => c.name);

  it("moves a checkpoint to one that runs it", () => {
    const on = (workflow: string, file: string) => {
      const { form: f, to } = startOnCheckpoint(form({ workflow, checkpoint: "fox_il.safetensors" }), file, all, names, book);
      return [f.workflow, f.checkpoint, to?._id];
    };
    expect(on("sdxl", "hare_il.safetensors")).toEqual(["sdxl", "hare_il.safetensors", undefined]);
    expect(on("sdxl", "crane_anima.safetensors")).toEqual(["builtin", "crane_anima.safetensors", "builtin"]);
    // It loads its own.
    expect(on("own", "hare_il.safetensors")).toEqual(["builtin", "hare_il.safetensors", "builtin"]);
  });
  it("moves a LoRA to one that takes it, unless its own checkpoint does", () => {
    const on = (workflow: string, file: string) => {
      const { form: f, to } = startWithLora(form({ workflow, checkpoint: "fox_il.safetensors", loras: [] }), file, 0.7, ["crane_anima.safetensors"], all, names, book);
      return [f.workflow, f.checkpoint, f.loras.map((l) => !!l.off), to?._id];
    };
    expect(on("own", "flat.safetensors")).toEqual(["own", "fox_il.safetensors", [false], undefined]);
    expect(on("sdxl", "ink.safetensors")).toEqual(["builtin", "crane_anima.safetensors", [false], "builtin"]);
    expect(on("own", "ink.safetensors")).toEqual(["builtin", "crane_anima.safetensors", [false], "builtin"]);
  });
});

it.each(baseFits.cases)("fits, as the server has it: $case", ({ supported, base: of, fits: expected }) => {
  expect(fits(supported, of, { bases: baseFits.bases } as unknown as ModelProfiles)).toBe(expected);
});

describe("a LoRA added with its latest preset", () => {
  const preset = (_id: string, updated_at: number, strength: number | null = null) => ({ _id, stem: "ink", name: _id, text: `${_id} words`, strength, updated_at });
  const loraPresets = [preset("old", 1), preset("new", 2, 0.9)];
  it("takes its words and strength", () => {
    expect(withLora(form({ loras: [] }), "sub/ink.safetensors", 0.7, [], { loraPresets }).loras)
      .toEqual([{ name: "sub/ink.safetensors", strength: 0.9, preset: { id: "new", text: "new words" } }]);
  });
  it("leaves one already there as it was", () => {
    const there = { name: "ink.safetensors", strength: 0.4, preset: null };
    expect(withLora(form({ loras: [there] }), "ink.safetensors", 0.7, [], { loraPresets }).loras).toEqual([there]);
  });
});
