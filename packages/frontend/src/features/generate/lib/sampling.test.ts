import { describe, expect, it } from "vitest";
import { clipSkips, rejectedFields, samplingLabel, samplingOf } from "./sampling";
import type { NodeError } from "./generate";

describe("sampling", () => {
  it("labels a sampler as people write it", () => {
    expect(samplingLabel({ sampler: "euler_ancestral", scheduler: "normal", steps: 28, cfg: 6 })).toBe("euler a · 28 steps · CFG 6");
    expect(samplingLabel({ sampler: "dpmpp_2m", scheduler: "karras" })).toBe("dpmpp 2m karras");
    expect(samplingLabel({ steps: 20 })).toBe("20 steps");
    expect(samplingLabel({ sampler: "euler", steps: 28, cfg: 6.5 }, true)).toBe("euler · 28 · 6.5");
    expect(samplingLabel({ cfg: 5, clip_skip: -2 })).toBe("CFG 5 · clip skip -2");
    expect(samplingLabel({ cfg: 5, clip_skip: 0 })).toBe("CFG 5");
  });

  it("offers the model's own clip skip only where the workflow sets none", () => {
    expect(clipSkips(0, 0)).toEqual([0, -1, -2, -3, -4, -5, -6]);
    expect(clipSkips(-2, -9)).toEqual([-1, -2, -3, -4, -5, -6, -9]);
    expect(samplingOf({ clip_skip: -2 })).toEqual({ clip_skip: -2 });
    expect(samplingOf({ clip_skip: 2 })).toEqual({});
  });
});

it("rejectedFields picks the checkpoint and LoRA names", () => {
  const errs = [{ field: "checkpoint" }, { field: "lora", lora_name: "x.safetensors" }, { field: null }] as NodeError[];
  const r = rejectedFields(errs);
  expect(r.checkpoint).toBe(true);
  expect([...r.loras]).toEqual(["x.safetensors"]);
});
