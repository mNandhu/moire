import { expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import { newThread, reviseTurn, type Thread } from "./conversationState";
import { reopening, takeBack, withoutReopens } from "./conversationTurns";

const rain = { field: "Prompt" as const, before: "", after: "rain" };
const proposal = { reply: "Rain?", title: "", dropped: [], images: [], changes: [rain], calls: [{ did: "Looked up rain", got: "a long answer" }] };
const pending = { options: [proposal], base: DEFAULT_FORM, option: 0, skipped: [] };
const asked = { message: "Anything else?", reply: "" };

it("keeps an open proposal for the next turn, without what its lookups brought back", () => {
  const t: Thread = { ...newThread(1, DEFAULT_FORM), turns: [{ message: "Hi", reply: "Hello" }, asked], pending };
  const kept = reopening(t)!;
  expect(kept.at).toBe(1);
  expect(kept.turn).toBe(asked);
  expect(kept.pending.options[0].calls).toEqual([{ did: "Looked up rain", got: "" }]);
  expect(reopening({ ...t, pending: undefined })).toBeUndefined();
});

it("takes a refining message back, opening the proposal it settled again as the last turn", () => {
  const edits = { message: "", reply: "", edits: ["Steps 20 → 30"] };
  const t: Thread = { ...newThread(1, DEFAULT_FORM), turns: [
    reviseTurn(asked, proposal, [], []), edits,
    { message: "Make it snow", reply: "", reopens: { at: 0, turn: asked, pending } },
  ] };
  expect(takeBack(t, 2)).toEqual({ text: "Make it snow", pending, turns: [edits, asked] });
  // Nothing was open: the turns before it, as they were.
  const plain = { ...t, turns: [t.turns[0], { message: "Make it snow", reply: "" }] };
  expect(takeBack(plain, 1)).toEqual({ text: "Make it snow", pending: undefined, turns: [t.turns[0]] });
});

it("leaves the kept proposal on the newest turn only", () => {
  const turns = [{ ...asked, reopens: { at: 0, turn: asked, pending } }, asked];
  expect(withoutReopens(turns)[0].reopens).toBeUndefined();
  expect(withoutReopens(turns)[1]).toBe(asked);
});
