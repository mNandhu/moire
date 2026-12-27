import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emptyBrief } from "../lib/brief";
import { DEFAULT_FORM } from "../lib/generateForm";
import { ConversationPattern } from "./ConversationPattern";
import { newThread, type Thread } from "../lib/conversationState";

const OFFER = {
  id: "p1", text: "Film grain", scope: "global", scope_key: "", replaces: null as null | Record<string, unknown>,
  threads: ["thread-1", "thread-2"],
  said: [{ thread: "thread-2", name: "Rain", text: "keep the grain" }, { thread: "thread-1", name: "", text: "that grain stays" }],
};
let offers = [OFFER];
const fetch = vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method === "POST" && url.endsWith("/save")) { offers = []; return Response.json({ id: "m1", created: true, revision: 2, ...JSON.parse(String(init.body)) }); }
  if (init?.method === "POST") return Response.json({ result: "looked", items: offers });
  if (init?.method === "PATCH") return Response.json({});
  return Response.json({ items: offers });
});
const sent = (end: string) => fetch.mock.calls.filter(([url, init]) => url.endsWith(end) && init?.method && init.method !== "GET").map(([, init]) => JSON.parse(String(init!.body ?? "null")));

beforeEach(() => { offers = [OFFER]; fetch.mockClear(); vi.stubGlobal("fetch", fetch); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const thread = (keep: number[] = [], key = "thread-1"): Thread => ({
  ...newThread(1, DEFAULT_FORM), key,
  branches: [{ id: 0, created: 0, brief: { ...emptyBrief(), keep: keep.map(id => ({ id, text: `thing ${id}`, source: "user" })) } }],
});
function mount(t: Thread, quiet = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = (t: Thread, quiet: boolean) => <QueryClientProvider client={qc}><ConversationPattern thread={t} quiet={quiet} /></QueryClientProvider>;
  const r = render(el(t, quiet));
  return (t: Thread, quiet = false) => r.rerender(el(t, quiet));
}

it("offers what was said here, with where, and saves it only on a click", async () => {
  mount(thread());
  expect(await screen.findByText("Film grain")).toBeInTheDocument();
  expect(screen.getByText("Said in 2 conversations")).toBeInTheDocument();
  expect(screen.getByText("keep the grain")).toBeInTheDocument();
  expect(sent("/save")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Saved to Memory/)).toBeInTheDocument();
  expect(sent("/save")).toEqual([{ text: "Film grain", scope: "global", scope_key: "", facet: "" }]);
});

it("can be edited first", async () => {
  mount(thread());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Subtle film grain" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("/save")).toMatchObject([{ text: "Subtle film grain" }]));
});

it("undoing a replaced note puts back what it said, and forgets nothing", async () => {
  offers = [{ ...OFFER, text: "No film grain", replaces: { id: "m1", revision: 1, text: "Always film grain", scope: "character", scope_key: "mira vale", facet: "texture" } }];
  mount(thread());
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(sent("/m1")).toEqual([{ text: "Always film grain", revision: 2, scope: "character", scope_key: "mira vale", facet: "texture" }]));
  expect(sent("/save")).toMatchObject([{ text: "No film grain", facet: "texture" }]);
});

it("shows nothing in another conversation, nor while it is quiet", async () => {
  const again = mount(thread([], "thread-9"));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByText("Film grain")).toBeNull();
  again(thread(), true);
  expect(screen.queryByText("Film grain")).toBeNull();
});

it("looks a moment after something new is said, once, and never while quiet", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const again = mount(thread([1]));
  const wait = () => act(() => vi.advanceTimersByTimeAsync(4000));
  await wait();
  expect(sent("/look")).toEqual([]);
  again(thread([1, 2]), true);
  await wait();
  expect(sent("/look")).toEqual([]);
  again(thread([1, 2]));
  await wait();
  expect(sent("/look")).toEqual([{ thread: "thread-1" }]);
  // One taken out is nothing said.
  again(thread([2]));
  await wait();
  expect(sent("/look")).toHaveLength(1);
});

it("opening a conversation whose verdict has a comma in its note is nothing said", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const t = thread();
  t.branches![0].brief.verdicts = [{ id: 1, image: "a", verdict: "off", source: "user", note: "too dark, bland" }];
  mount(t);
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(sent("/look")).toEqual([]);
});
