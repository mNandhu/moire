import { describe, expect, it } from "vitest";
import partCases from "../../../../../backend/tests/fixtures/mirrored/character_parts.json";
import {
  variantsOf,
  fewImagesNote,
  mixColours,
  avatarCrop,
  inkOn,
  characterColours,
  characterFilters,
  characterHref,
  characterName,
  characterParts,
  displayName,
  focusPosition,
  clampCrop,
  cropFocus,
  cropRange,
  panCrop,
  startCrop,
  zoomCrop,
} from "./character";

describe("characterName", () => {
  it.each(partCases.cases)("splits $tag like the backend's character_parts", (c) => {
    expect(characterParts(c.tag)).toEqual(c.series === null ? null : { name: c.name, series: c.series });
  });

  it("shows each part with spaces", () => {
    expect(characterName("hu_tao_(genshin_impact)")).toEqual({ name: "hu tao", series: "genshin impact" });
    expect(characterName("manual:nahida_(genshin_impact)")).toEqual({ name: "nahida", series: "genshin impact" });
    expect(characterName("a_(b)_(c)")).toEqual({ name: "a (b) (c)", series: null });
    expect(characterName("^_^_(x_y)")).toEqual({ name: "^_^", series: "x y" });
  });
});

describe("displayName", () => {
  it("prefers what the user set", () => {
    expect(displayName({ tag: "furina_(genshin_impact)", name: "Furina" })).toEqual({
      name: "Furina",
      series: "genshin impact",
    });
    expect(displayName({ tag: "my_oc", name: null, series: "Mine" })).toEqual({
      name: "my oc",
      series: "Mine",
    });
  });
});

describe("characterHref", () => {
  it("keeps parentheses inside one path segment", () => {
    expect(characterHref("hu_tao_(genshin_impact)")).toBe("/characters/hu_tao_(genshin_impact)");
    expect(characterHref("2b_(nier:automata)")).toBe("/characters/2b_(nier%3Aautomata)");
  });
});

describe("characterFilters", () => {
  it("is the search box's character term, not raw tags", () => {
    const f = characterFilters("furina_(genshin_impact)");
    expect(f.q).toBe("character:furina_(genshin_impact)");
  });
});

describe("focusPosition", () => {
  it("centres without a focus and clamps one", () => {
    expect(focusPosition(null)).toBe("50% 50%");
    expect(focusPosition([0.25, 1.4])).toBe("25% 100%");
  });
});

describe("characterColours", () => {
  it("puts the user's colour first and fills three", () => {
    expect(
      characterColours({ color: "#112233", palette: ["hsl(1 2% 3%)"], cover_blurhash: null }),
    ).toEqual(["#112233", "hsl(1 2% 3%)", "#112233"]);
  });
  it("uses the tag palette, else nothing without a cover", () => {
    expect(
      characterColours({ color: null, palette: ["a", "b"], cover_blurhash: null }),
    ).toEqual(["a", "b", "a"]);
    expect(characterColours({ color: null, palette: [], cover_blurhash: null })).toEqual([]);
  });
});

describe("avatarCrop", () => {
  it("zooms to a found face", () => {
    // A 0.7-wide portrait, face at the top centre, a fifth of the width.
    const crop = avatarCrop({ face: [0.5, 0.2, 0.2, 0.14], focus: null, aspect: 0.7 });
    // side = max(0.14, 0.14) * 2.5 = 0.35 of the height
    expect(crop).toEqual({ width: "200%", height: "285.71%", left: "-50%", top: "-7.14%" });
  });
  it("puts the face where it is asked to land in the frame", () => {
    // A wide 2:1 frame on a square image, face mid-image: landing it 70%
    // across leaves more of the image left of it than right.
    const a = { face: [0.5, 0.5, 0.1, 0.1] as [number, number, number, number], focus: null, aspect: 1 };
    const mid = avatarCrop(a, 2, 4);
    const right = avatarCrop(a, 2, 4, [0.7, 0.5]);
    // The crop is 0.8 wide: centred it starts 0.1 in; landed at 70%, 0.5 - 0.56 clamps to 0.
    expect(mid?.left).toBe("-12.5%");
    expect(right?.left).toBe("0%");
  });
  it("keeps the crop inside the image", () => {
    const crop = avatarCrop({ face: [0.02, 0.01, 0.1, 0.07], focus: null, aspect: 0.7 });
    expect(crop?.left).toBe("0%");
    expect(crop?.top).toBe("0%");
  });
  it("moves to the user's point, keeping the face's zoom", () => {
    const crop = avatarCrop({ face: [0.5, 0.2, 0.2, 0.14], focus: [0.5, 0.6], aspect: 0.7 });
    expect(crop?.width).toBe("200%");
    expect(crop?.top).toBe("-121.43%");
  });
  it("shows the whole width a third down without a face", () => {
    expect(avatarCrop({ face: null, focus: null, aspect: 0.5 })).toEqual({
      width: "100%",
      height: "200%",
      left: "0%",
      top: "-16.67%",
    });
    expect(avatarCrop({ face: null, focus: null, aspect: null })).toBeNull();
  });
});

