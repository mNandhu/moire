import { describe, expect, it } from "vitest";
import { llmErrorText, plainLlmError } from "./llmErrors";

describe("plainLlmError", () => {
  it.each([
    ["Failed to fetch", "Lost the connection to Moiré"],
    ["The user aborted a request.", "The request was interrupted"],
    ["Request timed out", "The LLM took too long to answer"],
    ["401: Incorrect API key provided: sk-abc", "The LLM didn't accept the credentials"],
    ["429: rate limited", "The LLM is busy (rate limit): try again in a moment"],
    ["Unexpected token < in JSON at position 0", "The answer didn't make sense"],
    ["Expecting value: line 1 column 1 (char 0)", "The answer didn't make sense"],
  ])("%s", (raw, plain) => expect(plainLlmError(raw)).toBe(plain));

  it("leaves the server's own plain words alone", () => {
    expect(plainLlmError("LLM: Couldn't reach the LLM server")).toBe("LLM: Couldn't reach the LLM server");
    expect(llmErrorText(new Error("Failed to fetch"))).toBe("Lost the connection to Moiré");
  });
});
