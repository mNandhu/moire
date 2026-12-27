import { describe, expect, it } from "vitest";
import { catalogueHref, civitaiHref, searchWords, short } from "./civitai";

describe("short", () => {
  it("keeps a figure to three characters or so", () => {
    expect([0, 999, 1000, 2157, 9960, 96040, 999_499, 999_500, 1_676_273].map(short))
      .toEqual(["0", "999", "1K", "2.2K", "10K", "96K", "999K", "1M", "1.7M"]);
  });
});

describe("searchWords", () => {
  it("drops versions and formats", () => {
    expect(searchWords("harbourLight_v40_fp16")).toBe("harbour Light");
    expect(searchWords("ink-wash.v1.2")).toBe("ink wash");
  });
  it("keeps something of a name that is only a version", () => {
    expect(searchWords("v12")).toBe("v12");
  });
});

it("links to a version and to a kind's list", () => {
  expect(civitaiHref(7, 70)).toBe("/models/civitai/7?version=70");
  expect(catalogueHref("lora")).toBe("/models?from=civitai&tab=loras");
  expect(catalogueHref("checkpoint")).toBe("/models?from=civitai");
});
