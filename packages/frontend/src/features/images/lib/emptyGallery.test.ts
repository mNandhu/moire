import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, type Filters } from "./imageFilter";
import { emptyGallery, withoutSearch } from "./emptyGallery";

const f = (over: Partial<Filters>): Filters => ({ ...DEFAULT_FILTERS, ...over });
const kinds = (x: Filters, lib?: string) => emptyGallery(x, lib).actions.map((a) => a.kind);

describe("the empty gallery", () => {
  it("offers all libraries first when a search finds nothing in one", () => {
    const x = f({ libraryId: "L1", q: "sky" });
    const got = emptyGallery(x, "Unorganized2");
    expect(got.description).toBe("Nothing in Unorganized2 matches your search");
    expect(got.actions.map((a) => a.kind)).toEqual(["allLibraries", "clearSearch"]);
    expect(got.actions[0].next).toMatchObject({ libraryId: undefined, q: "sky" });
  });

  it("offers both clears when a search and filters are set", () => {
    const x = f({ q: "character:hu_tao", minScore: 4 });
    expect(emptyGallery(x).description).toBe("Nothing matches your search with these filters");
    expect(kinds(x)).toEqual(["clearFilters", "clearSearch"]);
  });

  it("offers Clear search for every kind of search term", () => {
    for (const over of ["*sak*", "file:x", "outfit:o", "character:c", "a or -b"]) {
      expect(kinds(f({ q: over }))).toEqual(["clearSearch"]);
    }
  });

  it("sends an empty library to the Libraries page, without calling it empty", () => {
    expect(kinds(f({ libraryId: "L1" }), "Old")).toEqual(["allLibraries", "libraries"]);
    expect(emptyGallery(f({ libraryId: "L1" }), "Old").description).toBe("Nothing to show in Old");
  });

  it("says a drilled-into batch is empty, not its library", () => {
    const got = emptyGallery(f({ libraryId: "L1", groupId: "g1" }), "Old");
    expect(got).toEqual({ description: "Nothing left in this batch", actions: [] });
  });

  it("drops the search but keeps filters and the library", () => {
    const x = withoutSearch(f({ libraryId: "L1", q: "a or lora:l", minScore: 3 }));
    expect(x).toMatchObject({ libraryId: "L1", q: "", minScore: 3 });
  });
});
