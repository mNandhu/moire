import { describe, expect, it } from "vitest";
import { termsText } from "./llmApi";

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
