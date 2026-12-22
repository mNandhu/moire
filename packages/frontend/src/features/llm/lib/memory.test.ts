import { describe, expect, it } from "vitest";
import { fieldsError, fieldsOf, keyLabel, scopeText, sourceText, MAX_TEXT } from "./memory";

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
    expect(fieldsError({ ...base, text: "x".repeat(MAX_TEXT + 1) })).toMatch(/under 500/);
    expect(fieldsError({ ...base, text: "grain", scope: "character" })).toBe("Name the character first");
    expect(fieldsError({ ...base, text: "grain", scope: "character", scope_key: "ann" })).toBeNull();
  });

  it("says where it came from", () => {
    expect(sourceText({ source: { kind: "chat", thread: "t" } })).toBe("From a chat");
    expect(sourceText({ source: { kind: "settings" } })).toBe("Added here");
  });
});
