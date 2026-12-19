import { expect, it } from "vitest";
import { correction, type Fix } from "./corrections";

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
