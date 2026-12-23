import { describe, expect, it } from "vitest";
import { newThread, type Thread, type Turn } from "../components/conversationState";
import { setFeel } from "./brief";
import { DEFAULT_FORM } from "./generateForm";
import { hashOf } from "./ids";
import { fromParts, partId, toParts } from "./threadParts";
import { share } from "./threadShare";
import { NOT_SYNCED, outgoing, reconcile, sent, worthSaving, type Change, type Sync } from "./threadSync";

/** The rules of a merge one at a time; `threadSession.test.ts` runs whole
 * devices. */
const turn = (id: number, more: Partial<Turn> = {}): Turn => ({ id, order: id, message: `m${id}`, reply: `r${id}`, ...more });
const thread = (more: Partial<Thread> = {}): Thread => ({ ...newThread(1, DEFAULT_FORM), name: "Harbour", turns: [turn(1)], ...more });
const inStep = (t: Thread): Sync => sent(NOT_SYNCED, outgoing(t, NOT_SYNCED), 1);
const heard = (t: Thread, sync: Sync, ...changes: Change[]) => reconcile(t, sync, changes, sync.rev + 1, "me", true);
const brief = (more: object, undo?: object) => [{ id: 0, created: 1, undo, brief: { keep: [], change: [], avoid: [], concerns: [], verdicts: [], ...more } }] as unknown as Thread["branches"];
const item = (id: number, turnId?: number) => ({ id, text: `item ${id}`, source: turnId ? "chat" : "user", turn: turnId });

describe("what is sent", () => {
  it("leaves what is held back since as it was last shared", () => {
    const t = thread({ numbers: { x: 1 } });
    const now = { ...t, turns: [...t.turns, turn(2, { private: true, kept: "recipe" })], privateRecipe: true, draft: { ...t.draft, prompt: "held" } };
    const out = outgoing(now, inStep(t));
    expect(share(now, {}).withheld.has("desk")).toBe(true);
    expect("desk" in out.parts).toBe(false);
  });

  it("takes back what followed from a turn that turned private after it was sent", () => {
    const t = thread({ branches: brief({ keep: [item(5, 1)] }) });
    const sync = inStep(t);
    expect(partId.item(0, 5) in sync.base).toBe(true);
    const out = outgoing({ ...t, turns: [turn(1, { private: true })] }, sync);
    expect(out.parts["turn:1"]).toEqual({ private: true, order: 1 });
    expect(out.parts[partId.item(0, 5)]).toBeNull();
  });
});

describe("what a brief held before", () => {
  const feel = (text: string, turnId: number) => ({ id: 3, text, source: "chat", turn: turnId });
  const verdict = (id: number, turnId: number, more: object = {}) => ({ id, image: "x", verdict: "works", source: "chat", turn: turnId, ...more });
  const said = () => thread({
    turns: [turn(1), turn(2), turn(3)],
    branches: brief({
      feel: feel("third", 3), previousFeel: [feel("first", 1), feel("second", 2)],
      verdicts: [verdict(9, 3)], previousVerdicts: [verdict(8, 1), verdict(7, 2)],
    }),
  });

  it("is saved, sent and read back in order, and stands again once its successor's turn goes", () => {
    const t = said();
    const changes = Object.entries(share(t, {}).parts).map(([id, data]) => ({ id, data, by: "other" }));
    const { thread: there } = reconcile(newThread(2, DEFAULT_FORM), NOT_SYNCED, changes, 1, "me", false);
    expect(there.branches?.[0].brief).toMatchObject({ previousFeel: [{ text: "first" }, { text: "second" }], previousVerdicts: [{ id: 8 }, { id: 7 }] });
    const back = heard(there, inStep(there), { id: "turn:3", data: null, by: "other" }).thread.branches![0].brief;
    expect(back.feel?.text).toBe("second");
    expect(back.verdicts.map(v => v.id)).toEqual([7]);
  });

  it("stays here where a private turn said it", () => {
    const t = said();
    t.turns[1] = turn(2, { private: true });
    const { parts } = share(t, {});
    expect(Object.keys(parts).filter(id => /^(feel|verdict)/.test(id)).sort()).toEqual(["feel:0:1", "feel:0:3", "verdict:0:1", "verdict:0:3"]);
  });

  it("never shares a verdict given on a private turn", () => {
    const t = thread({ branches: brief({ verdicts: [{ id: 9, image: "x", verdict: "off", source: "user", private: true }] }) });
    const { parts, withheld } = share(t, {});
    expect(withheld.has("verdict:0:u9")).toBe(true);
    expect(JSON.stringify(parts)).not.toContain('"off"');
  });
});

