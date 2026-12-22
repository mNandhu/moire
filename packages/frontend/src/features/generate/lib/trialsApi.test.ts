import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newThread, readThreads, storageKey, type Thread } from "../components/conversationState";
import { DEFAULT_FORM } from "./generateForm";
import type { Trial } from "./trials";

const apiJson = vi.fn();
const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (...a: unknown[]) => api(...a), apiJson: (...a: unknown[]) => apiJson(...a) }));
const { clearComparisonKept, dropClear, fetchBaseline, forgetTrials, pendingClears, recordComparison, recordTrial } = await import("./trialsApi");

const trial: Trial = {
  batch: 7, baseline_image: "base", stored: false, diff: [{ field: "prompt", before: "soft", after: "rim" }],
  baseline: { source: "batch", seed: 5, index: 0, missing: [] }, trial: { source: "batch", seed: null, index: null, missing: [], checkpoint: "modelA" },
};

/** A thread held in a variable, `update` applying patches to it as useThreads does. */
function holder(t: Thread) {
  const box = { t };
  const update = (_id: number, patch: Partial<Thread> | ((t: Thread) => Partial<Thread>)) => {
    box.t = { ...box.t, ...(typeof patch === "function" ? patch(box.t) : patch) };
  };
  return { box, update };
}

beforeEach(() => { apiJson.mockReset(); window.localStorage.clear(); });
afterEach(() => window.localStorage.clear());

describe("threads have a key of their own", () => {
  it("a new thread, and an old one read back without one", () => {
    expect(newThread(1, DEFAULT_FORM).key).toMatch(/^[0-9a-f]{32}$/);
    window.localStorage.setItem(storageKey, JSON.stringify([{ ...newThread(1, DEFAULT_FORM), key: undefined, comparisons: [{ id: "bad" }] }]));
    const [t] = readThreads(DEFAULT_FORM);
    expect(t.key).toMatch(/^[0-9a-f]{32}$/);
    expect(t.comparisons).toBeUndefined();
  });
});

