import { describe, it, expect } from "vitest";
import { DEFAULT_FILTERS, serializeFilters, type Filters } from "@/features/images/lib/imageFilter";
import { isTagPattern, keepOrder, patternMatcher, resourceOf, searchTerms, typedKind, withSearchTerms } from "./searchTerms";

describe("search terms", () => {
  it("shows loras and embeddings as prefixed chips after the tags", () => {
    const f: Filters = { ...DEFAULT_FILTERS, tags: ["1girl"], lora: ["NahidaXL"], embedding: ["lazypos"] };
    expect(searchTerms(f)).toEqual(["1girl", "lora:NahidaXL", "embedding:lazypos"]);
  });

  it("puts typed terms back where they belong, in the library's spelling", () => {
    const f = withSearchTerms(DEFAULT_FILTERS, ["1girl", "lora:nahidaxl", "EMB: badhandv4", "lora:NahidaXL"], {
      lora: ["NahidaXL"],
      embedding: ["badhandv4"],
    });
    expect(f.tags).toEqual(["1girl"]);
    expect(f.lora).toEqual(["NahidaXL"]);
    expect(f.embedding).toEqual(["badhandv4"]);
    expect(serializeFilters(f).getAll("tags")).toEqual(["1girl"]);
  });

  it("knows a resource term from a tag", () => {
    expect(resourceOf("lora:x")).toEqual({ kind: "lora", name: "x" });
    expect(resourceOf("embedding:lazypos")).toEqual({ kind: "embedding", name: "lazypos" });
    expect(resourceOf("prompt:lora")).toBeNull();
    expect(resourceOf("lora:")).toBeNull();
  });
});

describe("more kinds in the search box", () => {
  const ctx = {
    libraries: [{ id: "L1", name: "Outputs" }],
    model: ["ponyXL.safetensors"],
    characters: [{ tag: "hu_tao_(genshin_impact)", names: ["hu_tao", "Hu Tao"] }],
  };

  it("maps character, file, library, checkpoint and pattern terms", () => {
    const f = withSearchTerms(
      DEFAULT_FILTERS,
      ["char:hu tao", "file:ComfyUI_001", "library:outputs", "checkpoint:PONYxl.safetensors", "sakura*", "1girl"],
      ctx,
    );
    expect(f.character).toEqual(["hu_tao_(genshin_impact)"]);
    expect(f.name).toEqual(["ComfyUI_001"]);
    expect(f.libraryId).toBe("L1");
    expect(f.model).toBe("ponyXL.safetensors");
    expect(f.tagMatch).toEqual(["sakura*"]);
    expect(f.tags).toEqual(["1girl"]);
  });

  it("takes prompt text by any spelling of its kind, but not one that is only underscores", () => {
    const f = withSearchTerms(DEFAULT_FILTERS, ["in-prompt:quiet lake", "promptText:dawn", "inprompt:__"], ctx);
    expect(f.promptText).toEqual(["quiet lake", "dawn"]);
    expect(searchTerms(f)).toEqual(["in-prompt:quiet lake", "in-prompt:dawn"]);
  });

  it("sets the workflow from a picked row's id or a typed name, replacing a version", () => {
    const workflows = [{ id: "w-1", name: "RemoteQ" }, { id: "w-2", name: "Upscale" }];
    const from = { ...DEFAULT_FILTERS, workflowSig: "sig-9" };
    const picked = withSearchTerms(from, ["workflow:w-2"], { ...ctx, workflows });
    expect([picked.workflow, picked.workflowSig]).toEqual(["w-2", undefined]);
    expect(withSearchTerms(DEFAULT_FILTERS, ["wf:remoteq"], { ...ctx, workflows }).workflow).toBe("w-1");
    // An unknown one leaves the filter as it was, and no chip.
    const unknown = withSearchTerms(from, ["workflow:nope"], { ...ctx, workflows });
    expect([unknown.workflow, unknown.workflowSig, searchTerms(unknown)]).toEqual([undefined, "sig-9", []]);
  });

  it("shows only multi-valued kinds as chips: a library or checkpoint is the filter's own", () => {
    const f = withSearchTerms(DEFAULT_FILTERS, ["library:outputs", "char:hu_tao", "file:x", "*sky*"], ctx);
    expect(searchTerms(f)).toEqual(["*sky*", "character:hu_tao_(genshin_impact)", "file:x"]);
    // Removing a chip keeps the library it set.
    const less = withSearchTerms(f, ["*sky*"], ctx);
    expect([less.libraryId, less.character, less.name]).toEqual(["L1", [], []]);
  });

  it("keeps an unknown character (lower case, as character tags are), and drops an unknown library", () => {
    const f = withSearchTerms(DEFAULT_FILTERS, ["character:Fern", "library:nope"], ctx);
    expect([f.character, f.libraryId]).toEqual([["fern"], undefined]);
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

describe("keepOrder", () => {
  it("keeps the chips in the order they were added, new ones last", () => {
    // The filter lists tags before characters; the chips don't move.
    expect(keepOrder(["character:furina"], ["bike", "character:furina"])).toEqual(["character:furina", "bike"]);
    expect(keepOrder(["character:furina", "bike"], ["bike"])).toEqual(["bike"]);
    expect(keepOrder([], ["b", "a"])).toEqual(["b", "a"]);
  });
});
