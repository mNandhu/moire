import { afterEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@/components/ui/Toasts";
import { ActivityIndicator } from "./ActivityIndicator";

afterEach(() => vi.unstubAllGlobals());

function mount(run: object | null, collapsed = false) {
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("/background") ? { items: [], ended: {}, run } : []));
  vi.stubGlobal("fetch", fetch);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><ToastProvider><ActivityIndicator collapsed={collapsed} /></ToastProvider></MemoryRouter>
    </QueryClientProvider>,
  );
  return fetch;
}

it.each([false, true])("keeps a line for a run that waits for the user (collapsed: %s)", async (collapsed) => {
  mount({ id: "r1", kind: "experiment", state: "waiting", thread: "t1" }, collapsed);
  expect(await screen.findByRole("link", { name: "Experiment needs you" })).toHaveAttribute("href", "/generate?mode=conversation&thread=t1&run=r1");
});

it("says when one is paused, and nothing while it runs by itself", async () => {
  mount({ id: "r2", kind: "sweep", state: "paused", thread: null });
  expect(await screen.findByRole("link", { name: "Calibration paused" })).toHaveAttribute("href", "/generate?run=r2");
});

it("leaves a running one to its own card", async () => {
  const fetch = mount({ id: "r3", kind: "sweep", state: "running", thread: null });
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("link")).toBeNull();
});
