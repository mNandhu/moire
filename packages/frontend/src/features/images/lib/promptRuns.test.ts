import { describe, expect, it } from "vitest";
import { maskWord, promptRuns } from "./promptRuns";

const join = (runs: { text: string }[]) => runs.map((r) => r.text).join("");

describe("promptRuns", () => {
  it("is the whole text as one plain run with nothing to mark", () => {
    expect(promptRuns("1girl, smile", null, [])).toEqual([{ text: "1girl, smile", start: 0, kind: "plain" }]);
    expect(promptRuns("", null, null)).toEqual([]);
  });

  it("marks the server's ranges as hidden words, as given", () => {
    const text = "lowres, (alpha beta:1.2), gamma";
    const a = text.indexOf("alpha beta:1.2");
    const g = text.indexOf("gamma");
    const runs = promptRuns(text, null, [[a, a + 14], [g, g + 5]]);
    expect(join(runs)).toBe(text);
    expect(runs.filter((r) => r.kind === "hidden").map((r) => [r.text, r.word])).toEqual([
      ["alpha beta:1.2", a],
      ["gamma", g],
    ]);
  });

  it("lets a hidden range win over an identity match, kept as one word", () => {
    const text = "red eyes, smile";
    const runs = promptRuns(text, new Set(["red_eyes"]), [[0, 3], [2, 8]]);
    expect(join(runs)).toBe(text);
    expect(runs.filter((r) => r.kind === "hidden")).toEqual([{ text: "red eyes", start: 0, kind: "hidden", word: 0 }]);
    expect(runs.some((r) => r.kind === "lit")).toBe(false);
  });

  it("keeps an identity match outside the hidden ranges lit", () => {
    const text = "red eyes, smile";
    const runs = promptRuns(text, new Set(["red_eyes"]), [[10, 15]]);
    expect(runs.map((r) => r.kind)).toEqual(["lit", "plain", "hidden"]);
  });

  it("clamps ranges past the text", () => {
    expect(join(promptRuns("abc", null, [[1, 99], [-5, 0]]))).toBe("abc");
  });
});

describe("maskWord", () => {
  it("keeps the shape but none of the letters", () => {
    const m = maskWord("some word:1.2");
    expect(m).toHaveLength("some word:1.2".length);
    expect(m).not.toContain("some");
    expect(m[4]).toBe(" ");
    expect(m[9]).toBe(":");
  });

  it("swaps the marks of a tag that is punctuation only", () => {
    const m = maskWord("^_^");
    expect(m).toHaveLength(3);
    expect(m).not.toMatch(/[\^_]/);
  });
});
