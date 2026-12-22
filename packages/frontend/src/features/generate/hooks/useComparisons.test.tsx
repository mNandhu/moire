import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newThread, type Thread } from "../components/conversationState";
import { DEFAULT_FORM } from "../lib/generateForm";
import type { CompareCard } from "../lib/compare";

const apiJson = vi.fn();
const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (...a: unknown[]) => api(...a), apiJson: (...a: unknown[]) => apiJson(...a) }));
const { useComparisons } = await import("./useComparisons");

const card: CompareCard = { id: "cardaaaa", first: "base", second: "out", branch: 1 };
const answer = { outcome: { first: { role: "baseline" }, second: { role: "trial" } }, evidence: { level: "change", changes: [], reasons: [] }, stored: false };

/** The hook over a thread held in state, as Conversation holds it. */
function setup(initial: Partial<Thread> = {}) {
  let quiet = false;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const hook = renderHook(() => {
    const [thread, setThread] = useState<Thread>({ ...newThread(1, DEFAULT_FORM), compares: [card], ...initial });
    const update = (_id: number, patch: Partial<Thread> | ((t: Thread) => Partial<Thread>)) =>
      setThread(t => ({ ...t, ...(typeof patch === "function" ? patch(t) : patch) }));
    return { thread, update, c: useComparisons(thread, update, quiet) };
  }, { wrapper });
  return { ...hook, goPrivate: () => { quiet = true; hook.rerender(); } };
}

const sentBodies = () => apiJson.mock.calls.filter(c => String(c[0]).endsWith("/outcomes")).map(c => c[2] as Record<string, unknown>);

beforeEach(() => {
  window.localStorage.clear();
  apiJson.mockReset();
  api.mockReset();
  api.mockResolvedValue({ items: [], settings: { trial_history: false } });
});

