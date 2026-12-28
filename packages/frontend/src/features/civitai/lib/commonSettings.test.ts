import { expect, it } from "vitest";
import { commonSettings } from "./commonSettings";

const image = (sampler: string | null, steps: number | null, cfg: number | null) => ({ settings: { sampler, steps, cfg, seed: null, size: null } });

it("takes the sampler most used and the middle steps and CFG", () => {
  const images = [image("Euler a", 28, 5), image("Euler a", 20, 4), image("DPM++ 2M", 150, 30), image("Euler a", 30, 6), image("DPM++ 2M", 25, 4.5)];
  expect(commonSettings(images)).toEqual({ sampler: "Euler a", steps: 28, cfg: 5 });
});

it("says nothing from too few images", () => {
  const images = [image("Euler a", 28, 5), image("Euler a", 28, 5), image("Euler a", 28, null), image("Euler a", 28, null), image(null, 28, null)];
  expect(commonSettings(images)).toEqual({ sampler: null, steps: 28, cfg: null });
});
