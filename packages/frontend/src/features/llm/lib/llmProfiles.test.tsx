import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLlmProfiles, useLlmStatus } from "./llmApi";
import { modelState } from "./llmState";

afterEach(() => vi.unstubAllGlobals());

const connection = (model: string) => ({ in_use: "p1", in_use_model: model, profiles: [], providers: [] });
const status = (model: string) => ({ configured: true, ok: true, vision: true, model });

/** The hooks over a server that answers a switch, but holds the check and the
 * settings back until told. */
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], status("old"));
  client.setQueryData(["llm", "connection"], connection("old"));
  let answer = (_: Response) => {};
  let next = "new";
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    asked.push(url);
    if (url.endsWith("/active")) return Promise.resolve(Response.json(connection(next)));
    return new Promise<Response>((done) => { if (url.endsWith("/status")) answer = done; });
  }));
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => ({ q: useLlmStatus(), switchTo: useLlmProfiles() }), { wrapper });
  return {
    asked, kind: () => modelState(result.current.q).kind,
    pick: (model: string) => { next = model; act(() => result.current.switchTo.mutate({ op: "use", id: "p1", model })); },
    answer: (r: Response) => act(async () => answer(r)),
  };
}

it("checks a model just picked at once, and goes by the answer about it", async () => {
  const at = mount();
  expect(at.kind()).toBe("ready");
  at.pick("new");
  await waitFor(() => expect(at.kind()).toBe("checking"));
  expect(at.asked.some((url) => url.endsWith("/status"))).toBe(true);
  await at.answer(Response.json(status("new")));
  await waitFor(() => expect(at.kind()).toBe("ready"));
});

it("doesn't go back to the model before when the check itself fails", async () => {
  const at = mount();
  at.pick("new");
  await waitFor(() => expect(at.kind()).toBe("checking"));
  await at.answer(new Response(null, { status: 500 }));
  await waitFor(() => expect(at.kind()).toBe("unknown"));
});

it("keeps Send on while the same model is only asked about again", async () => {
  const at = mount();
  at.pick("old");
  await waitFor(() => expect(at.asked.some((url) => url.endsWith("/status"))).toBe(true));
  expect(at.kind()).toBe("ready");
});
