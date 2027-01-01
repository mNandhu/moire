import { expect, it } from "vitest";
import { findsTag } from "./tagFind";

it("finds a tag by any part of it, however its words are joined or ordered", () => {
  expect(findsTag("eye", "blue_eyes")).toBe(true);
  expect(findsTag("eyes blue", "blue eyes")).toBe(true);
  expect(findsTag("highleg", "high_leg_leotard")).toBe(true);
  expect(findsTag("high leg", "highleg_leotard")).toBe(true);
  expect(findsTag("hu tao (gen", "hu_tao_\\(genshin_impact\\)")).toBe(true);
});

it("finds nothing by scattered letters, or by nothing typed", () => {
  expect(findsTag("bes", "blue_eyes")).toBe(false);
  expect(findsTag(" ", "blue_eyes")).toBe(false);
});

it("takes any of a tag's names", () => {
  expect(findsTag("grey", "silver hair", undefined, "grey_hair")).toBe(true);
});
