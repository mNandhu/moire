import { describe, expect, it } from "vitest";
import { fixText } from "./fixText";

describe("fixText", () => {
  it("says each op in words", () => {
    expect(fixText({ op: "weight_up", tag: "red_eyes", where: "positive" })).toBe("More weight on red eyes, in the prompt");
    expect(fixText({ op: "weight_down", tag: "hat", where: "negative" })).toBe("Less weight on hat, in the negative");
    expect(fixText({ op: "add", tag: "smile", where: "positive" })).toBe("Add smile, in the prompt");
    expect(fixText({ op: "remove", tag: "rain", where: "positive" })).toBe("Remove rain, in the prompt");
  });
});
