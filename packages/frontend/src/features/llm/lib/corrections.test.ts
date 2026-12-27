import { expect, it } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import type { Feedback } from "./llmApi";
import { applyFixes, correction, fixOutcome, type Fix } from "./corrections";

const fix: Fix = { tag: "smile", op: "weight_up", status: "known", where: "positive", why: "Faint expression" };
const none = new Set<string>();

it("previews each weight change without rewriting nearby tags", () => {
  expect(correction("rain, smile", fix, none)).toEqual({ before: "smile", after: "(smile:1.1)", next: "rain, (smile:1.1)" });
  expect(correction("rain, (smile:1.1)", { ...fix, op: "weight_down" }, none)?.next).toBe("rain, smile");
});

it("allows removals and negative additions but skips unsafe changes", () => {
  expect(correction("rain, smile", { ...fix, op: "remove" }, none)?.next).toBe("rain");
  expect(correction("", { ...fix, where: "negative", op: "add" }, none)?.next).toBe("smile");
  expect(correction("smile, smile", fix, none)).toBeNull();
  expect(correction("[smile:frown:0.5]", fix, none)).toBeNull();
  expect(correction("", { ...fix, op: "add" }, new Set(["smile"]))).toBeNull();
});

it("applies the chosen fixes to a remix and records the ones that took", () => {
  const form = { ...DEFAULT_FORM, prompt: "rain, smile, hat", negative: "lowres", remix: { image: "lib:a.png", seed: 7 } };
  const out = applyFixes(form, [
    fix,
    { ...fix, tag: "hat", op: "remove" },
    { ...fix, tag: "blurry", op: "add", where: "negative" },
    { ...fix, tag: "umbrella", op: "remove" },
  ]);
  expect(out.form.prompt).toBe("rain, (smile:1.1)");
  expect(out.form.negative).toBe("lowres, blurry");
  expect(out.skipped.map((f) => f.tag)).toEqual(["umbrella"]);
  expect(out.form.remix?.fixes).toEqual([
    { tag: "smile", op: "weight_up", where: "positive" },
    { tag: "hat", op: "remove", where: "positive" },
    { tag: "blurry", op: "add", where: "negative" },
  ]);
  expect(out.form.remix?.seed).toBe(7);
});

it("says whether a tried fix took in an output", () => {
  const fb = {
    matched: ["rain"],
    missed: [
      { tag: "smile", verdict: "tagger_missed" },
      { tag: "umbrella", verdict: "absent" },
      { tag: "mood", verdict: "partial" },
    ],
  } as unknown as Feedback;
  const ai = new Set(["rain", "hat"]);
  const up = (tag: string) => ({ tag, op: "weight_up" as const, where: "positive" as const });
  expect(fixOutcome(up("smile"), ai, fb)).toBe(true);
  expect(fixOutcome(up("umbrella"), ai, fb)).toBe(false);
  expect(fixOutcome(up("mood"), ai, fb)).toBeNull();
  expect(fixOutcome(up("hat"), ai, null)).toBe(true);
  expect(fixOutcome({ tag: "hat", op: "remove", where: "positive" }, ai, fb)).toBe(false);
  expect(fixOutcome({ tag: "blurry", op: "add", where: "negative" }, ai, fb)).toBe(true);
  // Out of the negative, or weaker there: it is wanted in the picture.
  for (const op of ["remove", "weight_down"] as const) {
    expect(fixOutcome({ tag: "hat", op, where: "negative" }, ai, fb)).toBe(true);
    expect(fixOutcome({ tag: "umbrella", op, where: "negative" }, ai, fb)).toBe(false);
  }
});