describe("recording a trial", () => {
  it("keeps the server's snapshot on the batch's turn and makes no comparison", async () => {
    const { box, update } = holder({ ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", batch: { id: 7, created: 2, recipe: DEFAULT_FORM } }] });
    apiJson.mockResolvedValue(trial);
    await recordTrial({ thread: box.t, batch: { id: 7, created: 2 }, baseline: "base", branch: 1, proposed: [], update });
    expect(apiJson).toHaveBeenCalledWith("/api/v1/llm/trials", "POST", expect.objectContaining({ thread: box.t.key, batch: 7, created: 2, private: false }));
    expect(box.t.turns[0].batch?.trial).toEqual(trial);
    expect(box.t.comparisons).toBeUndefined();
  });

  it("reads a numeric change as text, as a saved trial does", async () => {
    const { box, update } = holder({ ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", batch: { id: 7, created: 2, recipe: DEFAULT_FORM } }] });
    apiJson.mockResolvedValue({ ...trial, diff: [{ field: "cfg", before: 6, after: 7.5 }] });
    await recordTrial({ thread: box.t, batch: { id: 7, created: 2 }, baseline: "base", branch: 1, proposed: [], update });
    expect(box.t.turns[0].batch?.trial?.diff).toEqual([{ field: "cfg", before: "6", after: "7.5" }]);
  });

  it("never fails the queue", async () => {
    const { box, update } = holder(newThread(1, DEFAULT_FORM));
    apiJson.mockRejectedValue(new Error("down"));
    await expect(recordTrial({ thread: box.t, batch: { id: 7, created: 2 }, baseline: "base", branch: 1, proposed: [], update })).resolves.toBeUndefined();
  });
});

describe("recording a comparison", () => {
  it("is on the thread at once, then carries the server's evidence", async () => {
    const { box, update } = holder({ ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", batch: { id: 7, created: 2, recipe: DEFAULT_FORM, outputs: ["t1"], trial } }] });
    let seen: Thread["comparisons"];
    apiJson.mockImplementation(async () => {
      seen = box.t.comparisons;
      return { outcome: { first: { role: "baseline" }, second: { role: "trial" } }, evidence: { level: "change", reasons: [], changes: trial.diff }, stored: false };
    });
    const got = await recordComparison({ thread: box.t, branch: 1, first: "base", second: "t1", preference: "first", effect: "worse", update });
    expect(seen).toHaveLength(1);
    const [, , body] = apiJson.mock.calls[0];
    expect(body).toMatchObject({ id: got.id, batch: 7, trial, outputs: ["t1"], preference: "first", effect: "worse" });
    expect(box.t.comparisons).toEqual([got]);
    expect(got).toMatchObject({ stored: false, checkpoint: "modelA", evidence: { level: "change", roles: ["baseline", "trial"] } });
  });

  it("sends a retry under the same event id", async () => {
    const { box, update } = holder(newThread(1, DEFAULT_FORM));
    apiJson.mockResolvedValue({ outcome: { first: {}, second: {} }, evidence: { level: "preference", reasons: [], changes: [] }, stored: true });
    const a = await recordComparison({ thread: box.t, branch: 1, first: "x", second: "y", preference: "both", update });
    await recordComparison({ thread: box.t, branch: 1, first: "x", second: "y", preference: "both", id: a.id, update });
    expect(apiJson.mock.calls.map(c => c[2].id)).toEqual([a.id, a.id]);
    expect(box.t.comparisons).toHaveLength(1);
  });

  it("marks a private comparison so the server keeps nothing", async () => {
    const { box, update } = holder(newThread(1, DEFAULT_FORM));
    apiJson.mockResolvedValue({ outcome: { first: {}, second: {} }, evidence: { level: "preference", reasons: [], changes: [] }, stored: false });
    await recordComparison({ thread: box.t, branch: 1, first: "x", second: "y", preference: "neither", private: true, update });
    expect(apiJson.mock.calls[0][2]).toMatchObject({ private: true });
  });

  it("keeps a judgment of a privately made image private, trial or not", async () => {
    const { box, update } = holder({ ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", batch: { id: 7, created: 2, recipe: DEFAULT_FORM, outputs: ["t1"], private: true } }] });
    apiJson.mockResolvedValue({ outcome: { first: {}, second: {} }, evidence: { level: "preference", reasons: [], changes: [] }, stored: false });
    await recordComparison({ thread: box.t, branch: 3, first: "x", second: "t1", preference: "first", update });
    expect(apiJson.mock.calls[0][2]).toMatchObject({ private: true, branch: 3 });
  });

  it("keeps a private trial's comparisons private, and names the trial by its batch's time", async () => {
    const own = { ...trial, private: true };
    const { box, update } = holder({ ...newThread(1, DEFAULT_FORM), turns: [{ message: "", reply: "", batch: { id: 7, created: 2, recipe: DEFAULT_FORM, outputs: ["t1"], trial: own } }] });
    apiJson.mockResolvedValue({ outcome: { first: {}, second: {} }, evidence: { level: "change", reasons: [], changes: [] }, stored: false });
    const got = await recordComparison({ thread: box.t, branch: 1, first: "base", second: "t1", effect: "better", update });
    expect(apiJson.mock.calls[0][2]).toMatchObject({ private: true, batch: 7, created: 2 });
    expect(got).toMatchObject({ private: true, created: 2 });
  });
});

describe("taking back a judgment", () => {
  const c = { thread: "thread-key-aaaa", first: "x", second: "y", branch: 0 };

  it("names the branch, and one that fails waits until done or outdone", async () => {
    apiJson.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    expect(await clearComparisonKept(c)).toBe(false);
    expect(apiJson.mock.calls[0]).toEqual(["/api/v1/llm/trials/outcomes?thread=thread-key-aaaa&first=x&second=y&branch=0", "DELETE"]);
    expect(pendingClears()).toEqual([c]);
    // Another branch's is another's.
    dropClear({ ...c, branch: 1 });
    expect(pendingClears()).toEqual([c]);
    dropClear({ ...c, first: "y", second: "x" });
    expect(pendingClears()).toEqual([]);
    expect(await clearComparisonKept(c)).toBe(true);
    expect(pendingClears()).toEqual([]);
  });
});

describe("deleting a gone thread's evidence", () => {
  const A = "thread-key-aaaa", B = "thread-key-bbbb";

  it("tries a failed delete again with the next one", async () => {
    apiJson.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    await forgetTrials([A]);
    expect(JSON.parse(window.localStorage.getItem("moire.generate.trialDeletes.v1") ?? "[]")).toEqual([A]);
    await forgetTrials([B, "../bad"]);
    expect(apiJson.mock.calls.map(c => c[0])).toEqual([
      `/api/v1/llm/trials?thread=${A}`, `/api/v1/llm/trials?thread=${A}`, `/api/v1/llm/trials?thread=${B}`,
    ]);
    expect(window.localStorage.getItem("moire.generate.trialDeletes.v1")).toBeNull();
  });

  it("does nothing with nothing to delete", async () => {
    await forgetTrials([undefined]);
    expect(apiJson).not.toHaveBeenCalled();
  });
});

describe("restoring a baseline", () => {
  it("asks the server what the image ran with, by its id", async () => {
    api.mockResolvedValue({ state: "deleted", batch: null, recipe: { source: "none", seed: null, index: null, missing: ["recipe"] } });
    expect(await fetchBaseline("L1:a b/c.png")).toMatchObject({ state: "deleted" });
    expect(api).toHaveBeenCalledWith("/api/v1/llm/trials/baseline/L1%3Aa%20b%2Fc.png");
  });
});
