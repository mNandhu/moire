import { expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import { finishTurn, newThread, reviseTurn, withTurnIds, type Thread } from "./conversationState";
import { reopening, settledBy, takeBack, withoutReopens } from "./conversationTurns";

const rain = { field: "Prompt" as const, before: "", after: "rain" };
const proposal = { reply: "Rain?", title: "", dropped: [], images: [], changes: [rain], calls: [{ did: "Looked up rain", got: "a long answer" }] };
const pending = { options: [proposal], base: DEFAULT_FORM, option: 0, skipped: [] };
const asked = { id: 2, message: "Anything else?", reply: "" };

it("keeps an open proposal for the next turn, without what its lookups brought back", () => {
  const t: Thread = { ...newThread(1, DEFAULT_FORM), turns: [{ id: 1, message: "Hi", reply: "Hello" }, asked], pending };
  const kept = reopening(t, 2)!;
  expect(kept.turn).toEqual(asked);
  expect(kept.pending.options[0].calls).toEqual([{ did: "Looked up rain", got: "" }]);
  expect(reopening({ ...t, pending: undefined }, 2)).toBeUndefined();
});

it("takes a refining message back, opening the proposal it settled again as the last turn", () => {
  const edits = { id: 3, message: "", reply: "", edits: ["Steps 20 → 30"] };
  const t: Thread = { ...newThread(1, DEFAULT_FORM), turns: [
    reviseTurn(asked, proposal, [], []), edits,
    { id: 4, message: "Make it snow", reply: "", reopens: { turn: asked, pending } },
  ] };
  expect(takeBack(t, 4)).toEqual({ text: "Make it snow", pending, turns: [edits, asked] });
  // Nothing was open: the turns before it, as they were.
  const plain = { ...t, turns: [t.turns[0], { id: 5, message: "Make it snow", reply: "" }] };
  expect(takeBack(plain, 5)).toEqual({ text: "Make it snow", pending: undefined, turns: [t.turns[0]] });
  // Applied on another device since: it stays so.
  const applied = { ...t, turns: [finishTurn(asked, proposal, true, [], []), ...t.turns.slice(1)] };
  expect(takeBack(applied, 4)).toEqual({ text: "Make it snow", pending: undefined, turns: applied.turns.slice(0, 2) });
  // A turn already gone: nothing changes.
  expect(takeBack(plain, 9)).toEqual({});
});

it("keeps another turn's proposal when a message is taken back, or answered", () => {
  const t: Thread = { ...newThread(1, DEFAULT_FORM), pending: { ...pending, turn: 9 }, turns: [
    reviseTurn(asked, proposal, [], []), { id: 4, message: "Make it snow", reply: "", reopens: { turn: asked, pending: { ...pending, turn: 2 } } },
    { id: 9, message: "From the phone", reply: "" },
  ] };
  const back = takeBack(t, 4);
  expect(back.pending?.turn).toBe(2);
  expect(back.turns?.find(x => x.id === 9)?.open).toEqual(t.pending);
  // Sent over nothing of it: neither settled nor kept to open again.
  expect(settledBy(t, 4)).toBe(t.turns);
  expect(reopening(t, 4)).toBeUndefined();
  // Set aside for another device's, it is still the one a message settles.
  const aside: Thread = { ...t, turns: [{ ...asked, open: { ...pending, turn: 2 } }, t.turns[2]] };
  expect(settledBy(aside, 2)[0]).toMatchObject({ id: 2, revised: true });
  expect(settledBy(aside, 2)[0].open).toBeUndefined();
});

it("leaves the kept proposal on the newest turn only", () => {
  const turns = [{ ...asked, reopens: { turn: asked, pending } }, asked];
  expect(withoutReopens(turns)[0].reopens).toBeUndefined();
  expect(withoutReopens(turns)[1]).toBe(asked);
});

it("gives each new turn an id and a place after the rest, keeping the ones turns have", () => {
  const turns = [{ id: 4, message: "a", reply: "" }, { message: "b", reply: "" }, { message: "c", reply: "" }];
  const all = withTurnIds(turns);
  const [a, b, c] = all.map(t => t.id!);
  expect(a).toBe(4);
  expect(b).toBeGreaterThan(a);
  expect(c).toBeGreaterThan(b);
  expect(all.map(t => t.order)).toEqual([1, 2, 3]);
  expect(withTurnIds(all)).toBe(all);
  // One put between two gets a place between theirs; the rest keep theirs.
  expect(withTurnIds([all[0], { message: "d", reply: "" }, ...all.slice(1)]).map(t => t.order)).toEqual([1, 1.5, 2, 3]);
});

it("gives a private message and its exclusions back to the box as private", () => {
  const t = { ...newThread(1, DEFAULT_FORM), turns: [
    { id: 1, message: "Make it rain", reply: "Sure.", private: true, ignoredMemories: ["a"] },
  ] };
  expect(takeBack({ ...t, draftMemory: { ignoreMemories: ["b"] } }, 1).draftMemory)
    .toEqual({ private: true, ignoreMemories: ["a", "b"] });
  // Not last: another device added one since, and it stays.
  expect(takeBack({ ...t, turns: [...t.turns, { id: 2, message: "Else", reply: "" }] }, 1).turns?.map(x => x.id)).toEqual([2]);
});