describe("avatarCrop in a portrait frame", () => {
  it("shows more around the face, the frame's shape", () => {
    // 3:4 card, face a fifth wide: short side 0.14 * 4.5 = 0.63 of the height
    const crop = avatarCrop({ face: [0.5, 0.2, 0.2, 0.14], focus: null, aspect: 0.7 }, 0.75, 4.5);
    // h = min(fit 0.933, 0.63 / 0.75 = 0.84) = 0.84, w = 0.63
    expect(crop?.width).toBe("111.11%");
    expect(crop?.height).toBe("119.05%");
  });
  it("fits the whole width when the face is large", () => {
    const crop = avatarCrop({ face: [0.5, 0.3, 0.6, 0.5], focus: null, aspect: 0.7 }, 0.75, 4.5);
    expect(crop?.width).toBe("100%");
    expect(crop?.left).toBe("0%");
  });
});

describe("inkOn", () => {
  it("picks the text that reads", () => {
    expect(inkOn("hsl(48 85% 55%)")).toBe("dark");
    expect(inkOn("hsl(222 60% 35%)")).toBe("light");
    expect(inkOn("#ffffff")).toBe("dark");
    expect(inkOn("#112233")).toBe("light");
    expect(inkOn("red")).toBe("light");
  });
});

describe("mixColours", () => {
  it("takes one colour from each character before anyone's second", () => {
    expect(mixColours([["a1", "a2", "a3"]])).toEqual(["a1", "a2", "a3"]);
    expect(mixColours([["a1", "a2", "a3"], ["b1", "b2"]])).toEqual(["a1", "b1", "a2"]);
    expect(mixColours([["a1"], [], ["c1"], ["d1"], ["e1"]])).toEqual(["a1", "c1", "d1"]);
    expect(mixColours([[], []])).toEqual([]);
  });
});

describe("fewImagesNote", () => {
  it("speaks up only for a handful of images", () => {
    expect(fewImagesNote(1)).toBe("Based on just 1 image, so this may be off.");
    expect(fewImagesNote(3)).toBe("Based on just 3 images, so this may be off.");
    expect(fewImagesNote(5)).toBeNull();
    expect(fewImagesNote(0)).toBeNull();
  });
});

describe("avatar crop editor", () => {
  const face: [number, number, number, number] = [0.5, 0.2, 0.1, 0.1];

  it("starts on the found face, as the avatar shows it", () => {
    const c = startCrop({ face, focus: null, aspect: 1 });
    expect(c.x).toBeCloseTo(0.5);
    expect(c.y).toBeCloseTo(0.2);
    expect(c.size).toBeCloseTo(0.25);
  });

  it("starts on the user's crop when there is one", () => {
    expect(startCrop({ face, focus: [0.3, 0.6, 0.4], aspect: 1 })).toEqual({ x: 0.3, y: 0.6, size: 0.4 });
  });

  it("keeps the crop on the image", () => {
    // A portrait image (half as wide as tall): the crop is at most its width.
    const c = clampCrop({ x: 0, y: 2, size: 5 }, 0.5);
    expect(c).toEqual({ x: 0.5, y: 0.75, size: 0.5 });
    expect(cropRange(0.5)).toEqual({ min: 0.05, max: 0.5 });
  });

  it("drags the image with the pointer", () => {
    const c = { x: 0.5, y: 0.5, size: 0.2 };
    // 100 px right in a 200 px editor: the image moves right by half the
    // crop, so the centre moves left by that much.
    const moved = panCrop(c, 100, 0, 200, 2);
    expect(moved.x).toBeCloseTo(0.5 - 0.1 / 2);
    expect(moved.y).toBe(0.5);
  });

  it("zooms about the centre within the allowed range", () => {
    const c = { x: 0.5, y: 0.5, size: 0.4 };
    expect(zoomCrop(c, 2, 1).size).toBeCloseTo(0.2);
    expect(zoomCrop(c, 100, 1).size).toBeCloseTo(0.1);
    expect(zoomCrop(c, 0.01, 1).size).toBe(1);
  });

  it("stores the crop as a focus with its size, and avatars use it", () => {
    const focus = cropFocus({ x: 0.123456, y: 0.5, size: 0.25 });
    expect(focus).toEqual([0.1235, 0.5, 0.25]);
    // The round avatar shows exactly that square: four crops across.
    expect(avatarCrop({ face, focus: [0.5, 0.5, 0.25], aspect: 1 })).toEqual({
      width: "400%",
      height: "400%",
      left: "-150%",
      top: "-150%",
    });
  });
});

describe("variantsOf", () => {
  const names = [
    "kamisato_ayaka", "kamisato_ayaka_(springbloom_missive)", "kamisato_ayato",
    "hu_tao_(genshin_impact)", "hu_tao_(cherry_snow-laden)_(genshin_impact)", "hu_tao_(other_game)", "hu_tao_(swimsuit)_(other_game)",
  ];

  it("finds a character's tags in other clothes, not another series' one", () => {
    expect(variantsOf("kamisato_ayaka", names)).toEqual(["kamisato_ayaka_(springbloom_missive)"]);
    expect(variantsOf("hu_tao_(genshin_impact)", names)).toEqual(["hu_tao_(cherry_snow-laden)_(genshin_impact)"]);
    expect(variantsOf("kamisato_ayaka_(springbloom_missive)", names)).toEqual([]);
    expect(variantsOf("", names)).toEqual([]);
  });
});
