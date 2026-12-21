import { describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "../lib/generateForm";
import {
  byRecency, conversationContext, finishTurn, MAX_THREADS, newThread, recipeEdits, saveThreads, storageKey, storedThreads, threadName, toProposals,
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
  expect(text).toContain("User applied: Prompt +scarf");
  expect(text).toContain("User turned down: Prompt +gloves");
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
    expect(saveThreads(store, Array.from({ length: 60 }, (_, i) => thread(i + 1)))).toEqual({ kept: MAX_THREADS });
    const saved = JSON.parse(store.items.get(storageKey)!);
    expect(saved).toHaveLength(50);
    expect(saved[0].id).toBe(1);
    expect(saved[0].turns[0].calls).toEqual([{ did: "Searched", got: "" }]);
  });

  it("drops the oldest threads until the rest fit, and says when even one doesn't", () => {
    const one = JSON.stringify(storedThreads([thread(1)])).length;
    const store = memory(one * 2 + 10);
    expect(saveThreads(store, [thread(1), thread(2), thread(3), thread(4)])).toEqual({ kept: 2 });
    expect(JSON.parse(store.items.get(storageKey)!).map((t: { id: number }) => t.id)).toEqual([1, 2]);
    expect(saveThreads(memory(10), [thread(1), thread(2)])).toEqual({ kept: 1, problem: "full" });
  });

  it("says storage is unavailable on any other failure", () => {
    const store = { setItem: () => { throw new Error("denied"); } };
    expect(saveThreads(store, [thread(1)])).toEqual({ kept: 1, problem: "unavailable" });
  });
});
