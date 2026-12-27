import { MEMORY_TEXT_MAX } from "./limits";
import { describe, expect, it } from "vitest";
import { fieldsError, fieldsOf, forgetText, keyLabel, scopeText, sourceText } from "./memory";

describe("memory fields", () => {
  it("names where a memory applies", () => {
    expect(scopeText({ scope: "global", scope_key: "" })).toBe("Every chat");
    expect(scopeText({ scope: "style", scope_key: "film noir" })).toBe("Style: film noir");
    expect(keyLabel("global")).toBeNull();
    expect(keyLabel("checkpoint")).toBe("Checkpoint");
  });

  it("refuses what the server would", () => {
    const base = fieldsOf();
    expect(fieldsError(base)).toBe("Write the note first");
    expect(fieldsError(base, "example")).toBeNull();
    expect(fieldsError({ ...base, text: "x".repeat(MEMORY_TEXT_MAX + 1) })).toMatch(/under 500/);
    expect(fieldsError({ ...base, text: "grain", scope: "character" })).toBe("Name the character first");
    expect(fieldsError({ ...base, text: "grain", scope: "character", scope_key: "ann" })).toBeNull();
  });

  it("says where it came from", () => {
    expect(sourceText({ source: { kind: "chat", thread: "t" } })).toBe("From a chat");
    expect(sourceText({ source: { kind: "settings" } })).toBe("Added here");
  });
});

it("says what Forget all takes", () => {
  expect(forgetText(1)).toBe("1 saved memory goes for good.");
  expect(forgetText(0, 1)).toBe("1 dismissed suggestion goes for good.");
  expect(forgetText(2, 1)).toBe("2 saved memories and 1 dismissed suggestion go for good.");
});
