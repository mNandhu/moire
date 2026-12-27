import { cleanup, act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import type { Memory, MemorySettings } from "../lib/memoryApi";
import type { PatternOffer } from "../lib/patternsApi";
import { MemorySection } from "./MemorySection";

afterEach(() => vi.unstubAllGlobals());

const SETTINGS: MemorySettings = {
  paused: false, text_local: true, text_hosted: false, pixels_local: true, pixels_hosted: false, trial_history: false, suggest: true, hosted: false, configured: true,
};
const NOTE: Memory = {
  id: "n1", kind: "note", scope: "style", scope_key: "film noir", facet: "light", text: "Hard shadows, no glow",
  image_id: null, source: { kind: "chat", thread: "t1" }, revision: 2, created_at: 1, updated_at: 2,
};
const EXAMPLE: Memory = {
  id: "e1", kind: "example", scope: "global", scope_key: "", facet: "", text: "",
  image_id: "L1:gone.png", source: { kind: "image" }, revision: 1, created_at: 1, updated_at: 1, image: { state: "missing" },
};

/** A fake memory server: records each write and answers the list. */
function serve(items: Memory[] = [NOTE, EXAMPLE], settings = SETTINGS, offers: PatternOffer[] = [], dismissed = 0) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") calls.push({ method, url, body });
    if (method === "GET" && url.endsWith("/patterns")) return Response.json({ items: offers });
    if (url.endsWith("/look")) return Response.json({ result: "nothing", items: [] });
    if (method === "GET") return Response.json({ items, settings, dismissed });
    if (url.endsWith("/settings")) return Response.json({ ...settings, ...body });
    return Response.json({ ok: true });
  }));
  return calls;
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ToastProvider><MemorySection /></ToastProvider></QueryClientProvider>);
  return client;
}

it("lists notes and examples with where they apply and where they came from", async () => {
  serve();
  show();
  const list = await screen.findByRole("list", { name: "Saved memories" });
  const note = within(list).getByRole("listitem", { name: "Note" });
  expect(note).toHaveTextContent("Hard shadows, no glow");
  expect(note).toHaveTextContent("Style: film noir");
  expect(note).toHaveTextContent("light");
  expect(note).toHaveTextContent("From a chat");
  expect(within(list).getByLabelText("Image gone")).toBeTruthy();
});

it("adds a scoped note", async () => {
  const calls = serve([]);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  expect(screen.getByLabelText("Note")).toHaveFocus();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Keep the grain" } });
  fireEvent.click(screen.getByRole("button", { name: "Use for" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: /A style/ }));
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Style"), { target: { value: "rainy street" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({
    method: "POST",
    url: "/api/v1/llm/memory",
    body: { kind: "note", text: "Keep the grain", scope: "style", scope_key: "rainy street", facet: "" },
  });
  // Saved: the editor folds back to its button.
  expect(await screen.findByRole("button", { name: "Add a note" })).toBeTruthy();
  expect(screen.queryByLabelText("Note")).toBeNull();
});

it("keeps what was written when a note can't be saved", async () => {
  serve([]);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Keep the grain" } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "Memory is full" }, { status: 409 })));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Couldn't save the note/)).toBeTruthy();
  expect(screen.getByLabelText("Note")).toHaveValue("Keep the grain");
});

it("keeps the edit revision when the list refreshes with a concurrent change", async () => {
  const calls = serve();
  const client = show();
  const note = await screen.findByRole("listitem", { name: "Note" });
  fireEvent.click(within(note).getByRole("button", { name: "Edit" }));
  fireEvent.change(within(note).getByLabelText("Note"), { target: { value: "Hard shadows" } });
  act(() => {
    client.setQueryData(["llm", "memory"], {
      items: [{ ...NOTE, text: "Soft light", revision: 3 }, EXAMPLE],
      settings: { ...SETTINGS, paused: true },
    });
  });
  await waitFor(() => expect(screen.getByRole("switch", { name: "Pause memory" })).toBeChecked());
  fireEvent.click(within(note).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ method: "PATCH", url: "/api/v1/llm/memory/n1", body: { text: "Hard shadows", revision: 2 } });
});

it("forgets one memory and clears all only once confirmed", async () => {
  const calls = serve();
  const ask = vi.fn(() => false);
  vi.stubGlobal("confirm", ask);
  show();
  const note = await screen.findByRole("listitem", { name: "Note" });
  fireEvent.click(within(note).getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(ask).toHaveBeenCalled());
  expect(calls).toHaveLength(0);
  ask.mockReturnValue(true);
  fireEvent.click(within(note).getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ method: "DELETE", url: "/api/v1/llm/memory/n1" });
  fireEvent.click(screen.getByRole("button", { name: "Forget all" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({ method: "DELETE", url: "/api/v1/llm/memory" });
});

it("keeps hosted sharing off at first and sets text and pixels apart", async () => {
  const calls = serve();
  show();
  const hostedNotes = await screen.findByRole("switch", { name: "Notes: Hosted" });
  expect(hostedNotes).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("switch", { name: "Images: Hosted" })).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("switch", { name: "Notes: Your server" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(hostedNotes);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ method: "PUT", url: "/api/v1/llm/memory/settings", body: { text_hosted: true } });
});

it("pausing turns what memory shares off, but not the images the user attaches", async () => {
  serve([], { ...SETTINGS, paused: true });
  show();
  expect(await screen.findByRole("switch", { name: "Pause memory" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("switch", { name: "Notes: Your server" })).toBeDisabled();
  expect(screen.getByRole("switch", { name: "Images: Your server" })).toBeEnabled();
});

it("lists what is suggested above the notes, to save or dismiss", async () => {
  const calls = serve([NOTE], SETTINGS, [{ id: "p1", text: "No lens flare", scope: "character", scope_key: "mira vale", replaces: null,
    threads: ["a", "b"], said: [{ thread: "a", name: "Rain", text: "drop the flare" }] }]);
  show();
  const list = await screen.findByRole("list", { name: "Suggested notes" });
  expect(within(list).getByText("Character: mira vale")).toBeInTheDocument();
  fireEvent.click(within(list).getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(calls.map(c => c.url)).toEqual([expect.stringMatching(/\/patterns\/p1\/dismiss$/)]));
});

it("looks when asked, and says so when there is nothing", async () => {
  const calls = serve();
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Find in my conversations" }));
  expect(await screen.findByText(/Nothing you keep saying/)).toBeInTheDocument();
  expect(calls[0].body).toEqual({ thread: null });
});

it("doesn't look where the notes may not go", async () => {
  serve([], { ...SETTINGS, hosted: true });
  show();
  expect(await screen.findByRole("button", { name: "Find in my conversations" })).toBeDisabled();
});

it("can forget what was dismissed with no note saved, and shows no such button with neither", async () => {
  serve([], SETTINGS, [], 1);
  show();
  expect(await screen.findByRole("button", { name: "Forget all" })).toBeInTheDocument();
  cleanup();
  serve([]);
  show();
  await screen.findByText("Saved notes");
  expect(screen.queryByRole("button", { name: "Forget all" })).toBeNull();
});
