import { describe, expect, it } from "vitest";
import { queryLevels, withLevels } from "./levelQuery";

describe("queryLevels", () => {
  it("reads a top-level level term or a group of them", () => {
    expect(queryLevels("")).toEqual([]);
    expect(queryLevels("lake level:Sensitive")).toEqual(["sensitive"]);
    expect(queryLevels("lake (level:general or level:unknown)")).toEqual(["general", "unknown"]);
  });

  it("leaves levels the viewer wrote elsewhere alone", () => {
    expect(queryLevels("-level:general")).toEqual([]);
    expect(queryLevels("lake or level:general")).toEqual([]);
    expect(queryLevels("(level:general or lake)")).toEqual([]);
    expect(queryLevels("level:spicy")).toEqual([]);
    expect(queryLevels("(a")).toEqual([]);
  });
});

describe("withLevels", () => {
  it("adds, replaces and removes the level group", () => {
    expect(withLevels("", ["general"])).toBe("level:general");
    expect(withLevels("lake", ["general", "sensitive"])).toBe("lake (level:general or level:sensitive)");
    expect(withLevels("level:general lake", ["sensitive"])).toBe("lake level:sensitive");
    expect(withLevels("lake (level:general or level:sensitive)", [])).toBe("lake");
    expect(withLevels("level:general", [])).toBe("");
  });

  it("keeps a level written under NOT or with other terms", () => {
    expect(withLevels("-level:general", ["unknown"])).toBe("-level:general level:unknown");
    expect(withLevels("lake or level:general", ["sensitive"])).toBe("(lake or level:general) level:sensitive");
  });

  it("leaves a query that doesn't parse as it is", () => {
    expect(withLevels("(a", ["general"])).toBe("(a");
  });
});