describe("a feel a private turn gave", () => {
  it("stays here when the user rewords it", () => {
    const t = thread({ turns: [turn(1), turn(2, { private: true })], branches: brief({ feel: { id: 3, text: "hushed", source: "chat", turn: 2 }, previousFeel: [{ id: 3, text: "calm", source: "chat", turn: 1 }] }) });
    const b = t.branches![0];
    const reworded = { ...t, branches: [{ ...b, brief: setFeel(b.brief, "hushed, and dim") }] };
    const { parts } = share(reworded, {});
    expect(JSON.stringify(parts)).not.toContain("hushed");
    expect(JSON.stringify(parts)).toContain("calm");
  });
});

describe("what comes in", () => {
  it("takes its own write, whose answer was lost, as one", () => {
    const t = thread();
    const later = { ...t, turns: [turn(1, { reply: "since" })] };
    const written = share(t, {}).parts["turn:1"];
    const r = heard(later, NOT_SYNCED, { id: "turn:1", data: written, by: "me" });
    expect(r.thread.turns[0].reply).toBe("since");
    expect(r.sync.base["turn:1"]).toBe(hashOf(written));
    expect(r.sync.foreign).toEqual({});
    // Taken back here since, it doesn't return: the server hears it is gone.
    const gone = heard({ ...t, turns: [] }, NOT_SYNCED, { id: "turn:1", data: written, by: "me" });
    expect(gone.thread.turns).toEqual([]);
    expect(outgoing(gone.thread, gone.sync).parts["turn:1"]).toBeNull();
  });

  it("keeps what is held back here when another device deletes it", () => {
    const t = thread({ branches: brief({ keep: [item(5, 1)] }), turns: [turn(1, { private: true })] });
    const r = heard(t, { ...inStep(t), base: { ...inStep(t).base, [partId.item(0, 5)]: "old" } }, { id: partId.item(0, 5), data: null, by: "other" });
    expect(r.thread.branches?.[0].brief.keep.map(i => i.id)).toEqual([5]);
  });

  it("lets a turn's place, or its whole text, never replace a private one written here", () => {
    const t = thread({ turns: [turn(1, { private: true })] });
    for (const data of [{ private: true, order: 1 }, { message: "before", reply: "", order: 1 }]) {
      expect(heard(t, NOT_SYNCED, { id: "turn:1", data, by: "other" }).thread.turns[0].message).toBe("m1");
      expect(heard(t, inStep(t), { id: "turn:1", data, by: "other" }).thread.turns[0].message).toBe("m1");
    }
  });

  it("gives up Undo of a brief another device added to", () => {
    const t = thread({ branches: brief({ keep: [item(5)] }, { keep: [], change: [], avoid: [], concerns: [], verdicts: [] }) });
    expect(heard(t, inStep(t)).thread.branches?.[0].undo).toBeDefined();
    const r = heard(t, inStep(t), { id: partId.item(0, 6), data: { list: "keep", text: "item 6", source: "user" }, by: "other" });
    expect(r.thread.branches?.[0].brief.keep.map(i => i.id)).toEqual([5, 6]);
    expect(r.thread.branches?.[0].undo).toBeUndefined();
  });

  it("takes a name given elsewhere over one held back here", () => {
    const t = thread({ nameLocal: true, name: "Private words" });
    const r = heard(t, inStep(t), { id: "name", data: { name: "Given" }, by: "other" });
    expect(r.thread.name).toBe("Given");
    expect(r.thread.nameLocal).toBeFalsy();
  });

  it("never lowers the last number given", () => {
    const t = thread({ top: 9 });
    expect(heard(t, inStep(t), { id: "top", data: { n: 4 }, by: "other" }).thread.top).toBe(9);
    expect(heard(t, inStep(t), { id: "top", data: { n: 12 }, by: "other" }).thread.top).toBe(12);
  });

  it("keeps the later of two judgments of one pair", () => {
    const judged = (id: string, at: number) => ({ id, first: "x", second: "y", branch: 0, effect: "better", at }) as unknown as NonNullable<Thread["comparisons"]>[number];
    for (const [mine, theirs] of [[1, 2], [2, 1]]) {
      const t = thread({ comparisons: [judged("event-mine", mine)] });
      const r = heard(t, NOT_SYNCED, { id: partId.compare(t.comparisons![0]), data: judged("event-theirs", theirs), by: "other" });
      expect(r.thread.comparisons?.map(c => c.id)).toEqual([mine > theirs ? "event-mine" : "event-theirs"]);
    }
  });

  it("clears every judgment of a pair the server may hold, whichever stands", () => {
    const judged = (id: string, at: number, more: object = {}) => ({ id, first: "x", second: "y", branch: 0, effect: "better", at, stored: true, ...more }) as unknown as NonNullable<Thread["comparisons"]>[number];
    const t = thread({ comparisons: [judged("event-mine", 1, { held: true, heldIds: ["event-before"] })] });
    const r = heard(t, NOT_SYNCED, { id: partId.compare(t.comparisons![0]), data: judged("event-theirs", 2), by: "other" });
    expect(r.thread.comparisons).toMatchObject([{ id: "event-theirs", held: true, heldIds: ["event-before", "event-mine"] }]);
  });
});

