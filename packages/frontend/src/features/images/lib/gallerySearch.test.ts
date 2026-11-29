import { describe, expect, it } from "vitest";
import { bySource, fileQuery, gallerySuggestions, MAX_ROWS, type GallerySources } from "./gallerySearch";
import { rankSuggestions, type TagSuggestion } from "@/features/tags/lib/tagSuggest";

const tags: TagSuggestion[] = [
  { _id: "any:sakura_taisen", count: 30 },
  { _id: "any:sakurajima_mai", count: 50 },
  { _id: "any:cherry_sakura", count: 5 },
  { _id: "any:hu_tao_(genshin_impact)", count: 40 },
  { _id: "any:hu_tao", count: 12 },
  { _id: "any:sky", count: 99 },
];

const src = (text: string, over: Partial<GallerySources> = {}): GallerySources => ({
  tagRows: rankSuggestions(text, tags, [], () => false),
  tags,
  resources: [
    { _id: "lora:SakuraStyle", count: 4 },
    { _id: "model:ponyXL", count: 80 },
  ],
  characters: [
    { tag: "hu_tao_(genshin_impact)", names: ["hu_tao_(genshin_impact)", "hu_tao"], label: "Hu Tao", count: 40 },
  ],
  libraries: [{ id: "L1", name: "Sakura shots", count: 120 }],
  selected: new Set(),
  ...over,
});

const ids = (text: string, over?: Partial<GallerySources>) => gallerySuggestions(text, src(text, over)).map((s) => s._id);

describe("gallery search suggestions", () => {
  it("leads with every tag holding the text, then the rest, each kind labelled", () => {
    const rows = gallerySuggestions("sakura", src("sakura"));
    expect(rows[0]).toMatchObject({ _id: "*sakura*", source: "Partial" });
    expect(rows[0].detail).toMatch(/^3 tags: sakurajima mai, sakura taisen, cherry sakura/);
    expect(rows.map((r) => r.source)).toEqual(
      expect.arrayContaining(["Tag", "Library", "LoRA"]),
    );
    expect(rows.find((r) => r.source === "Library")?._id).toBe("library:Sakura shots");
  });

  it("puts a tag spelled exactly as typed first", () => {
    expect(ids("sky")[0]).toBe("any:sky");
  });

  it("offers a character once, not again as its tags", () => {
    const got = ids("hu tao");
    expect(got[0]).toBe("character:hu_tao_(genshin_impact)");
    expect(got).not.toContain("any:hu_tao");
    expect(got).not.toContain("any:hu_tao_(genshin_impact)");
  });

  it("adds the file row last, once the image search answers", () => {
    expect(ids("sakura")).not.toContain("file:sakura");
    const got = ids("sakura", { files: [{ name: "sakura_001.png", folder: "" }] });
    expect(got[got.length - 1]).toBe("file:sakura");
    expect(got.length).toBeLessThanOrEqual(MAX_ROWS);
  });

  it("lists only the kind typed", () => {
    expect(ids("char:")).toEqual(["character:hu_tao_(genshin_impact)"]);
    expect(ids("library:shots")).toEqual(["library:Sakura shots"]);
    expect(ids("checkpoint:pony")).toEqual(["model:ponyXL"]);
    expect(ids("file:abc", { files: [{ name: "abc.png", folder: "" }] })).toEqual(["file:abc"]);
  });

  it("takes a typed pattern as one row", () => {
    expect(ids("sakura*")).toEqual(["sakura*"]);
  });

  it("leaves out what is already chosen", () => {
    expect(ids("sakura", { selected: new Set(["*sakura*"]) })).not.toContain("*sakura*");
  });

  it("asks the image search about plain text and file: terms only", () => {
    expect(fileQuery("comfy")).toBe("comfy");
    expect(fileQuery("file:00123")).toBe("00123");
    expect(fileQuery("lora:x")).toBeNull();
    expect(fileQuery("sakura*")).toBeNull();
    expect(fileQuery("a")).toBeNull();
  });
});

describe("sharing rows between kinds", () => {
  const libraries = ["Unorganized", ...Array.from({ length: 10 }, (_, i) => `Unorganized${i + 2}`)].map((name, i) => ({
    id: `L${i}`,
    name,
    count: 1,
  }));

  it("gives a kind the rows the others leave unused", () => {
    const got = gallerySuggestions("unorganized", src("unorganized", { libraries })).filter((r) => r.source === "Library");
    expect(got.length).toBe(libraries.length);
    expect(got.slice(0, 3).map((r) => r.label)).toEqual(["Unorganized", "Unorganized2", "Unorganized3"]);
  });

  it("still keeps two rows for each kind beside a long tag list", () => {
    const many: TagSuggestion[] = Array.from({ length: 30 }, (_, i) => ({ _id: `any:sakura_${i}`, count: 1 }));
    const rows = gallerySuggestions("sakura", {
      ...src("sakura"),
      tagRows: rankSuggestions("sakura", many, [], () => false),
      tags: many,
      libraries: [
        { id: "A", name: "Sakura one", count: 1 },
        { id: "B", name: "Sakura two", count: 1 },
        { id: "C", name: "Sakura three", count: 1 },
      ],
    });
    expect(rows.filter((r) => r.source === "Library")).toHaveLength(2);
    expect(rows.length).toBe(MAX_ROWS);
  });
});

describe("sections", () => {
  it("groups rows by source where each source first showed, with counts", () => {
    const { rows, sections } = bySource([
      { _id: "any:sky", count: 1, source: "Tag" },
      { _id: "*sky*", count: 0, source: "Partial" },
      { _id: "any:skyline", count: 1, source: "Tag" },
      { _id: "lora:SkyXL", count: 1 },
    ]);
    expect(rows.map((r) => r._id)).toEqual(["any:sky", "any:skyline", "*sky*", "lora:SkyXL"]);
    expect(sections).toEqual([
      { source: "Tag", count: 2 },
      { source: "Partial", count: 1 },
      { source: "LoRA", count: 1 },
    ]);
  });
});
