import { describe, expect, it } from "vitest";
import { aliasSwapWords, swapAliases } from "./promptAliases";

const places = { eyes_closed: { alias_of: "closed_eyes" }, longhair: { alias_of: "long_hair" }, solo: {} };

describe("swapAliases", () => {
  it("swaps every alias for its tag, weights and groups kept", () => {
    const s = swapAliases("1girl, (eyes_closed:1.2), solo, [longhair]", places);
    expect(s).toEqual({ text: "1girl, (closed eyes:1.2), solo, [long hair]", changes: [{ from: "eyes_closed", to: "closed eyes" }, { from: "longhair", to: "long hair" }] });
  });

  it("leaves a prompt with no alias alone", () => {
    expect(swapAliases("1girl, solo", places)).toEqual({ text: "1girl, solo", changes: [] });
    expect(swapAliases("1girl, eyes_closed", undefined)).toEqual({ text: "1girl, eyes_closed", changes: [] });
  });

  it("leaves an alias whose tag is already in to Clean up", () => {
    for (const text of ["closed_eyes, eyes_closed, solo", "(smile, closed eyes:0.9), eyes_closed", "eyes_closed, solo, closed_eyes"]) {
      expect(swapAliases(text, places)).toEqual({ text, changes: [] });
    }
    const two = { ...places, eye_closed: { alias_of: "closed_eyes" } };
    expect(swapAliases("eye_closed, solo, eyes_closed", two).text).toBe("closed eyes, solo, eyes_closed");
  });

  it("swaps one whose tag is in another chunk, where a repeat stays", () => {
    expect(swapAliases("closed_eyes BREAK eyes_closed", places).text).toBe("closed_eyes BREAK closed eyes");
  });

  it("names the count", () => {
    const swap = { from: "longhair", to: "long hair" };
    expect(aliasSwapWords({ changes: [] })).toBeNull();
    expect(aliasSwapWords({ changes: [swap] })).toBe("Swap 1 alias for its tag");
    expect(aliasSwapWords({ changes: [swap, swap, swap] })).toBe("Swap 3 aliases for their tags");
  });
});
