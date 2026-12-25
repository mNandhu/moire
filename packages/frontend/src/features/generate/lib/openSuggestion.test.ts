import { expect, it } from "vitest";
import { applyProposal, type Suggestion } from "../components/conversationLocks";
import { DEFAULT_FORM } from "./generateForm";
import { editProposals, editRequest, openSuggestion } from "./openSuggestion";

const add = (after: string, more: Partial<Suggestion> = {}): Suggestion => ({ field: "Prompt", before: "", after, ...more });
const base = { ...DEFAULT_FORM, prompt: "tree, day" };
const pending = (changes: Suggestion[], skipped: number[] = []) =>
  ({ options: [{ reply: "", title: "", changes, dropped: [], images: [], calls: [] }], option: 0, skipped, base });

it("leaves out what was applied, undone by hand or is held by a lock", () => {
  const p = pending([add("rain"), add("fog"), { field: "Prompt", before: "day", after: "night" }, add("lamp"), add("hat")], [3]);
  const now = { ...base, prompt: "tree, rain" };
  expect(openSuggestion(p, now, ["tag:hat"])).toEqual({ on: [add("fog")], off: [add("lamp")] });
});

it("sends the draft with the suggestion taken in: prompt, negative and cast", () => {
  const open = openSuggestion(pending([
    { field: "Prompt", before: "day", after: "night" }, add("fog", { field: "Negative" }), add("friend_(series)", { field: "Characters" }),
  ]), base);
  const sent = editRequest(base, [], open);
  expect(sent).toMatchObject({ current: "tree, night", tags: ["tree", "night"], characters: ["friend_(series)"] });
  expect(sent.negative_tags).toContain("fog");
  // The user's own words apart from a preset's, for their weights.
  expect(sent.negative).toBe("fog");
  expect(sent.open_suggestion?.draft.negative).toBe("");
  expect(editRequest(base, [])).not.toHaveProperty("open_suggestion");
});

it("keeps a written prompt's words as written, and reads the cast against the draft", () => {
  const word = add("a quiet scene", { literal: true });
  const open = openSuggestion(pending([word]), base);
  const [p] = editProposals([{ changes: [{ before: "", after: "a quiet scene" }, { before: "", after: "rain" }], characters: ["friend_(series)"] }], base, open);
  expect(p.changes).toEqual([word, add("rain"), { field: "Characters", before: "", after: "friend_(series)" }]);
});

it("adds what a refinement adds after the written words before it", () => {
  const empty = { ...DEFAULT_FORM, prompt: "" };
  const changes = [add("1girl", { literal: true }), add("black_hair"), add("a quiet scene", { literal: true }), add("rain")];
  expect(applyProposal(empty, changes, []).prompt).toBe("1girl, black hair, a quiet scene, rain");
});

it("leaves the tags of a character the suggestion takes out off the draft it makes", () => {
  const form = { ...base, characters: ["friend_(series)"] };
  const board = [{ key: "character:friend_(series)", label: "Friend", tags: [{ tag: "red_hair" }] }];
  const swap: Suggestion[] = [{ field: "Characters", before: "friend_(series)", after: "" }, { field: "Characters", before: "", after: "other_(series)" }];
  expect(editRequest(form, board).layers).toContain("red_hair");
  const sent = editRequest(form, board, openSuggestion(pending(swap), form));
  expect(sent.characters).toEqual(["other_(series)"]);
  expect(sent.layers ?? "").not.toContain("red_hair");
});
