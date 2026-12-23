import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UsedMemories } from "./ConversationMemory";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(ids: string[], kept: string[]) {
  const fetch = vi.fn(async (url: string) => Response.json(url.includes("/advice/observations")
    ? kept.map(id => ({ id, changes: ["Prompt fog → fog:1.2"], summary: "helped in 2 of 3 on hazel_v1", aspect: null, workflow: "wf", helped: 2, hurt: 1, total: 3 }))
    : { items: [{ id: "note1", text: "I like grain" }], settings: {} }));
  vi.stubGlobal("fetch", fetch);
  const ignoreNext = vi.fn(), ignore = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><UsedMemories ids={ids} thread="thread-1" ignore={ignore} ignoreNext={ignoreNext} /></QueryClientProvider>);
  const open = () => fireEvent.click(screen.getByText(`Used memories (${ids.length})`));
  return { fetch, ignoreNext, ignore, open };
}

it("shows what trials elsewhere showed beside the notes, with nothing to forget", async () => {
  const { fetch, ignoreNext, ignore, open } = mount(["note1", "obs_a", "obs_b"], ["obs_a"]);
  expect(fetch.mock.calls.some(([url]) => url.includes("observations"))).toBe(false);
  open();
  expect(await screen.findByText("fog 1.0 → 1.2")).toBeInTheDocument();
  expect(screen.getByText(/helped in 2 of 3 on hazel_v1/)).toBeInTheDocument();
  const url = new URL(fetch.mock.calls.find(([u]) => u.includes("observations"))![0], "http://x");
  expect([url.searchParams.getAll("ids"), url.searchParams.get("thread")]).toEqual([["obs_a", "obs_b"], "thread-1"]);
  // The note alone can be forgotten; the trial that is gone says so.
  expect(screen.getAllByRole("button", { name: "Forget" })).toHaveLength(1);
  expect(screen.getByText("1 is no longer saved.")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "Ignore for next turn" })[1]);
  expect(ignoreNext).toHaveBeenCalledWith("obs_a");
  fireEvent.click(screen.getByRole("button", { name: "Retry without these memories" }));
  expect(ignore).toHaveBeenCalled();
});

it("says so when all of it is gone", async () => {
  mount(["obs_a"], []).open();
  expect(await screen.findByText("These memories are no longer saved.")).toBeInTheDocument();
});
