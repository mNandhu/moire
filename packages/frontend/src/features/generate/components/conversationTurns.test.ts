import { inBox } from "./conversationTurns";
import { expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import { finishTurn, newThread, reviseTurn, withTurnIds, type Thread } from "./conversationState";
import { before, reopening, settledBy, takeBack, withOpenLast, withoutReopens } from "./conversationTurns";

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
  expect(takeBack(t, 4)).toEqual({ text: "Make it snow", pending: { ...pending, turn: 2 }, turns: [edits, asked] });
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

it("keeps the question asked about an open proposal after it", () => {
  const why = { id: 3, message: "Why?", reply: "For mood." };
  const t: Thread = { ...newThread(1, DEFAULT_FORM), turns: [
    reviseTurn(asked, proposal, [], []), why, { id: 4, message: "Snow", reply: "", reopens: { turn: asked, pending: { ...pending, turn: 2 } } },
  ] };
  expect(takeBack(t, 4)).toMatchObject({ turns: [asked, why], pending: { turn: 2 } });
  // An output's recipe taken: noted after the question, else before the proposal.
  const took = { id: 5, message: "", reply: "Using the settings of #1", recipe: true };
  expect(withOpenLast([asked, why], 2, [took])).toEqual([asked, why, took]);
  expect(withOpenLast([asked], 2, [took])).toEqual([took, asked]);
  expect(withOpenLast([why], undefined, [took])).toEqual([why, took]);
});

it("asks again over what the message was over then", () => {
  const open = { ...pending, turn: 2 };
  const base = { ...newThread(1, DEFAULT_FORM), turns: [asked, { id: 3, message: "Why?", reply: "For mood." }], pending: open };
  // A plain reply left it open.
  expect(before(base, 3)).toMatchObject({ turns: [asked], pending: open, over: 2, at: 1 });
  // It settled it: open again, in its place.
  const settled: Thread = { ...base, pending: undefined, turns: [
    reviseTurn(asked, proposal, [], []), { id: 3, message: "Snow", reply: "", reopens: { turn: asked, pending: open } }] };
  expect(before(settled, 3)).toMatchObject({ turns: [asked], pending: open, over: 2, again: true });
  // Applied on another device since, or gone: over none.
  const applied = { ...settled, turns: [finishTurn(asked, proposal, true, [], []), settled.turns[1]] };
  expect(before(applied, 3)).toMatchObject({ turns: [applied.turns[0]], over: undefined, again: false });
  expect(before(applied, 3).pending).toBeUndefined();
  expect(before({ ...settled, turns: [settled.turns[1]] }, 3).pending).toBeUndefined();
  // One another device opened after it isn't what it was over.
  const later = { ...base, turns: [{ id: 3, message: "Why?", reply: "" }, asked] };
  expect(before(later, 3)).toMatchObject({ pending: open, over: undefined });
});

it("leaves the kept proposal on the newest turn only", () => {
  const turns = [{ ...asked, reopens: { turn: asked, pending } }, asked];
  expect(withoutReopens(turns)[0].reopens).toBeUndefined();
  expect(withoutReopens(turns)[1]).toBe(asked);
  // But for one a plain reply left open: it can still be asked again.
  expect(withoutReopens(turns, 2)[0].reopens).toBeDefined();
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

it("puts a message in the box over what is there, which stays", () => {
  const a = { library: "lib:a.png" }, b = { library: "lib:b.png" };
  expect(inBox({ text: "" }, "Make it snow", [a])).toEqual({ text: "Make it snow", staged: [a] });
  expect(inBox({ text: "and a hat ", staged: [b] }, "Make it snow", [a])).toEqual({ text: "Make it snow\nand a hat", staged: [a, b] });
  // Pressed twice, or the same image on both: once.
  expect(inBox({ text: "Make it snow", staged: [a] }, "Make it snow", [a])).toEqual({ text: "Make it snow", staged: [a] });
  expect(inBox({ text: "typed" }, "Make it snow")).toEqual({ text: "Make it snow\ntyped", staged: undefined });
});
