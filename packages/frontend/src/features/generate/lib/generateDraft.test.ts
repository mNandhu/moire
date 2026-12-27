import { describe, expect, it } from "vitest";
import { DEFAULT_BLOCKS, DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { loadDraft, rekeyCast, rekeyModels, unescapeCast, validBlocks } from "./generateDraft";
import { MAX_CHARACTERS } from "./generationLimits";

const draft = (d: unknown) => loadDraft({ getItem: () => JSON.stringify(d) });

describe("layers", () => {
  it("rejects malformed stored layers", () => {
    expect(validBlocks([{ kind: "prompt" }])).toEqual(DEFAULT_BLOCKS);
    expect(validBlocks([...DEFAULT_BLOCKS, { kind: "text" }])).toEqual(DEFAULT_BLOCKS);
    expect(validBlocks("x")).toEqual(DEFAULT_BLOCKS);
    const ok = [...DEFAULT_BLOCKS, { kind: "text", id: "a", text: "t" }];
    expect(validBlocks(ok)).toEqual(ok);
  });

  it("adds Style after the Prompt to layers saved before it existed", () => {
    const old = [{ kind: "prefix" }, { kind: "prompt" }, { kind: "text", id: "a", text: "t" }, { kind: "character" }];
    expect(validBlocks(old).map((b) => b.kind)).toEqual(["prefix", "prompt", "style", "text", "character"]);
  });
});

describe("loadDraft", () => {
  it("keeps batch strikes only for characters still picked", () => {
    const f = draft({ characters: ["a"], identityOff: { a: ["x", "x", 3], b: ["y"] } });
    expect(f.identityOff).toEqual({ a: ["x"] });
    expect(draft({ characters: ["a"], identityOff: "junk" }).identityOff).toEqual({});
  });

  it("falls back to defaults on bad storage", () => {
    expect(loadDraft({ getItem: () => "not json" })).toEqual(DEFAULT_FORM);
    expect(
      loadDraft({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toEqual(DEFAULT_FORM);
    expect(loadDraft(null)).toEqual(DEFAULT_FORM);
  });

  it("keeps a draft's one character as the list", () => {
    expect(draft({ character: "nahida" }).characters).toEqual(["nahida"]);
    expect(draft({ characters: ["a", "b", "a", 3] }).characters).toEqual(["a", "b"]);
  });

  it("keeps known fields of the right type", () => {
    const d = draft({ prompt: "x", count: "9", checkpoint: "a.safetensors", prefix: { id: "q", text: "t" }, junk: 1 });
    expect(d.prompt).toBe("x");
    expect(d.count).toBe(DEFAULT_FORM.count);
    expect(d.checkpoint).toBe("a.safetensors");
    expect(d.prefix).toEqual({ id: "q", text: "t" });
    expect("junk" in d).toBe(false);
  });

  it("moves the old composer's Base and Extra into the Prompt", () => {
    const d = draft({ base: "sitting on a swing, garden", extra: ["red_dress"], negativeBase: "lowres", negativeExtra: [] });
    expect(d.prompt).toBe("sitting on a swing, garden, red_dress");
    expect(d.negative).toBe("lowres");
    expect(d.prefix).toBeNull();
    expect(d.blocks).toEqual(DEFAULT_BLOCKS);
  });
});

describe("loadDraft: prompt-escaped character keys", () => {
  it("unescapes a character picked under its escaped name, with its outfit", () => {
    const store = {
      getItem: () =>
        JSON.stringify({
          characters: ["yuzuriha_\\(jigokuraku\\)"],
          outfits: { "yuzuriha_\\(jigokuraku\\)": { id: "default", name: "Default", tags: ["kimono"] } },
        }),
    };
    const form = loadDraft(store);
    expect(form.characters).toEqual(["yuzuriha_(jigokuraku)"]);
    expect(Object.keys(form.outfits)).toEqual(["yuzuriha_(jigokuraku)"]);
  });

  it("counts two spellings of one character as one toward the limit", () => {
    const many = Array.from({ length: MAX_CHARACTERS - 1 }, (_, i) => `c${i}`);
    const store = { getItem: () => JSON.stringify({ characters: ["a_\\(b\\)", "a_(b)", ...many, "last"] }) };
    const form = loadDraft(store);
    expect(form.characters).toEqual(["a_(b)", ...many]);
    expect(form.characters).toHaveLength(MAX_CHARACTERS);
  });

  it("takes the LoRA switch along too", () => {
    const store = { getItem: () => JSON.stringify({ characters: ["a_\\(b\\)"], loraOff: ["a_\\(b\\)"] }) };
    expect(loadDraft(store).loraOff).toEqual(["a_(b)"]);
  });
});

describe("rekeyCast", () => {
  const pick = (name: string) => ({ id: name, name, tags: [name], dropped: [] });
  const f: GenerateForm = {
    ...DEFAULT_FORM,
    characters: ["old", "b"],
    outfits: { old: pick("o1"), b: pick("o2") },
    identityOff: { old: ["x"] },
    loraOff: ["old"],
    fresh: ["b"],
  };

  it("renames a character with what it wears, struck tags, LoRA switch and fresh mark", () => {
    const g = rekeyCast(f, (t) => (t === "old" ? "new" : t));
    expect(g.characters).toEqual(["new", "b"]);
    expect(g.outfits).toEqual({ new: pick("o1"), b: pick("o2") });
    expect(g.identityOff).toEqual({ new: ["x"] });
    expect(g.loraOff).toEqual(["new"]);
    expect(g.fresh).toEqual(["b"]);
  });

  it("two that become one keep the state of the one already under that name", () => {
    // "b" is another name of "old": old's own state stays.
    const g = rekeyCast(f, (t) => (t === "b" ? "old" : t));
    expect(g.characters).toEqual(["old"]);
    expect(g.outfits).toEqual({ old: pick("o1") });
    expect(g.loraOff).toEqual(["old"]);
    expect(g.fresh).toEqual([]);
    // "old" is another name of "b": b's state, in old's place.
    const h = rekeyCast({ ...f, characters: ["old", "c", "b"] }, (t) => (t === "old" ? "b" : t));
    expect(h.characters).toEqual(["b", "c"]);
    expect(h.outfits).toEqual({ b: pick("o2") });
    expect(h.identityOff).toEqual({});
    expect(h.loraOff).toEqual([]);
    expect(h.fresh).toEqual(["b"]);
  });

  it("is the same form when nothing moves", () => {
    expect(rekeyCast(f, (t) => t)).toBe(f);
    expect(unescapeCast(f)).toBe(f);
  });
});

describe("rekeyModels", () => {
  const renamed = [
    { kind: "checkpoint" as const, key: "old_mix", stem: "new_mix" },
    { kind: "lora" as const, key: "old_style", stem: "new_style" },
    { kind: "embedding" as const, key: "old_neg", stem: "new_neg" },
  ];
  it("follows files renamed since, folder and extension kept", () => {
    const f = draft({
      checkpoint: "sub/Old_Mix.safetensors",
      loras: [{ name: "old_style.safetensors", strength: 0.6 }, { name: "other.safetensors", strength: 1 }],
      blocks: [...DEFAULT_BLOCKS, { kind: "embedding", id: "e", name: "old_neg" }],
    });
    const out = rekeyModels(f, renamed);
    expect(out.checkpoint).toBe("sub/new_mix.safetensors");
    expect(out.loras.map((l) => l.name)).toEqual(["new_style.safetensors", "other.safetensors"]);
    expect(out.blocks[out.blocks.length - 1]).toEqual({ kind: "embedding", id: "e", name: "new_neg" });
  });
  it("follows them in the prompts, however they are written", () => {
    const out = rekeyModels(draft({
      prompt: "old_neg, (embedding:neg/old_neg:1.2), embedding:old_neg.pt, embedding:old_neg_b, <lora:s/old_style:0.7>",
      negative: "embedding:old_neg",
      negativePreset: { id: "p", text: "embedding:old_neg, blurry" },
      blocks: [...DEFAULT_BLOCKS, { kind: "text", id: "t", text: "Embedding:old_neg" }],
    }), renamed);
    expect(out.prompt).toBe("old_neg, (embedding:neg/new_neg:1.2), embedding:new_neg.pt, embedding:old_neg_b, <lora:s/new_style:0.7>");
    expect(out.negative).toBe("embedding:new_neg");
    expect(out.negativePreset?.text).toBe("embedding:new_neg, blurry");
    expect(out.blocks[out.blocks.length - 1]).toEqual({ kind: "text", id: "t", text: "Embedding:new_neg" });
  });
  it("is the same draft when it uses none of them", () => {
    const f = draft({ checkpoint: "other.safetensors", loras: [{ name: "a.safetensors", strength: 1 }] });
    expect(rekeyModels(f, renamed)).toBe(f);
  });
});
