import { describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import {
  byRecency, conversationContext, finishTurn, MAX_THREADS, newNumbers, newThread, nextThreadId, recipeEdits, reviewableTurn, saveThreads, storageKey, storedThreads,
  threadName, toProposals, type Turn,
} from "./conversationState";

it("lists the user's recipe edits by part, leaving out what the model has no use for", () => {
  const before = { ...DEFAULT_FORM, prompt: "1girl, hat, (smile:1.2)", checkpoint: "a.safetensors", sampling: { steps: 20 } };
  const after = {
    ...before, prompt: "1girl, (smile:1.2), red_scarf", negative: "blurry", characters: ["furina_(genshin_impact)"],
    checkpoint: "b.safetensors", width: 1024, height: 1024, sampling: { steps: 30, cfg: 5 },
    seed: { mode: "fixed" as const, value: 42 }, count: 8, name: "Mine",
  };
  expect(recipeEdits(before, after)).toEqual([
    "Prompt +red_scarf, −hat",
    "Negative +blurry",
    "Characters +furina_(genshin_impact)",
    "Checkpoint a.safetensors → b.safetensors",
    `Size ${DEFAULT_FORM.width}×${DEFAULT_FORM.height} → 1024×1024`,
    "Steps 20 → 30",
    "Cfg default → 5",
    "Seed random → 42",
  ]);
  expect(recipeEdits(before, { ...before, count: 3 })).toEqual([]);
  expect(recipeEdits({ ...before, checkpoint: null }, before)).toEqual([]);
});

it("gives the model the edits the user made", () => {
  const t = { ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", edits: ["Prompt +hat", "Steps 20 → 30"] }] };
  expect(conversationContext(t, DEFAULT_FORM)).toContain("User edited the recipe: Prompt +hat; Steps 20 → 30");
});

it("tells the model which suggestions the user dismissed or turned down", () => {
  const c = (after: string) => ({ field: "Prompt" as const, before: "", after });
  const t = { ...newThread(1, DEFAULT_FORM), turns: [
    { message: "a", reply: "Try a hat", changes: [c("hat")], dismissed: true },
    { message: "b", reply: "Scarf and gloves", changes: [c("scarf")], declined: [c("gloves")], recipe: true },
  ] };
  const text = conversationContext(t, DEFAULT_FORM);
  expect(text).toContain("User dismissed the suggestion, nothing applied: Prompt +hat");
  expect(text).not.toContain("Scarf and gloves");
  expect(text).toContain("User applied: Prompt +scarf");
  expect(text).toContain("User turned down (leave out, and don't suggest again unless they ask): Prompt +gloves");
});

it("keeps what was turned down when the turn is only summed up", () => {
  const c = (after: string) => ({ field: "Prompt" as const, before: "", after });
  const t = { ...newThread(1, DEFAULT_FORM), turns: [
    { message: "warmer", reply: "", changes: [c("scarf")], declined: [c("gloves")], recipe: true },
    ...Array.from({ length: 60 }, (_, i) => ({ message: `wish ${i} ` + "x".repeat(400), reply: "ok" })),
  ] };
  expect(conversationContext(t, DEFAULT_FORM)).toContain("- User: warmer; applied: Prompt +scarf; turned down: Prompt +gloves");
});

const sky = { field: "Prompt" as const, before: "", after: "sky" };
const fog = { field: "Prompt" as const, before: "", after: "fog" };
const rain = { field: "Prompt" as const, before: "", after: "rain" };
const proposal = { reply: "Weather", title: "", changes: [sky, fog, rain], dropped: [], images: [], calls: [{ did: "Looked", got: "Found" }] };

it("settles an applied proposal: what was applied, turned down and held by a lock", () => {
  const turn = finishTurn({ message: "m", reply: "" }, proposal, true, [1], ["tag:sky"]);
  expect(turn).toEqual({
    message: "m", reply: "Weather", calls: proposal.calls, changes: [rain], declined: [fog], held: [sky], recipe: true,
  });
  const text = conversationContext({ ...newThread(1, DEFAULT_FORM), turns: [turn] }, DEFAULT_FORM);
  expect(text).toContain("Held by a lock: Prompt +sky");
});

it("settles a dismissed proposal with everything it suggested", () => {
  expect(finishTurn({ message: "m", reply: "" }, proposal, false, [1], ["tag:sky"])).toMatchObject({
    changes: [sky, fog, rain], dismissed: true,
  });
});

it("reads the edit route's answers as proposals, with only the character slots that changed", () => {
  const [p] = toProposals([{
    reason: "Why", changes: [{ before: "a", after: "b" }], negative: [{ before: "", after: "blurry" }],
    characters: ["x", "z"],
  }], ["x", "y"]);
  expect(p.reply).toBe("Why");
  expect(p.changes).toEqual([
    { field: "Prompt", before: "a", after: "b" },
    { field: "Negative", before: "", after: "blurry" },
    { field: "Characters", slot: 1, before: "y", after: "z" },
  ]);
});

it("names a thread from the written title, else the message's first words up to a comma", () => {
  expect(threadName("a girl, red hair, smiling at the sea", [{ ...proposal, title: "Sea" }])).toBe("Sea");
  expect(threadName("a girl, red hair, smiling at the sea", [proposal])).toBe("a girl");
  expect(threadName("one two three four five six seven", [proposal])).toBe("one two three four five six");
});

it("lists threads by their latest turn, those never timed last in the order used", () => {
  const t = (id: number, last?: number) => ({ ...newThread(id, DEFAULT_FORM), last });
  expect(byRecency([t(1, 10), t(2), t(3, 30), t(4)]).map(x => x.id)).toEqual([3, 1, 2, 4]);
});

describe("saving threads", () => {
  const thread = (id: number) => ({
    ...newThread(id, DEFAULT_FORM),
    turns: [{ message: "", reply: "r", calls: [{ did: "Searched", got: "a long answer" }] }],
  });
  const memory = (limit = Infinity) => {
    const items = new Map<string, string>();
    return {
      items,
      setItem: (key: string, value: string) => {
        if (value.length > limit) throw new DOMException("full", "QuotaExceededError");
        items.set(key, value);
      },
    };
  };

  it("keeps at most the 50 most recent, without what lookups returned", () => {
    const store = memory();
    expect(saveThreads(store, Array.from({ length: 60 }, (_, i) => thread(i + 1)))).toEqual({
      dropped: Array.from({ length: 60 - MAX_THREADS }, (_, i) => MAX_THREADS + i + 1),
    });
    const saved = JSON.parse(store.items.get(storageKey)!);
    expect(saved).toHaveLength(50);
    expect(saved[0].id).toBe(1);
    expect(saved[0].turns[0].calls).toEqual([{ did: "Searched", got: "" }]);
  });

  it("drops the oldest threads until the rest fit, and says when even one doesn't", () => {
    const one = JSON.stringify(storedThreads([thread(1)])).length;
    const store = memory(one * 2 + 10);
    expect(saveThreads(store, [thread(1), thread(2), thread(3), thread(4)])).toEqual({ dropped: [3, 4] });
    expect(JSON.parse(store.items.get(storageKey)!).map((t: { id: number }) => t.id)).toEqual([1, 2]);
    // Nothing written: nothing is said dropped, so nothing leaves memory.
    expect(saveThreads(memory(10), [thread(1), thread(2)])).toEqual({ dropped: [], problem: "full" });
  });

  it("says storage is unavailable on any other failure", () => {
    const store = { setItem: () => { throw new Error("denied"); } };
    expect(saveThreads(store, [thread(1), thread(2)])).toEqual({ dropped: [], problem: "unavailable" });
  });
});

it("never gives a new thread the id of one deleted", () => {
  const first = nextThreadId([{ id: 1 }]);
  expect(first).toBeGreaterThan(1);
  // The newest deleted at once: its id still isn't given again.
  expect(nextThreadId([{ id: 1 }])).toBeGreaterThan(first);
  // One read of the clock: two could straddle a millisecond.
  const ahead = Date.now() + 60_000;
  expect(nextThreadId([{ id: ahead }])).toBe(ahead + 1);
});

describe("numbering outputs", () => {
  it("numbers new outputs after the highest so far, in turn order", () => {
    expect(newNumbers(undefined, [["a", "b"], ["c"]])).toEqual({ a: 1, b: 2, c: 3 });
    expect(newNumbers({ a: 1, b: 2 }, [["a", "b"], ["c", "d"]])).toEqual({ c: 3, d: 4 });
  });

  it("keeps a gap for a batch gone, and never moves a number once given", () => {
    // #2 was in a batch since deleted: the next one is #4, not #2.
    expect(newNumbers({ a: 1, b: 2, c: 3 }, [["a"], [], ["c", "d"]])).toEqual({ d: 4 });
  });

  it("waits for a batch still loading so a later one doesn't take its numbers", () => {
    expect(newNumbers({}, [["a"], null, ["c"]])).toEqual({ a: 1 });
  });
});

describe("conversation context", () => {
  const turn = (message: string, extra: Partial<Turn> = {}): Turn => ({ message, reply: "ok", ...extra });
  const withTurns = (turns: Turn[], locks: string[] = []) => ({ ...newThread(1, DEFAULT_FORM), turns, locks });

  it("puts the history first and what changes between requests after it", () => {
    const text = conversationContext(withTurns([turn("make it rain")], ["Prompt"]), DEFAULT_FORM, undefined, "1girl, rain");
    expect(text.indexOf("User: make it rain")).toBeLessThan(text.indexOf("Generation:"));
    expect(text.indexOf("User: make it rain")).toBeLessThan(text.indexOf("Locked: Prompt"));
    expect(text.indexOf("Generation:")).toBeLessThan(text.indexOf("Selected image prompt: 1girl, rain"));
  });

  it("starts the same when a turn is added, so the prefix can be reused", () => {
    const turns = [turn("hat"), turn("smile")];
    const before = conversationContext(withTurns(turns), DEFAULT_FORM);
    const after = conversationContext(withTurns([...turns, turn("rain")]), { ...DEFAULT_FORM, width: 1024 }, undefined, "x");
    const history = before.slice(0, before.indexOf("Now:"));
    expect(after.startsWith(history)).toBe(true);
  });

  it("cuts a very long turn and still reads the ones before it", () => {
    const text = conversationContext(withTurns([
      turn("first wish: keep it rainy"), turn("x".repeat(20000)), turn("a"), turn("b"), turn("c"),
    ]), DEFAULT_FORM);
    expect(text).toContain("User: first wish: keep it rainy");
    expect(text).toContain("User: xxx");
    expect(text.length).toBeLessThanOrEqual(16000);
  });

  it("sums up the earlier turns that don't fit, the first ones kept", () => {
    const turns = Array.from({ length: 80 }, (_, i) => turn(`wish ${i} ` + "y".repeat(400)));
    const text = conversationContext(withTurns(turns), DEFAULT_FORM, undefined, "z".repeat(5000));
    expect(text.length).toBeLessThanOrEqual(16000);
    expect(text).toMatch(/^Earlier turns, in short \(\d+\):\n- User: wish 0 /);
    expect(text).toContain("User: wish 79 ");
    expect(text).toContain("Selected image prompt: zzz");
  });

  it("keeps the latest turns and the selected image when they are long", () => {
    const turns = [turn("a".repeat(5000)), turn("b".repeat(5000)), turn("c".repeat(5000))];
    const text = conversationContext(withTurns(turns), DEFAULT_FORM, undefined, "z".repeat(5000));
    expect(text.length).toBeLessThanOrEqual(16000);
    for (const c of ["User: aaa", "User: bbb", "User: ccc", "Generation:", "Selected image prompt: zzz"]) expect(text).toContain(c);
  });

  it("gives a rendered prompt once, then what changed from the batch before", () => {
    const batch = (id: number, prompt: string) => turn("", {
      reply: "", batch: { id, created: id, recipe: { ...DEFAULT_FORM, prompt } },
    });
    const text = conversationContext(withTurns([
      batch(1, "1girl, hat, rain"), batch(2, "1girl, hat, rain"), batch(3, "1girl, rain, smile"),
    ]), DEFAULT_FORM);
    expect(text).toContain("Rendered prompt: 1girl, hat, rain");
    expect(text).toContain("Rendered the same prompt as the last batch");
    expect(text).toContain("Rendered the last batch's prompt with +smile, −hat");
  });

  it("names library images by file, not their whole id", () => {
    const text = conversationContext(withTurns([turn("find beach", { images: ["2:outputs/2026/beach_001.png"] })]), DEFAULT_FORM);
    expect(text).toContain("Shown from the library: beach_001.png");
    expect(text).not.toContain("outputs/2026");
  });
});

it("tells the model of LoRA strength and switch, prefix, layers, outfit and struck identity tags", () => {
  const before = {
    ...DEFAULT_FORM, characters: ["alice"], prefix: { id: "p", text: "masterpiece, best quality" },
    blocks: [...DEFAULT_FORM.blocks, { kind: "text" as const, id: "t", text: "rain" }],
    loras: [{ name: "style.safetensors", strength: 0.8 }],
    outfits: { alice: { id: "o1", name: "Casual", tags: ["hat", "scarf"], dropped: [] } },
    identityOff: {}, loraOff: [],
  };
  const after = {
    ...before, prefix: { id: "p", text: "masterpiece" },
    blocks: [...DEFAULT_FORM.blocks, { kind: "text" as const, id: "t", text: "rain, fog" }],
    loras: [{ name: "style.safetensors", strength: 1, off: true }],
    outfits: { alice: { id: "o1", name: "Casual", tags: ["hat", "scarf"], dropped: ["scarf"] } },
    identityOff: { alice: ["red_eyes"] }, loraOff: ["alice"],
  };
  expect(recipeEdits(before, after)).toEqual([
    "Prefix −best_quality",
    "Other layers +fog",
    "alice outfit −scarf",
    "alice identity tags −red_eyes",
    "alice LoRA off",
    "LoRA style.safetensors strength 0.8 → 1",
    "LoRA style.safetensors off",
  ]);
  expect(recipeEdits(before, { ...before, outfits: { alice: { id: "o2", name: "Swimsuit", tags: [], dropped: [] } } }))
    .toEqual(["alice outfit Casual → Swimsuit"]);
  // A character just picked: only the Characters line, not what the page filled in.
  expect(recipeEdits(before, { ...before, characters: ["alice", "bob"], outfits: { ...before.outfits, bob: { id: "o3", name: "Coat", tags: [], dropped: [] } } }))
    .toEqual(["Characters +bob"]);
});

it("keeps replies influenced by memory, private turns and explicit references out of subsequent context", () => {
  const thread = newThread(1, DEFAULT_FORM);
  const context = conversationContext({
    ...thread,
    turns: [
      { message: "Earlier direction", reply: "Ordinary reply" },
      { message: "Try a new look", reply: "SECRET SAVED TASTE", usedMemories: ["id"] },
      { message: "SECRET PRIVATE INPUT", reply: "Private response", private: true },
      { message: "Look at this", reply: "SECRET PIXEL DETAILS", reference: "L1:x.png" },
    ],
  }, DEFAULT_FORM);
  expect(context).toContain("Ordinary reply");
  expect(context).not.toContain("SECRET");
});

it("keeps a batch up for review past a note about its own output, not past anything else", () => {
  const batch: Turn = { message: "", reply: "", batch: { id: 1, created: 0, recipe: DEFAULT_FORM } };
  const note = (took: string): Turn => ({ message: "", reply: "Continuing from #1", recipe: true, took });
  const edits: Turn = { message: "", reply: "", edits: ["Steps 20 → 30"] };
  const own = () => ["a", "b"];
  expect(reviewableTurn([batch], own)).toBe(batch);
  expect(reviewableTurn([batch, edits, note("a")], own)).toBe(batch);
  expect(reviewableTurn([batch, note("older")], own)).toBeUndefined();
  expect(reviewableTurn([batch, { message: "Warmer", reply: "Sure." }, note("a")], own)).toBeUndefined();
  expect(reviewableTurn([{ ...batch, reviewed: true }, note("a")], own)).toBeUndefined();
  expect(reviewableTurn([], own)).toBeUndefined();
});
