import { describe, expect, it } from "vitest";
import cases from "../../../../../backend/tests/fixtures/mirrored/query_cases.json";
import { allOf, parseQuery, QueryError, queryJson, serializeQuery, term, termText, tokenize, type TermKind } from "./query";

type Case = { q: string; ast?: unknown; error?: string; canonical?: string };

describe("query: the cases the backend parser shares", () => {
  for (const c of cases.cases as Case[]) {
    it(c.q || "<empty>", () => {
      if (c.error) {
        let code: string | undefined;
        try {
          parseQuery(c.q);
        } catch (e) {
          code = e instanceof QueryError ? e.code : String(e);
        }
        expect(code).toBe(c.error);
        return;
      }
      const node = parseQuery(c.q);
      expect(queryJson(node)).toEqual(c.ast);
      if (c.canonical != null) expect(serializeQuery(node)).toBe(c.canonical);
      expect(parseQuery(serializeQuery(node))).toEqual(node);
    });
  }
});

const ODD = [":d", ";)", ":)", ">_<", "^_^", "-_-", "(9)", "\\m/", "star*", "or", "AND", "not", "lora:x", 'say "hi"', "a\\b", "x)", "(x", ")", "furina_(genshin_impact)", "2b_(nier:automata)"];

describe("termText", () => {
  for (const kind of ["tag", "ai", "manual", "prompt", "character", "file"] as TermKind[]) {
    it(`reads back as the same ${kind} term`, () => {
      for (const v of ODD) {
        const t = term(kind, v);
        const toks = tokenize(termText(t));
        expect(toks).toHaveLength(1);
        expect(toks[0].type === "TERM" && toks[0].term).toEqual(t);
      }
    });
  }
});

describe("allOf", () => {
  it("ANDs a query with more terms, bracketing an OR", () => {
    expect(allOf("a or b", term("lora", "style"))).toBe("(a or b) lora:style");
    expect(allOf(term("character", "furina_(genshin_impact)"), term("tag", "hat"))).toBe("character:furina_(genshin_impact) hat");
    expect(allOf("", null)).toBe("");
  });
});
