import { describe, expect, it } from "vitest";
import { catalogueHref, civitaiAddress, civitaiHref, downloadAddress, linkingHref, linkTarget, searchWords, short } from "./civitai";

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

it("keeps the file a version is looked for in the address", () => {
  const target = { kind: "lora", file: "sub/ink: wash" } as const;
  const to = new URL(linkingHref(target, "ink_wash_v2"), "http://x").searchParams;
  expect(Object.fromEntries(to)).toEqual({ from: "civitai", tab: "loras", base: "all", q: "ink wash", link: "lora:sub/ink: wash" });
  expect(linkTarget(to.get("link"))).toEqual(target);
  expect(linkTarget(new URL(civitaiHref(7, undefined, target), "http://x").searchParams.get("link"))).toEqual(target);
  expect([null, "", "lora:", "vae:x"].map(linkTarget)).toEqual([null, null, null, null]);
});

it("reads the model and version off a pasted address", () => {
  expect(civitaiAddress("https://civitai.com/models/12/a-name?modelVersionId=34")).toEqual({ model: 12, version: 34 });
  expect(civitaiAddress("civitai.red/models/12")).toEqual({ model: 12 });
  expect(civitaiAddress("https://example.com/models/12")).toBeNull();
  expect(civitaiAddress("ink wash")).toBeNull();
  expect(civitaiAddress("urn:air:sdxl:lora:civitai:12@34+56")).toEqual({ model: 12, version: 34 });
  expect(civitaiAddress("urn:air:sd1:checkpoint:civitai:12")).toEqual({ model: 12 });
  expect(civitaiAddress("urn:air:sdxl:lora:huggingface:12@34")).toBeNull();
  expect(downloadAddress("https://civitai.com/api/download/models/34?type=Model")).toBe(34);
  expect(downloadAddress("https://civitai.com/models/34")).toBeNull();
});
