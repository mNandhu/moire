import { describe, expect, it } from "vitest";
import type { WorkflowFamily } from "@/features/metadata/lib/workflows";
import { DEFAULT_FORM, withEmbedding } from "./generateForm";
import { modelHref, nextStop, shapeOf, shareText, shownVersions, strengthBins, withoutCopies } from "./modelPage";

describe("modelHref", () => {
  it("is the same page however the file is spelled", () => {
    expect(modelHref("checkpoint", "sdxl/Hazel Mix v2.safetensors")).toBe(modelHref("checkpoint", "Hazel Mix v2"));
    expect(modelHref("lora", "style/ink wash.safetensors")).toBe("/models/loras/ink%20wash");
    // An id is no file name.
    expect(modelHref("workflow", "a/b.pt")).toBe("/models/workflows/a%2Fb.pt");
  });
});

describe("shareText", () => {
  it("never says 0% of something that is there", () => {
    expect(shareText(0)).toBe("0%");
    expect(shareText(0.002)).toBe("<1%");
    expect(shareText(0.556)).toBe("56%");
  });
});

describe("the row of best images", () => {
  it("shows a picture once, though it is in two folders", () => {
    const items = [{ _id: "a", blurhash: "x" }, { _id: "b", blurhash: "x" }, { _id: "c", blurhash: null }, { _id: "d", blurhash: null }];
    expect(withoutCopies(items).map((i) => i._id)).toEqual(["a", "c", "d"]);
  });
  it("keeps an image's shape within reason", () => {
    expect(shapeOf({ width: 832, height: 1216 })).toBeCloseTo(0.684, 2);
    expect(shapeOf({ width: 4000, height: 500 })).toBe(1.6);
    expect(shapeOf({ width: null, height: null })).toBe(0.75);
  });
});

describe("nextStop", () => {
  const lefts = [0, 300, 600, 900];
  it("goes one image on or back, from between two as well", () => {
    expect(nextStop(lefts, 0, 700, 1)).toBe(300);
    expect(nextStop(lefts, 302, 700, 1)).toBe(600);
    expect(nextStop(lefts, 450, 700, 1)).toBe(600);
    expect(nextStop(lefts, 450, 700, -1)).toBe(300);
  });
  it("stops at the ends", () => {
    expect(nextStop(lefts, 600, 700, 1)).toBe(700);
    expect(nextStop(lefts, 700, 700, 1)).toBeNull();
    expect(nextStop(lefts, 700, 700, -1)).toBe(600);
    expect(nextStop(lefts, 0, 700, -1)).toBeNull();
  });
});

describe("strengthBins", () => {
  const at = (value: number, count: number, average: number | null = null) => ({ value, count, scored: { count: 0, average } });
  it("keeps the scale true, unused strengths empty", () => {
    expect(strengthBins([at(0.5, 3, 4), at(0.65, 1)]).map((b) => [b.value, b.count, b.average])).toEqual([[0.5, 3, 4], [0.55, 0, null], [0.6, 0, null], [0.65, 1, null]]);
  });
  it("takes wider steps for a wide range, and negative strengths", () => {
    const bins = strengthBins([at(-1, 1), at(0.5, 5), at(2, 2)]);
    expect(bins).toHaveLength(31);
    expect(bins.reduce((n, b) => n + b.count, 0)).toBe(8);
  });
});

describe("withEmbedding", () => {
  it("goes at the end of the negative, once", () => {
    const f = withEmbedding({ ...DEFAULT_FORM, negative: "blurry, " }, "neat", true);
    expect(f.negative).toBe("blurry, embedding:neat");
    expect(withEmbedding(f, "neat", true)).toBe(f);
    expect(withEmbedding(DEFAULT_FORM, "neat", true).negative).toBe("embedding:neat");
  });
  it("is a layer of its own in the prompt, once", () => {
    const f = withEmbedding(DEFAULT_FORM, "neat", false);
    expect(f.blocks[f.blocks.length - 1]).toMatchObject({ kind: "embedding", name: "neat" });
    expect(withEmbedding(f, "neat", false)).toBe(f);
  });
});

describe("shownVersions", () => {
  const version = (sig: string) => ({ row: { workflow_sig: sig } });
  it("lists those with images to show, newest first, over every generator", () => {
    const family = { versions: [version("a"), version("b"), version("c")] } as unknown as WorkflowFamily;
    const page = { workflows: [{ sig: "a", generator: null, count: 2 }, { sig: "c", generator: "g", count: 1 }, { sig: "c", generator: null, count: 3 }] };
    expect(shownVersions(family, page).map((v) => [v.version.row.workflow_sig, v.count])).toEqual([["c", 4], ["a", 2]]);
  });
});
