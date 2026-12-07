import { describe, expect, it } from "vitest";
import { galleryContext } from "./galleryContext";

describe("galleryContext", () => {
  it("is nothing for the whole library", () => {
    expect(galleryContext("", [])).toBeUndefined();
  });

  it("names the library tab, then the search, then the filters", () => {
    expect(galleryContext("blue_eyes lora:Detail", [{ label: "Score 4+" }], { library: "Renders" })).toBe(
      "Renders · blue eyes · lora:Detail · Score 4+",
    );
  });

  it("names a batch drilled into, which the chips leave out", () => {
    expect(galleryContext("", [], { batch: true })).toBe("Batch");
  });

  it("spells a tag of any kind and a character with spaces", () => {
    expect(galleryContext("blue_hair manual:red_hair character:furina_(genshin_impact)", [])).toBe(
      "blue hair · red hair · furina (genshin impact)",
    );
  });

  it("words OR, NOT and brackets", () => {
    expect(galleryContext("(a or b) -(c d) -e", [])).toBe("a or b · not (c d) · not e");
  });

  it("names an outfit by its name", () => {
    expect(galleryContext("outfit:o1", [], { outfits: [{ id: "o1", name: "Suit" }] as never })).toBe("Suit");
  });
});