describe("compare card judgments", () => {
  it("shows an edit at once, sends one at a time per pair, and skips one replaced while waiting", async () => {
    let release!: (v: unknown) => void;
    apiJson.mockImplementationOnce(() => new Promise(r => { release = r; })).mockResolvedValue(answer);
    const { result } = setup();
    act(() => result.current.c.judge(card, { preference: "second" }));
    // The first is on its way before the next edits.
    await waitFor(() => expect(sentBodies()).toHaveLength(1));
    act(() => result.current.c.judge(card, { preference: "second", effect: "worse" }));
    act(() => result.current.c.judge(card, { preference: "second", effect: "better" }));
    expect(result.current.c.state(card).judgment).toEqual({ preference: "second", effect: "better" });
    expect(sentBodies()).toHaveLength(1);
    await act(async () => { release(answer); });
    // The middle edit was replaced before its turn: only the latest follows.
    await waitFor(() => expect(sentBodies()).toHaveLength(2));
    const [first, last] = sentBodies();
    expect(first).toMatchObject({ preference: "second", effect: null });
    expect(last).toMatchObject({ preference: "second", effect: "better" });
    expect(last.id).not.toBe(first.id);
    await waitFor(() => expect(result.current.c.state(card).comparison?.stored).toBe(false));
    expect(result.current.c.state(card).unsent).toBe(false);
  });

  it("keeps a failed send for Retry, which sends it again under its own id", async () => {
    apiJson.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(answer);
    const { result } = setup();
    act(() => result.current.c.judge(card, { effect: "mixed" }));
    await waitFor(() => expect(result.current.c.state(card).unsent).toBe(true));
    const id = result.current.c.state(card).comparison!.id;
    act(() => result.current.c.retry(card));
    await waitFor(() => expect(result.current.c.state(card).unsent).toBe(false));
    expect(sentBodies().map(b => b.id)).toEqual([id, id]);
    expect(result.current.c.state(card).judgment).toEqual({ effect: "mixed" });
  });

  it("clears an emptied judgment, sending nothing, and drops one still waiting", async () => {
    let release!: (v: unknown) => void;
    apiJson.mockImplementationOnce(() => new Promise(r => { release = r; })).mockResolvedValue(answer);
    const { result } = setup();
    act(() => result.current.c.judge(card, { preference: "second" }));
    await waitFor(() => expect(sentBodies()).toHaveLength(1));
    act(() => result.current.c.judge(card, { preference: "first" }));
    act(() => result.current.c.judge(card, {}));
    expect(result.current.c.state(card)).toEqual({ judgment: {}, comparison: undefined, unsent: false });
    // The first one's answer doesn't bring it back, and the second never goes.
    await act(async () => { release(answer); });
    expect(sentBodies()).toHaveLength(1);
    expect(result.current.thread.comparisons).toBeUndefined();
    // Judged again: a new event.
    act(() => result.current.c.judge(card, { effect: "better" }));
    await waitFor(() => expect(sentBodies()).toHaveLength(2));
  });

  it("with trial history on, takes back what the server kept once the send before it lands", async () => {
    api.mockImplementation((url: string) => Promise.resolve(url.includes("/trials") ? { trials: [], observations: [] } : { items: [], settings: { trial_history: true } }));
    let release!: (v: unknown) => void;
    apiJson.mockImplementationOnce(() => new Promise(r => { release = r; })).mockResolvedValue({});
    const { result } = setup();
    await waitFor(() => expect(api).toHaveBeenCalled());
    act(() => result.current.c.judge(card, { preference: "second" }));
    await waitFor(() => expect(sentBodies()).toHaveLength(1));
    act(() => result.current.c.judge(card, {}));
    const deletes = () => apiJson.mock.calls.filter(c => c[1] === "DELETE").map(c => String(c[0]));
    expect(deletes()).toHaveLength(0);
    await act(async () => { release(answer); });
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(deletes()[0]).toMatch(/\/outcomes\?thread=.+&first=base&second=out&branch=1$/);
  });

  const stored = { ...answer, stored: true };
  const deletes = () => apiJson.mock.calls.filter(c => c[1] === "DELETE").map(c => String(c[0]));
  const settled = async (r: ReturnType<typeof setup>["result"]) => waitFor(() => expect(r.current.c.state(card).comparison?.stored).toBeDefined());

  it("takes back a kept judgment with trial history off by then", async () => {
    apiJson.mockResolvedValue(stored);
    const { result } = setup();
    act(() => result.current.c.judge(card, { effect: "better" }));
    await settled(result);
    act(() => result.current.c.judge(card, {}));
    await waitFor(() => expect(deletes()).toHaveLength(1));
  });

  it("asks nothing for one the server never kept", async () => {
    apiJson.mockResolvedValue(answer);
    const { result } = setup();
    act(() => result.current.c.judge(card, { effect: "better" }));
    await settled(result);
    act(() => result.current.c.judge(card, {}));
    await act(async () => { await Promise.resolve(); });
    expect(deletes()).toHaveLength(0);
  });

  it("removes the kept judgment when its replacement isn't kept, a failed send in between", async () => {
    apiJson.mockResolvedValueOnce(stored).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(answer);
    const { result } = setup();
    act(() => result.current.c.judge(card, { effect: "better" }));
    await settled(result);
    act(() => result.current.c.judge(card, { effect: "worse" }));
    await waitFor(() => expect(result.current.c.state(card).unsent).toBe(true));
    expect(deletes()).toHaveLength(0);
    const knownIds = sentBodies().map(b => b.id);
    act(() => result.current.c.judge(card, { effect: "mixed" }));
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(apiJson.mock.calls.find(c => c[1] === "DELETE")?.[2]).toEqual(expect.arrayContaining(knownIds));
    await waitFor(() => expect(result.current.c.state(card).comparison?.held).toBeUndefined());
    expect(result.current.c.state(card).judgment).toEqual({ effect: "mixed" });
  });

  it("leaves what another device's judgment added since to be taken back too", async () => {
    let release!: (v: unknown) => void;
    apiJson.mockResolvedValueOnce(stored).mockResolvedValueOnce(answer).mockImplementationOnce(() => new Promise(r => { release = r; })).mockResolvedValue({});
    const { result } = setup();
    act(() => result.current.c.judge(card, { effect: "better" }));
    await settled(result);
    act(() => result.current.c.judge(card, { effect: "worse" }));
    // Its replacement isn't kept: the first is being taken back.
    await waitFor(() => expect(deletes()).toHaveLength(1));
    act(() => result.current.update(1, t => ({ comparisons: t.comparisons!.map(x => ({ ...x, heldIds: [...(x.heldIds ?? []), "event-other"] })) })));
    await act(async () => { release({}); });
    expect(result.current.c.state(card).comparison).toMatchObject({ held: true, heldIds: ["event-other"] });
  });

  it("removes it for a private replacement, sent or not", async () => {
    apiJson.mockResolvedValueOnce(stored).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    const { result, goPrivate } = setup();
    act(() => result.current.c.judge(card, { effect: "better" }));
    await settled(result);
    goPrivate();
    act(() => result.current.c.judge(card, { effect: "worse" }));
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(sentBodies()[1]).toMatchObject({ private: true });
  });

  it("retries a failed delete with just the cleared IDs after a newer judgment was kept", async () => {
    let down = true;
    apiJson.mockImplementation(async (_url: string, method: string) => {
      if (method === "DELETE" && down) throw new Error("offline");
      return stored;
    });
    const first = setup({ key: "thread-key-0001" });
    act(() => first.result.current.c.judge(card, { effect: "better" }));
    await settled(first.result);
    act(() => first.result.current.c.judge(card, {}));
    await waitFor(() => expect(deletes()).toHaveLength(1));
    first.unmount();
    down = false;
    const second = setup({ key: "thread-key-0001" });
    await waitFor(() => expect(deletes()).toHaveLength(2));
    expect(deletes()[1]).toBe(deletes()[0]);
    second.unmount();
    setup({ key: "thread-key-0001" });
    await act(async () => { await Promise.resolve(); });
    expect(deletes()).toHaveLength(2);
    // Failed again, then judged anew and kept: retry removes only the earlier event.
    down = true;
    const third = setup({ key: "thread-key-0001" });
    act(() => third.result.current.c.judge(card, { effect: "better" }));
    await settled(third.result);
    act(() => third.result.current.c.judge(card, {}));
    await waitFor(() => expect(deletes()).toHaveLength(3));
    act(() => third.result.current.c.judge(card, { effect: "worse" }));
    await settled(third.result);
    const previous = apiJson.mock.calls.filter(c => c[1] === "DELETE")[2][2];
    expect(previous).toEqual([sentBodies()[1].id]);
    third.unmount();
    down = false;
    setup({ key: "thread-key-0001" });
    await waitFor(() => expect(deletes()).toHaveLength(4));
    expect(apiJson.mock.calls.filter(c => c[1] === "DELETE")[3][2]).toEqual(previous);
  });

  it("never sends a judgment with nothing in it", () => {
    const { result } = setup();
    act(() => result.current.c.judge(card, { preference: "split", aspects: {} }));
    expect(sentBodies()).toHaveLength(0);
    expect(result.current.thread.comparisons).toBeUndefined();
  });
});
