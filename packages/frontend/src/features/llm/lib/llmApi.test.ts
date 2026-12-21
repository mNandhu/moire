import { describe, expect, it } from "vitest";
import { termsText, withCall } from "./llmApi";

describe("termsText", () => {
  it("keeps a weight the model wrote, leaves unknown terms out and spells tags as edits do", () => {
    expect(
      termsText([
        { tag: "rain", status: "known", weight: 1.2 },
        { tag: "hu_tao_(genshin_impact)", status: "known" },
        { tag: "made_up", status: "unknown" },
        { tag: "white_shirt, black_skirt", status: "fixed", from: "uniform" },
      ]),
    ).toBe("(rain:1.2), hu tao \\(genshin impact\\), white shirt, black skirt");
  });
});

it("takes in lookups as they start and come back, once each", () => {
  let calls = withCall([], { did: "Searched your library · hat" });
  calls = withCall(calls, { did: "Searched your library · hat" });
  calls = withCall(calls, { did: "Looked up tags · bow" });
  calls = withCall(calls, { did: "Searched your library · hat", got: "2 images" });
  expect(calls).toEqual([
    { did: "Searched your library · hat", got: "2 images" },
    { did: "Looked up tags · bow" },
  ]);
  expect(withCall(calls, { did: "Removed clashing tags", got: "lake" })).toHaveLength(3);
});

it("keeps the same lookup in two drafts apart by id, and ends a failed one", () => {
  const did = "Searched your library · hat";
  let calls = withCall([], { id: 1, draft: 0, did });
  calls = withCall(calls, { id: 2, draft: 1, did });
  calls = withCall(calls, { id: 2, draft: 1, did, got: "Failed", failed: true });
  calls = withCall(calls, { id: 1, draft: 0, did, got: "2 images" });
  expect(calls).toEqual([
    { id: 1, draft: 0, did, got: "2 images" },
    { id: 2, draft: 1, did, got: "Failed", failed: true },
  ]);
});
