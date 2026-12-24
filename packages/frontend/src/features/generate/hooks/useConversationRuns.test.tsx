import { afterEach, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { newThread, type Thread } from "../components/conversationState";
import { DEFAULT_FORM } from "../lib/generateForm";
import { useConversationRuns } from "./useConversationRuns";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("numbers a run's images after the turns' own, in no group of a batch", async () => {
  const batch = (id: number, image: string) => ({
    _id: id, created_at: id, state: "done", generator: { _id: "builtin", name: "" }, inputs: { ...DEFAULT_FORM, positive: "", negative: "", checkpoint: null, characters: [], loras: [] },
    requests: [{ seed: 7, state: "done", outputs: [{ image_id: image, in_library: true, hidden: false, thumb_url: "/t", width: 8, height: 8 }] }],
  });
  const step = (n: number, image: string | null, state: string) => ({ n, state, image_id: image, batch_id: image ? 2 : null, thumb_url: "/t", width: 8, height: 8, change: [], data: {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/runs?thread=")) return Response.json([{ id: "r1r1r1r1", created_at: 1 }]);
    if (url.includes("/runs/")) return Response.json({ id: "r1r1r1r1", state: "ended", seed: 5, steps: [step(0, "lib:own.png", "done"), step(1, "lib:run.png", "done"), step(2, null, "failed"), step(3, "lib:hidden.png", "hidden")] });
    const id = Number(/batches\/(\d+)/.exec(url)?.[1]);
    return id ? Response.json(id === 1 ? batch(1, "lib:own.png") : batch(2, "lib:run.png")) : Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => {
    const [thread, setThread] = useState<Thread>(() => ({
      ...newThread(1, DEFAULT_FORM), turns: [{ id: 1, order: 1, message: "a", reply: "b", batch: { id: 1, created: 1, recipe: DEFAULT_FORM } }],
    }));
    const [update] = useState(() => (_: number, patch: object | ((t: Thread) => object)) => setThread(t => ({ ...t, ...(typeof patch === "function" ? patch(t) : patch) })));
    return { thread, ...useConversationRuns(thread, true, update) };
  }, { wrapper });
  await waitFor(() => expect(result.current.shots).toHaveLength(2));
  await waitFor(() => expect(result.current.thread.numbers).toEqual({ "lib:own.png": 1, "lib:run.png": 2, "lib:hidden.png": 3 }));
  expect(result.current.unavailable).toEqual(new Set(["lib:hidden.png"]));
  expect(result.current.auto[0].ref.after).toBe(1);
  // The comment on the newest batch only looks at groups (`useAutoReview`).
  expect(result.current.groups.map(g => g.map(s => s.image._id))).toEqual([["lib:own.png"]]);
  expect(result.current.runs.map(r => r.id)).toEqual([1]);
  expect(result.current.shots.map(s => s.image._id)).toEqual(["lib:own.png", "lib:run.png"]);
});

it("loads the batch of the image that more seeds shown are of", async () => {
  const batch = (id: number, image: string, inputs: object) => ({
    _id: id, created_at: id, state: "done", generator: { _id: "builtin", name: "" }, inputs,
    requests: [{ seed: 7, state: "done", outputs: [{ image_id: image, in_library: true, hidden: false, thumb_url: "/t", width: 8, height: 8 }] }],
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const id = Number(/batches\/(\d+)/.exec(url)?.[1]);
    return Response.json(id === 1 ? batch(1, "old", {}) : id === 2 ? batch(2, "new", { seeds: { of: "old", batch: 1 } }) : []);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const run = (id: number, image: string) => ({ id, order: id, message: "", reply: "", batch: { id, created: id, recipe: DEFAULT_FORM, outputs: [image] } });
  const thread: Thread = { ...newThread(1, DEFAULT_FORM), numbers: { old: 1, new: 2 }, turns: [run(1, "old"), run(2, "new")] };
  const update = vi.fn();
  // Only the last turn is on show.
  const { result } = renderHook(() => useConversationRuns(thread, true, update, 1), { wrapper });
  await waitFor(() => expect(result.current.shots.map(s => s.image._id)).toEqual(["old", "new"]));
});
