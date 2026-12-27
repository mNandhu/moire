import { describe, expect, it } from "vitest";
import cases from "../../../../../backend/tests/fixtures/mirrored/checkpoint_keys.json";
import { ckptKey, namedChange } from "./modelNames";

it("keys a checkpoint as the backend does", () => {
  for (const { name, key } of cases) expect([name, ckptKey(name)]).toEqual([name, key]);
  expect(ckptKey(null)).toBe("");
});

describe("namedChange", () => {
  const nameOf = (_: string, file: string) => (file === "hazel_mix" ? "Hazel" : file);
  it("words a checkpoint or LoRA by its shown name, weight kept", () => {
    expect(namedChange({ field: "lora", before: "hazel_mix:0.8", after: "hazel_mix", text: "LoRA hazel_mix:0.8 → hazel_mix" }, nameOf)).toEqual({ field: "lora", before: "Hazel:0.8", after: "Hazel", text: "LoRA Hazel:0.8 → Hazel" });
    expect(namedChange({ field: "checkpoint", before: null, after: "hazel_mix" }, nameOf)).toEqual({ field: "checkpoint", before: null, after: "Hazel" });
  });
  it("leaves a prompt alone", () => {
    const c = { field: "prompt", before: null, after: "hazel_mix" };
    expect(namedChange(c, nameOf)).toBe(c);
  });
});
