import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFeedbackTab } from "./llmApi";

afterEach(() => vi.unstubAllGlobals());

const CHECK = { image_id: "L1:a.png", model: "local", secs: 1, at: 1, summary: "", matched: [], missed: [], unwanted: [], fixes: [], unchecked: [] };

/** A fetch whose GET of the kept check answers only when `answer` is called. */
function stubFetch() {
  let answer!: (r: Response) => void;
  const kept = new Promise<Response>((resolve) => (answer = resolve));
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? Response.json(CHECK) : kept));
  vi.stubGlobal("fetch", fetch);
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === "POST").length;
  return { fetch, answer, posts };
}

function setup(hasGen = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], { configured: true, ok: true, model: "local", vision: true });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useFeedbackTab("L1:a.png", hasGen), { wrapper });
}

describe("useFeedbackTab", () => {
  it("a click while the kept check loads asks the model once it's known there is none", async () => {
    const { answer, posts } = stubFetch();
    const { result } = setup();
    act(() => result.current.start());
    await new Promise((r) => setTimeout(r, 20));
    expect(posts()).toBe(0);
    await act(async () => answer(Response.json({ detail: "none" }, { status: 404 })));
    await vi.waitFor(() => expect(posts()).toBe(1));
    await vi.waitFor(() => expect(result.current.open).toBe(true));
  });

  it("a click while it loads asks nothing when there is one", async () => {
    const { answer, posts } = stubFetch();
    const { result } = setup();
    act(() => result.current.start());
    await act(async () => answer(Response.json(CHECK)));
    await vi.waitFor(() => expect(result.current.open).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(posts()).toBe(0);
  });

  it("asks nothing for an image without generation data", async () => {
    const { fetch } = stubFetch();
    setup(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetch).not.toHaveBeenCalled();
  });
});
