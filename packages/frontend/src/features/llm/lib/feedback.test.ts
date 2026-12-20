import { describe, expect, it } from "vitest";
import { feedbackCounts, modelName, shortModel, suggestedRemoval, verdicts } from "./feedback";
import type { Feedback } from "./llmApi";

const fb: Feedback = {
  image_id: "L1:a.png",
  model: "org/qwen2.5-vl-7b",
  secs: 2,
  at: 1,
  summary: "",
  matched: ["smile", "rain", "cross"],
  missed: [
    { tag: "umbrella", verdict: "absent", note: "", taggable: true },
    { tag: "red_scarf", verdict: "partial", note: "", taggable: true },
    { tag: "wet_hair", verdict: "tagger_missed", note: "", taggable: false },
    { tag: "halo", verdict: "absent", note: "", taggable: true },
  ],
  unwanted: [],
  fixes: [
    { op: "remove", tag: "halo", where: "positive", why: "", status: "known" },
    { op: "remove", tag: "cross", where: "positive", why: "", status: "known" },
    { op: "remove", tag: "umbrella", where: "negative", why: "", status: "known" },
  ],
  unchecked: [],
};

describe("suggestedRemoval", () => {
  it("is a positive prompt tag the model would remove", () => {
    expect(suggestedRemoval(fb, "halo")).toBe(true);
    expect(suggestedRemoval(fb, "umbrella")).toBe(false);
    expect(suggestedRemoval(fb, "smile")).toBe(false);
  });
});

describe("verdicts", () => {
  it("sorts the misses by verdict, suggested removals apart", () => {
    const v = verdicts(fb);
    expect(v.absent.map((m) => m.tag)).toEqual(["umbrella"]);
    expect(v.partial.map((m) => m.tag)).toEqual(["red_scarf"]);
    expect(v.found.map((m) => m.tag)).toEqual(["wet_hair"]);
    expect(v.removals.map((m) => m.tag)).toEqual(["halo"]);
  });
});

describe("feedbackCounts", () => {
  it("counts each part of the bar, leaving suggested removals out", () => {
    expect(feedbackCounts(fb)).toEqual({ tagger: 2, llm: 1, partial: 1, absent: 1 });
  });
});

describe("model names", () => {
  it("drop the provider path, and a legend keeps the first two words", () => {
    expect(modelName("org/qwen2.5-vl-7b")).toBe("qwen2.5-vl-7b");
    expect(modelName("local")).toBe("local");
    expect(shortModel("org/qwen2.5-vl-7b")).toBe("qwen2.5 vl");
  });
});
