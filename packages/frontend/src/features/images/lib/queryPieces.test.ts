import { describe, expect, it } from "vitest";
import { checkPieces, commitTyped, pieceOf, rejectedAt, rejectionText, splitPieces } from "./queryPieces";

describe("splitPieces", () => {
  it("is one piece per chip, operator or bracket, a minus joined to what it negates", () => {
    expect(splitPieces("char:furina (black_tuxedo OR suit) -hat -(a b)")).toEqual([
      "char:furina",
      "(",
      "black_tuxedo",
      "OR",
      "suit",
      ")",
      "-hat",
      "-(",
      "a",
      "b",
      ")",
    ]);
    expect(splitPieces('in-prompt:"long hair" furina_(genshin_impact)')).toEqual(['in-prompt:"long hair"', "furina_(genshin_impact)"]);
  });

  it("splits text that doesn't lex on whitespace", () => {
    expect(splitPieces('a "b c')).toEqual(["a", '"b', "c"]);
  });
});

describe("pieceOf", () => {
  it("says what each piece is", () => {
    expect(pieceOf("-hat")).toEqual({ type: "term", term: { type: "term", kind: "tag", value: "hat" }, negated: true });
    expect(pieceOf("or")).toEqual({ type: "op", op: "OR" });
    expect(pieceOf("-(")).toEqual({ type: "open", negated: true });
    expect(pieceOf(")")).toEqual({ type: "close" });
    expect(pieceOf('"abc')).toEqual({ type: "bad" });
  });
});

describe("commitTyped", () => {
  it("commits at a space, as a paste does", () => {
    expect(commitTyped("char:furina ", false)).toEqual({ pieces: ["char:furina"], rest: "" });
    expect(commitTyped("char:furina black_tux", false)).toEqual({ pieces: ["char:furina"], rest: "black_tux" });
    expect(commitTyped("char:furina black_tuxedo", true)).toEqual({ pieces: ["char:furina", "black_tuxedo"], rest: "" });
  });

  it("keeps a quoted value typing until it closes", () => {
    expect(commitTyped('a in-prompt:"long ha', false)).toEqual({ pieces: ["a"], rest: 'in-prompt:"long ha' });
    expect(commitTyped('in-prompt:"long hair" ', false)).toEqual({ pieces: ['in-prompt:"long hair"'], rest: "" });
  });

  it("commits operators and brackets as their own pieces", () => {
    expect(commitTyped("(a or ", false)).toEqual({ pieces: ["(", "a", "or"], rest: "" });
  });
});

describe("checkPieces", () => {
  it("marks the pieces an error covers", () => {
    expect(checkPieces(["a", "or"])).toEqual({ ok: false, code: "dangling_operator", at: [1] });
    expect(checkPieces(["(", "a"])).toEqual({ ok: false, code: "unclosed_bracket", at: [0] });
    expect(checkPieces(["a", "(", "b", ")"])).toEqual({ ok: true });
  });
});

describe("rejectionText", () => {
  it("says why the server refused a query", () => {
    expect(rejectionText("search query: no outfit 'nope'")).toBe("No outfit is called \u201cnope\u201d");
    expect(rejectionText("search query: unclosed_bracket")).toBe("This bracket isn't closed");
    expect(rejectionText("'*a*' matches too many tags; narrow it")).toBe("A pattern matches too many tags: narrow it");
    expect(rejectionText("search query: untagged_has_tag")).toBe("Untagged images have no AI or manual tags");
    expect(rejectionText("something else")).toBe("something else");
  });
});

describe("rejectedAt", () => {
  it("marks the term the server refused", () => {
    expect(rejectedAt(["a", "or", "outfit:nope"], "search query: no outfit 'nope'")).toEqual([2]);
    expect(rejectedAt(["*ab*", "c"], "'*ab*' matches too many tags; narrow it")).toEqual([0]);
    expect(rejectedAt(["a", "or", "b"], "search query: what")).toEqual([0, 2]);
    expect(rejectedAt(["a", "ai:b", "manual:c"], "search query: untagged_has_tag")).toEqual([1, 2]);
  });
});