describe("the checkpoints compared for an answer", () => {
  const side = (key: string) => ({ key, name: key, images: 4, scores: { count: 0, mean: null, stars: [] } });
  const advice = { current: side("hazel_v1"), other: side("hazel_v2"), tags: [{ tag: "fog", current: { state: "rarely" as const, rate: 0.2, n: 9, seen: 1, unsure: false }, other: null }], of: 8 };
  const at = partId.advice(1);

  it("are a part of their own, read back with the turn", () => {
    const t = thread({ turns: [turn(1, { advice })] });
    const parts = toParts(t);
    expect(parts[at]).toEqual(advice);
    expect(parts["turn:1"]).not.toHaveProperty("advice");
    expect(fromParts(parts, t).turns[0].advice).toEqual(advice);
    const { thread: there } = reconcile(newThread(2, DEFAULT_FORM), NOT_SYNCED,
      Object.entries(share(t, {}).parts).map(([id, data]) => ({ id, data, by: "other" })), 1, "me", false);
    expect(there.turns[0].advice).toEqual(advice);
  });

  it("stay here with a private turn, and are taken back from the server when it turns private", () => {
    const t = thread({ turns: [turn(1, { advice, private: true })] });
    const { parts, withheld } = share(t, {});
    expect(withheld.has(at)).toBe(true);
    expect(JSON.stringify(parts)).not.toContain("hazel");
    expect(outgoing(t, inStep(thread({ turns: [turn(1, { advice })] }))).parts[at]).toBeNull();
  });

  it("go when their turn does", () => {
    const t = thread({ turns: [turn(1, { advice }), turn(2)] });
    expect(outgoing({ ...t, turns: [turn(2)] }, inStep(t)).parts[at]).toBeNull();
    expect(heard(t, inStep(t), { id: "turn:1", data: null, by: "other" }, { id: at, data: null, by: "other" }).thread.turns.map(x => x.id)).toEqual([2]);
  });
});

describe("a run started in a conversation", () => {
  const ref = { id: "a".repeat(32), after: 1, at: 5 };
  it("is saved as its place in the log alone, and read back", () => {
    const t = thread({ runs: [ref] });
    const { parts } = outgoing(t, NOT_SYNCED);
    expect(parts[partId.run(ref.id)]).toEqual({ after: 1, at: 5 });
    expect(fromParts(toParts(t), newThread(2, DEFAULT_FORM)).runs).toEqual([ref]);
  });

  it("is enough to save a conversation with nothing else", () => {
    expect(worthSaving(newThread(1, DEFAULT_FORM))).toBe(false);
    expect(worthSaving({ ...newThread(1, DEFAULT_FORM), runs: [{ id: ref.id, at: 5 }] })).toBe(true);
  });

  it("comes from another browser and goes with it, beside one started here", () => {
    const here = { id: "b".repeat(32), at: 9 };
    const t = thread({ runs: [here] });
    const got = heard(t, inStep(t), { id: partId.run(ref.id), data: { after: 1, at: 5 }, by: "other" });
    expect(got.thread.runs).toEqual([ref, here]);
    const gone = heard(got.thread, got.sync, { id: partId.run(ref.id), data: null, by: "other" });
    expect(gone.thread.runs).toEqual([here]);
  });
});
