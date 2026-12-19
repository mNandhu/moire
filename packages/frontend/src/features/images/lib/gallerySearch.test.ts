import { describe, expect, it } from "vitest";
import { bySource, enterRow, serverQuery, gallerySuggestions, MAX_ROWS, keepsTyping, phraseTerm, typedPattern, type GallerySources } from "./gallerySearch";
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
  const levels = ["general", "sensitive", "unknown"] as const;

  it("lists the levels for `level:`, in level order, and a level by its name", () => {
    expect(ids("level:", { levels })).toEqual(["level:general", "level:sensitive", "level:unknown"]);
    expect(ids("level:s", { levels })).toEqual(["level:sensitive"]);
    expect(ids("level:", { levels, selected: new Set(["level:general"]) })).toEqual(["level:sensitive", "level:unknown"]);
    expect(ids("sensi", { levels })).toContain("level:sensitive");
    // Too short to mean a level rather than a tag.
    expect(ids("sen", { levels })).not.toContain("level:sensitive");
  });

  it("lists every level for the word `level`, ahead of loose matches", () => {
    const loose: TagSuggestion[] = [{ _id: "any:sleeveless", count: 7 }];
    const rows = gallerySuggestions("level", { ...src("level"), tags: loose, tagRows: loose, levels });
    expect(rows.map((r) => r._id)).toEqual(["level:general", "level:sensitive", "level:unknown", "any:sleeveless"]);
    expect(ids("lev", { levels }).slice(0, 3)).toEqual(["level:general", "level:sensitive", "level:unknown"]);
    // Not when something holds the text.
    const held: TagSuggestion[] = [{ _id: "any:level_up", count: 2 }];
    expect(gallerySuggestions("level", { ...src("level"), tags: held, tagRows: held, levels }).map((r) => r._id)).not.toContain(
      "level:general",
    );
  });

  it("leads with every tag holding the text, then the rest, each kind labelled", () => {
    const rows = gallerySuggestions("sakura", src("sakura"));
    expect(rows[0]).toMatchObject({ _id: "*sakura*", source: "Partial" });
    expect(rows[0].detail).toMatch(/^3 tags: sakurajima mai, sakura taisen, cherry sakura/);
    expect(rows.map((r) => r.source)).toEqual(
      expect.arrayContaining(["Tag", "Library", "LoRA"]),
    );
    expect(rows.find((r) => r.source === "Library")?._id).toBe("library:Sakura shots");
  });

  it("leaves out a partial match that would only repeat its one tag's row", () => {
    // Only sakura_taisen holds `taise`, and its own row is listed.
    expect(ids("taise")).toContain("any:sakura_taisen");
    expect(ids("taise")).not.toContain("*taise*");
  });

  it("keeps a partial match for one tag the list doesn't show", () => {
    // Its tag row pushed out (here: none ranked), the partial match stands in.
    const rows = gallerySuggestions("taise", src("taise", { tagRows: [] }));
    expect(rows[0]).toMatchObject({ _id: "*taise*", source: "Partial", detail: "1 tag: sakura taisen" });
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
    expect(serverQuery("comfy", "file")).toBe("comfy");
    expect(serverQuery("file:00123", "file")).toBe("00123");
    expect(serverQuery("lora:x", "file")).toBeNull();
    expect(serverQuery("sakura*", "file")).toBeNull();
    expect(serverQuery("a", "file")).toBeNull();
    expect(serverQuery("in-prompt:quiet lake", "promptText")).toBe("quiet lake");
    expect(serverQuery("file:00123", "promptText")).toBeNull();
    expect(serverQuery("quiet lake", "promptText")).toBe("quiet lake");
    // The prompt search waits for a third letter.
    expect(serverQuery("ab", "promptText")).toBeNull();
    expect(serverQuery("ab", "file")).toBe("ab");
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

describe("enterRow", () => {
  const partial = { _id: "*long hai*", count: 0, source: "Partial", label: "long hai" };
  const tag = (id: string) => ({ _id: id, count: 5, source: "Tag" });

  it("starts on the tag that spells out a half-typed word", () => {
    expect(enterRow("long hai", [partial, tag("any:long_hair"), tag("any:hair_bow")])).toBe(1);
  });

  it("stays on the partial match when no tag starts with the text", () => {
    expect(enterRow("hai", [{ ...partial, _id: "*hai*" }, tag("any:long_hair")])).toBe(0);
  });

  it("starts on the first row when it isn't the partial match", () => {
    expect(enterRow("long", [tag("any:long_hair"), partial])).toBe(0);
  });

  it("reads a character by its name", () => {
    const char = { _id: "character:hu_tao", count: 3, source: "Character", label: "Hu Tao" };
    expect(enterRow("hu ta", [partial, char])).toBe(1);
  });
});

describe("typedPattern", () => {
  it("takes the partial match row when there is one", () => {
    expect(typedPattern("hai", [{ _id: "*hai*", count: 0, source: "Partial" }])).toBe("*hai*");
  });

  it("makes a contains pattern from the text otherwise", () => {
    expect(typedPattern("long hai", [])).toBe("*long hai*");
    expect(typedPattern("sakura*", [])).toBe("sakura*");
  });

  it("gives nothing for a typed kind or too little text", () => {
    expect(typedPattern("lora:foo", [])).toBeNull();
    expect(typedPattern("a", [])).toBeNull();
  });
});

describe("keepsTyping", () => {
  const row = (source: string, label = "x"): TagSuggestion => ({ _id: `${source}:${label}`, count: 0, source, label });

  it("runs on past a space while no tag starts with the text and a file or prompt row matches", () => {
    expect(keepsTyping("filler", [row("File", "filler")], false)).toBe(true);
    // A loose fuzzy tag doesn't end it.
    expect(keepsTyping("filler", [row("Tag", "full body"), row("File", "filler")], false)).toBe(true);
    expect(keepsTyping("file:filler", [row("File", "filler")], false)).toBe(true);
  });

  it("waits on the server when nothing matches yet", () => {
    expect(keepsTyping("filler", [], true)).toBe(true);
    expect(keepsTyping("zzq", [], false)).toBe(false);
  });

  it("ends at the space for a tag, an operator, a pattern or another kind", () => {
    expect(keepsTyping("blue_hair", [row("Tag", "blue_hair"), row("File", "blue_hair")], true)).toBe(false);
    expect(keepsTyping("OR", [], true)).toBe(false);
    expect(keepsTyping("sakura*", [], true)).toBe(false);
    expect(keepsTyping("lora:detail", [], true)).toBe(false);
    expect(keepsTyping("x)", [], true)).toBe(false);
  });
});

describe("phraseTerm", () => {
  const file = (q: string): TagSuggestion => ({ _id: `file:${q}`, count: 0, source: "File", label: q });
  const prompt = (q: string): TagSuggestion => ({ _id: `in-prompt:${q}`, count: 0, source: "Prompt", label: q });
  const tag = (q: string): TagSuggestion => ({ _id: q, count: 0, source: "Tag", label: q });

  it("commits a run-on phrase as one quoted term of its row's kind", () => {
    expect(phraseTerm("filler 04", [tag("full body"), file("filler 04")])).toBe('file:"filler 04"');
    expect(phraseTerm("long hair ", [prompt("long hair")])).toBe('in-prompt:"long hair"');
  });

  it("keeps a typed kind", () => {
    expect(phraseTerm("file:filler 04", [])).toBe('file:"filler 04"');
    expect(phraseTerm("in-prompt:long hair", [])).toBe('in-prompt:"long hair"');
    expect(phraseTerm("lora:a b", [])).toBeNull();
  });

  it("leaves one word, a quote, or words no file or prompt row matches", () => {
    expect(phraseTerm("filler", [file("filler")])).toBeNull();
    expect(phraseTerm('"a b"', [file("a b")])).toBeNull();
    expect(phraseTerm("a b", [tag("a")])).toBeNull();
  });
});
