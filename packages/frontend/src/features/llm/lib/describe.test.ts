import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import type { Suggestion } from "@/features/generate/components/conversationLocks";
import { EMPTY_DESK, landed, modeOf, readDesks, refinement, saveDesks, takeWritten, writtenOptions, type Open } from "./describe";
import type { Written } from "./llmApi";

const words = (...tags: string[]): Suggestion[] => tags.map((after) => ({ field: "Prompt", before: "", literal: true, after }));
const cast = (...names: string[]): Suggestion[] => names.map((after) => ({ field: "Characters", before: "", after }));
const proposal = (changes: Suggestion[], reply = "") => ({ reply, title: "", changes, dropped: [], images: [], calls: [] });
const open = (changes: Suggestion[], skipped: number[] = [], form = DEFAULT_FORM): Open => ({
  options: [proposal(changes)], option: 0, skipped, base: form, asked: "a pier at night", turns: [],
});

describe("takeWritten", () => {
  it("replaces the prompt, or adds after it what isn't there yet", () => {
    const form = { ...DEFAULT_FORM, prompt: "pier, smile,", characters: ["hero_(series)"] };
    const parts = [...words("pier", "(blue eyes:1.2)"), ...cast("hero_(series)", "friend_(series)")];
    expect(takeWritten(form, parts, "replace")).toMatchObject({ prompt: "pier, (blue eyes:1.2)", characters: ["hero_(series)", "friend_(series)"] });
    expect(takeWritten(form, parts, "append").prompt).toBe("pier, smile, (blue eyes:1.2)");
  });
  it("leaves the prompt alone when no words are taken", () => {
    const form = { ...DEFAULT_FORM, prompt: "smile" };
    expect(takeWritten(form, cast("friend_(series)"), "replace")).toMatchObject({ prompt: "smile", characters: ["friend_(series)"] });
  });
});

describe("refinement", () => {
  it("sends what is still on, and says what was turned off", () => {
    const got = refinement("write", open([...words("pier", "crowd"), ...cast("friend_(series)")], [1]), DEFAULT_FORM);
    expect(got).toMatchObject({ words: "pier", characters: ["friend_(series)"] });
    expect(got.conversation).toMatch(/a pier at night[\s\S]*still open \(not applied\).*\+pier/);
    expect(got.conversation).toMatch(/crowd/);
    expect(got.turns[0].declined?.map((c) => c.after)).toEqual(["crowd"]);
  });
  it("leaves out an edit's changes the draft no longer fits", () => {
    const base = { ...DEFAULT_FORM, prompt: "smile, rain" };
    const changes: Suggestion[] = [{ field: "Prompt", before: "rain", after: "" }, { field: "Prompt", before: "", after: "lantern" }];
    const { conversation } = refinement("edit", open(changes, [], base), { ...base, prompt: "smile" });
    expect(conversation).toContain("+lantern");
    expect(conversation).not.toContain("rain");
  });
});

describe("writtenOptions", () => {
  it("carries the refined prompt's characters and marks tags not plainly known", () => {
    const w: Written = { title: "Pier", terms: [{ tag: "pier", status: "known" }, { tag: "paper_lantern", status: "library" }, { tag: "haze_glow", status: "unknown" }], dropped: [], characters: ["new_(series)"], hidden: 0 };
    const { options, marks } = writtenOptions([w], ["friend_(series)"]);
    expect(options[0].changes.map((c) => c.after)).toEqual(["pier", "paper lantern", "friend_(series)", "new_(series)"]);
    expect(options[0].dropped).toEqual(["haze_glow"]);
    expect(marks["paper lantern"].status).toBe("library");
    expect(marks.pier).toBeUndefined();
  });
});

describe("modeOf", () => {
  const form = { ...DEFAULT_FORM, prompt: "smile" };
  const remix = (image: string) => ({ ...form, remix: { image, seed: null } });
  it("keeps the mode picked, but opens a new remix on Edit", () => {
    expect(modeOf(EMPTY_DESK, form)).toBe("write");
    expect(modeOf({ ...EMPTY_DESK, mode: "edit" }, form)).toBe("edit");
    expect(modeOf({ ...EMPTY_DESK, mode: "edit" }, DEFAULT_FORM)).toBe("write");
    // Tags in the negative are something to edit; a preset's are its own.
    expect(modeOf({ ...EMPTY_DESK, mode: "edit" }, { ...DEFAULT_FORM, negative: "blurry" })).toBe("edit");
    expect(modeOf({ ...EMPTY_DESK, mode: "edit" }, { ...DEFAULT_FORM, negativePreset: { id: 1, name: "n", kind: "negative", text: "blurry" } as unknown as typeof DEFAULT_FORM["negativePreset"] })).toBe("write");
    expect(modeOf({ ...EMPTY_DESK, mode: "write" }, remix("L1:a.png"))).toBe("edit");
    expect(modeOf({ ...EMPTY_DESK, mode: "write", modeFor: "L1:a.png" }, remix("L1:a.png"))).toBe("write");
    expect(modeOf({ ...EMPTY_DESK, mode: "write", modeFor: "L1:a.png" }, remix("L1:b.png"))).toBe("edit");
  });
});

describe("landed", () => {
  const next = { base: DEFAULT_FORM, asked: "warmer", turns: [], options: [proposal(words("lantern"))] };
  it("clears the message sent, not one typed over it since", () => {
    expect(landed({ ...EMPTY_DESK, text: "warmer " }, "write", next).text).toBe("");
    expect(landed({ ...EMPTY_DESK, text: "warmer, and later" }, "write", next).text).toBe("warmer, and later");
  });
  it("proposing nothing, only says so", () => {
    expect(landed({ ...EMPTY_DESK, text: "warmer" }, "write", { ...next, options: [proposal([], "It is warm already.")] }))
      .toEqual({ note: "It is warm already." });
  });
});

it("closes the open suggestion a message left nothing of", () => {
  const open = { options: [], base: DEFAULT_FORM, option: 0, skipped: [], asked: "x", turns: [] };
  const none = { options: [{ reply: "", title: "", changes: [], dropped: [], images: [], calls: [] }], base: DEFAULT_FORM, asked: "no hat", turns: [] };
  const desk = { text: "no hat", open: { edit: open } };
  expect(landed(desk, "edit", none, true)).toEqual({ note: "Nothing is left of the suggestion.", open: { edit: undefined }, text: "" });
  expect(landed(desk, "edit", none)).toEqual({ note: "Nothing to change for that." });
});

describe("the session store", () => {
  beforeEach(() => sessionStorage.clear());
  it("keeps what is typed and what waits, not what was on its way", () => {
    saveDesks({ 1: { text: "pier", open: { write: open(words("pier")) }, asking: { kind: "write", calls: [] }, mode: "edit", modeFor: "L1:a.png" }, 2: EMPTY_DESK });
    expect(Object.keys(readDesks())).toEqual(["1"]);
    expect(readDesks()[1]).toMatchObject({ text: "pier", mode: "edit", modeFor: "L1:a.png", open: { write: { asked: "a pier at night" } } });
    expect(readDesks()[1].asking).toBeUndefined();
    sessionStorage.setItem("moire.generate.assistant.v1", "{oops");
    expect(readDesks()).toEqual({});
  });
});
