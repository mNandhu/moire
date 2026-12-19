import { describe, it, expect } from "vitest";
import { term } from "@/features/images/lib/query";
import { isTagPattern, patternMatcher, resolveTerm, resourceOf, rowTerm, termRowId, typedKind } from "./searchTerms";

describe("search terms", () => {
  it("knows a resource term from a tag", () => {
    expect(resourceOf("lora:x")).toEqual({ kind: "lora", name: "x" });
    expect(resourceOf("embedding:lazypos")).toEqual({ kind: "embedding", name: "lazypos" });
    expect(resourceOf("prompt:lora")).toBeNull();
    expect(resourceOf("lora:")).toBeNull();
  });

  it("reads a suggestion row as a query term, and back", () => {
    const rows = ["any:blue_hair", "manual:red", "prompt:sky", "1girl", "sakura*", "lora:NahidaXL", "character:hu_tao", "in-prompt:quiet lake", "file:a.png"];
    expect(rows.map(rowTerm)).toEqual([
      term("tag", "blue_hair"),
      term("manual", "red"),
      term("prompt", "sky"),
      term("ai", "1girl"),
      term("pattern", "sakura*"),
      term("lora", "NahidaXL"),
      term("character", "hu_tao"),
      term("in_prompt", "quiet lake"),
      term("file", "a.png"),
    ]);
    expect(rows.map((r) => termRowId(rowTerm(r)))).toEqual(rows);
  });
});

describe("resolving typed terms", () => {
  const ctx = {
    libraries: [{ id: "L1", name: "My outputs" }],
    model: ["ponyXL.safetensors"],
    lora: ["NahidaXL"],
    characters: [{ tag: "hu_tao_(genshin_impact)", names: ["hu_tao", "Hu Tao"] }],
    workflows: [{ id: "w-1", name: "RemoteQ" }],
  };

  it("spells a lora, character or checkpoint as the library does", () => {
    expect(resolveTerm(term("lora", "nahidaxl"), ctx)).toEqual({ term: term("lora", "NahidaXL") });
    // A level in one spelling, so its row isn't offered again.
    expect(resolveTerm(term("level", "Sensitive"), ctx)).toEqual({ term: term("level", "sensitive") });
    expect(resolveTerm(term("character", "Hu_Tao"), ctx)).toEqual({ term: term("character", "hu_tao_(genshin_impact)") });
    expect(resolveTerm(term("model", "PONYxl.safetensors"), ctx)).toEqual({ scope: { model: "ponyXL.safetensors" } });
  });

  it("keeps an unknown character, lower case as character tags are", () => {
    expect(resolveTerm(term("character", "Fern"), ctx)).toEqual({ term: term("character", "fern") });
  });

  it("sets a library or workflow by id or name, and drops an unknown one", () => {
    expect(resolveTerm(term("library", "my_outputs"), ctx)).toEqual({ scope: { libraryId: "L1" } });
    expect(resolveTerm(term("library", "nope"), ctx)).toEqual({ none: true });
    expect(resolveTerm(term("workflow", "remoteq"), ctx)).toEqual({ scope: { workflow: "w-1", workflowSig: undefined } });
    expect(resolveTerm(term("workflow", "w-1"), ctx)).toEqual({ scope: { workflow: "w-1", workflowSig: undefined } });
    expect(resolveTerm(term("workflow", "nope"), ctx)).toEqual({ none: true });
  });

  it("leaves tags, files and prompt text as typed", () => {
    for (const t of [term("tag", "1girl"), term("file", "x"), term("in_prompt", "dawn"), term("pattern", "*sky*")]) {
      expect(resolveTerm(t, ctx)).toEqual({ term: t });
    }
  });

  it("knows a pattern only with two letters and no kind", () => {
    expect(isTagPattern("sakura*")).toBe(true);
    expect(isTagPattern("*a*")).toBe(false);
    expect(isTagPattern("file:a*b")).toBe(false);
    expect(typedKind("emb:")).toEqual({ kind: "embedding", rest: "" });
    expect(typedKind("prompt:sky")).toBeNull();
  });

  it("matches tag names as the backend does", () => {
    expect(patternMatcher("sakura")("sakurajima_mai")).toBe(true);
    expect(patternMatcher("sakura*")("cherry_sakura")).toBe(false);
    expect(patternMatcher("*y blossom")("cherry_blossom")).toBe(true);
    expect(patternMatcher("a.b")("axb")).toBe(false);
  });
});
