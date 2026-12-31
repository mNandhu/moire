import { describe, expect, it } from "vitest";
import { differs, recipeTable, termDiff } from "./recipeTable";
import type { Recipe, Term } from "./recipes";

const term = (text: string, weight = 1): Term => ({ text, weight, hidden: false });
const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: "L:a.png", recorded: true, workflow: { name: "Built-in", sig: "s1" }, checkpoint: "Alpha", loras: [], width: 832, height: 1216,
  seed: 7, place: null, sampler: "euler", scheduler: null, steps: 28, cfg: 5, clip_skip: null, prompt: [], negative: [], ...over,
});
const row = (rows: { key: string }[], key: string) => rows.find((r) => r.key === key);

describe("recipeTable", () => {
  it("lists what differs apart from what doesn't, each value with its images", () => {
    const t = recipeTable([recipe(), recipe({ cfg: 7 }), recipe({ cfg: 5, checkpoint: "Beta" })]);
    expect(t.changed.map((r) => r.key)).toEqual(["checkpoint", "cfg"]);
    expect(row(t.changed, "cfg")).toMatchObject({ groups: [{ value: "5", on: [0, 2] }, { value: "7", on: [1] }] });
    expect(t.same.map((r) => r.key)).toEqual(["workflow", "size", "seed", "sampler", "steps"]);
  });

  it("claims neither a difference nor a match where one image doesn't say", () => {
    const t = recipeTable([recipe({ scheduler: "karras" }), recipe(), null]);
    expect(t.changed).toEqual([]);
    expect(row(t.same, "scheduler")).toBeUndefined();
    expect(t.partial.map((p) => [p.on, p.rows.map((r) => r.key)])).toEqual([
      [[0, 1], ["checkpoint", "workflow", "size", "seed", "sampler", "steps", "cfg"]],
      [[0], ["scheduler"]],
    ]);
    // Nobody says: no row at all.
    expect(row([...t.same, ...t.changed, ...t.partial.flatMap((p) => p.rows)], "clip_skip")).toBeUndefined();
  });

  it("holds LoRAs against each other by name, whatever its case", () => {
    const t = recipeTable([
      recipe({ loras: [{ name: "Flat", strength: 0.7 }, { name: "ink", strength: 1 }] }),
      recipe({ loras: [{ name: "flat", strength: 0.7 }] }),
    ]);
    expect(row(t.same, "lora:flat")).toBeTruthy();
    expect(row(t.changed, "lora:ink")).toMatchObject({ lora: "ink", groups: [{ value: "1", on: [0] }, { value: "none", on: [1] }] });
  });

  it("takes a LoRA of unknown strength as used, at no strength it could differ from", () => {
    const at = (strength: number | null) => recipe({ loras: [{ name: "flat", strength }] });
    const stated = recipeTable([at(0.7), at(null)]);
    expect(row(stated.changed, "lora:flat")).toBeUndefined();
    expect(row(stated.same, "lora:flat")).toBeUndefined();
    expect(stated.partial.map((p) => p.on)).toEqual([[0]]);
    expect(row(recipeTable([at(null), recipe()]).changed, "lora:flat")).toMatchObject({ groups: [{ value: "unstated", on: [0] }, { value: "none", on: [1] }] });
    expect(row(recipeTable([at(null), at(null)]).same, "lora:flat")).toBeTruthy();
  });

  it("tells two unnamed workflows apart, and one renamed version of a named one not", () => {
    const named = recipeTable([recipe(), recipe({ workflow: { name: "Built-in", sig: "s2" } })]);
    expect(row(named.changed, "workflow")).toBeUndefined();
    const unnamed = recipeTable([recipe({ workflow: { name: null, sig: "abcdef" } }), recipe({ workflow: { name: null, sig: "123456" } })]);
    expect(row(unnamed.changed, "workflow")).toBeTruthy();
  });
});

describe("termDiff", () => {
  it("splits the shared terms from each image's own", () => {
    const d = termDiff([[term("1girl"), term("hat")], [term("1girl"), term("rain")], [term("1girl"), term("rain")]]);
    expect(d.shared.map((t) => t.text)).toEqual(["1girl"]);
    expect(d.only).toEqual([{ on: [0], terms: [term("hat")] }, { on: [1, 2], terms: [term("rain")] }]);
    expect(differs(d)).toBe(true);
  });

  it("reads a term at another weight as reweighted, not as swapped", () => {
    const d = termDiff([[term("fog", 1.2)], [term("fog")], []]);
    expect(d.only).toEqual([]);
    expect(d.weights).toEqual([
      { text: "fog", hidden: false, groups: [{ value: "1.2", on: [0] }, { value: "1", on: [1] }, { value: "none", on: [2] }] },
    ]);
  });

  it("calls the only prompt recorded that image's, not one in common", () => {
    expect(termDiff([[term("1girl")], null])).toEqual({ shared: [], only: [{ on: [0], terms: [term("1girl")] }], weights: [], unknown: [1] });
  });

  it("leaves out an image that records no prompt", () => {
    const d = termDiff([[term("1girl")], null, [term("1girl")]]);
    expect(d).toEqual({ shared: [term("1girl")], only: [], weights: [], unknown: [1] });
    expect(differs(d)).toBe(false);
  });
});
