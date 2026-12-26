import { expect, it } from "vitest";
import { emptyBrief, type Brief } from "./brief";
import { saidIds } from "./said";

const ids = (b: Partial<Brief>) => [...saidIds([{ id: 0, brief: { ...emptyBrief(), ...b } }])];
const item = (id: number) => ({ id, text: "film grain", source: "user" as const });

it("counts what could be a taste, and not open concerns", () => {
  expect(ids({ feel: item(1), keep: [item(2)], avoid: [item(3)], concerns: [item(4)] })).toEqual(["f1", "i2", "i3"]);
});

it("counts a verdict once it says why, and none given privately", () => {
  const v = { id: 1, image: "a", verdict: "off" as const, source: "user" as const };
  expect(ids({ verdicts: [v] })).toEqual([]);
  expect(ids({ verdicts: [{ ...v, note: "too glossy" }] })).toEqual(["v1:too glossy"]);
  expect(ids({ verdicts: [{ ...v, note: "too glossy", private: true }] })).toEqual([]);
});
