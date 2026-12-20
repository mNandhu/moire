import { describe, expect, it } from "vitest";
import { termsText } from "./llmApi";

describe("termsText", () => {
  it("keeps a weight the model wrote and leaves unknown terms out", () => {
    expect(
      termsText([
        { tag: "rain", status: "known", weight: 1.2 },
        { tag: "hu_tao_(genshin_impact)", status: "known" },
        { tag: "made_up", status: "unknown" },
        { tag: "white_shirt, black_skirt", status: "fixed", from: "uniform" },
      ]),
    ).toBe("(rain:1.2), hu_tao_\\(genshin_impact\\), white_shirt, black_skirt");
  });
});
