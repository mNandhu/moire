import { expect, it } from "vitest";
import { modelState, sendBlock } from "./llmState";

const q = (o: object) => ({ isPending: false, isError: false, ...o });

it("tells checking, failed, unreachable, unset and ready apart", () => {
  expect(modelState(q({ isPending: true }))).toEqual({ kind: "checking" });
  expect(modelState(q({ isError: true }))).toEqual({ kind: "unknown" });
  expect(modelState(q({ data: { configured: false } }))).toEqual({ kind: "unset" });
  expect(modelState(q({ data: { configured: true, ok: false, error: "x" } }))).toEqual({ kind: "unreachable", error: "x" });
  expect(modelState(q({ data: { configured: true, ok: true, model: "m", vision: true } }))).toEqual({ kind: "ready" });
});

it("is checking again once another model is picked, not on a mere refetch", () => {
  const data = { configured: true, ok: true, model: "m", vision: true };
  expect(modelState(q({ data, isFetching: true }))).toEqual({ kind: "ready" });
  const outdated = { ...data, outdated: true };
  expect(modelState(q({ data: outdated, isFetching: true }))).toEqual({ kind: "checking" });
  // The check itself failed: the answer before says nothing about this one.
  expect(modelState(q({ data: outdated, isError: true }))).toEqual({ kind: "unknown" });
  expect(modelState(q({ data: outdated, isError: true, isFetching: true }))).toEqual({ kind: "checking" });
  expect(modelState(q({ data: { configured: false }, isFetching: true }))).toEqual({ kind: "unset" });
});

it("a failed refetch keeps the last answer", () => {
  const s = modelState(q({ isError: true, data: { configured: true, ok: true, model: "m", vision: false } }));
  expect(sendBlock(s)).toBeNull();
});

it("names why Send is off", () => {
  expect(sendBlock({ kind: "checking" })).toBe("Checking the model…");
  expect(sendBlock({ kind: "unset" })).toBe("No model is set up");
});
