import { expect, it } from "vitest";
import cases from "../../../../../backend/tests/fixtures/mirrored/checkpoint_keys.json";
import { ckptKey } from "./modelNames";

it("keys a checkpoint as the backend does", () => {
  for (const { name, key } of cases) expect([name, ckptKey(name)]).toEqual([name, key]);
  expect(ckptKey(null)).toBe("");
});
