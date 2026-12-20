import { ConversationReply } from "./ConversationReply";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Conversation } from "./Conversation";
import { DEFAULT_FORM } from "../lib/generateForm";
import type { Batch } from "../lib/generate";
import { applyProposal, protectedBy, writtenProposal } from "./conversationLocks";
import { readThreads, storageKey } from "./conversationState";

const batch = {
  _id: 27, created_at: 123, name: "Test batch", state: "done",
  requests: [{ outputs: ["first", "second"].map(image_id => ({
    image_id, in_library: true, width: 768, height: 1152, thumb_url: "/thumb/" + image_id,
  })) }],
} as Batch;
const enqueue = vi.fn(async () => batch);
afterEach(() => {
  vi.unstubAllGlobals();
  enqueue.mockClear();
  localStorage.removeItem(storageKey);
});

function Harness() {
  const [form, setForm] = useState(DEFAULT_FORM);
  return <Conversation visible form={form} setForm={setForm} switchDraft={setForm}
    board={[]} layers={part => part === "Prompt" ? <output>{form.prompt}</output> : null}
    blocked={null} queuePending={false} enqueue={enqueue} autoName="Demo" defaultPerRequest={1} />;
}
function mount(answer?: (url: string) => unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: false, model: "Test" });
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/write")) return Response.json({ variants: [{
      title: "Sunset", terms: [{ tag: "sky", status: "known" }], characters: [], dropped: [],
    }] });
    if (url.endsWith("/edit")) return Response.json({ variants: [{
      changes: [{ before: "sky", after: "clouds" }], characters: [],
    }] });
    const given = answer?.(url);
    if (given) return Response.json(given);
    if (url.endsWith("/batches/27")) return Response.json(batch);
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter><QueryClientProvider client={client}><Harness /></QueryClientProvider></MemoryRouter>);
  return fetch;
}

it("reviews grounded proposals, queues only on demand and keeps outputs with their thread", async () => {
  const fetch = mount();
  const send = (value: string) => {
    fireEvent.change(screen.getByLabelText("Message"), { target: { value } });
    fireEvent.click(screen.getByLabelText("Send"));
  };
  send("A sunset");
  const apply = await screen.findByText("Apply changes");
  fireEvent.click(screen.getByLabelText("Lock Prompt"));
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Unlock Prompt"));
  fireEvent.click(apply);
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  expect(enqueue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByLabelText("Use image #2"));
  expect(screen.getByText("Active image #2")).toBeInTheDocument();
  send("Make it cloudy");
  fireEvent.click(await screen.findByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("clouds");
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/edit"))?.[1]?.body));
  expect(body.conversation).toContain("A sunset");
  expect(body.reference_id).toBeUndefined();
  expect(readThreads(DEFAULT_FORM)[0].turns[1].batch?.recipe.prompt).toBe("sky");
  send("Go back to #1");
  expect(screen.getByText("Restored the recipe from #1")).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))).toHaveLength(1);
  fireEvent.click(screen.getByText("Restore recipe"));
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  fireEvent.click(screen.getByText("New conversation"));
  expect(screen.queryByLabelText("Use image #1")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sunset" }));
  await waitFor(() => expect(screen.getByText("Active image #1")).toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  expect(enqueue).toHaveBeenCalledTimes(1);
});

it("counts down a generating batch and locks only what a proposal can change", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Garden", draft: DEFAULT_FORM, text: "", locks: ["Style", "Settings", "Negative", "tag:sky"],
    turns: [{ message: "", reply: "", batch: { id: 27, created: 123, recipe: DEFAULT_FORM } }],
  }]));
  expect(readThreads(DEFAULT_FORM)[0].locks).toEqual(["Negative", "tag:sky"]);
  mount(url => url.endsWith("/batches/27") ? { ...batch, state: "running" }
    : url.endsWith("/status") ? { connected: true, active: [{
      _id: 27, name: "Test batch", test: false, state: "running", requests: 1, finished: 0, failed: 0,
      progress: null, eta: 47, running: true, starts_in: 0, done_in: 47, frames: [],
    }] } : undefined);
  expect(await screen.findByText(/^0:4\d left$/)).toBeInTheDocument();
  expect(screen.getByLabelText("Lock Prompt")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
  expect(screen.queryByLabelText(/^(Lock|Unlock) Settings$/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Negative/ }));
  expect(screen.getByLabelText("Unlock Negative")).toBeInTheDocument();
});

it("keeps weights, ignores ungrounded tags and enforces exact locks at apply time", () => {
  const { changes } = writtenProposal({
    title: "", characters: [], dropped: [], hidden: 0, terms: [
      { tag: "sky", status: "known", weight: 1.2 }, { tag: "invented", status: "unknown" },
    ],
  });
  expect(applyProposal(DEFAULT_FORM, changes, []).prompt).toBe("(sky:1.2)");
  expect(applyProposal(DEFAULT_FORM, changes, ["tag:sky"]).prompt).toBe("");
  expect(protectedBy({ field: "Prompt", before: "blue_eyes", after: "" }, ["tag:blue eyes"])).toBeTruthy();
  expect(protectedBy({ field: "Prompt", before: "skyline", after: "" }, ["tag:sky"])).toBeUndefined();
});

it("offers a jump to the latest turn only when scrolled up", () => {
  mount();
  const history = screen.getByRole("region", { name: "Conversation history" });
  Object.defineProperties(history, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  expect(screen.queryByText("Scroll to bottom")).toBeNull();
  fireEvent.scroll(history, { target: { scrollTop: 100 } });
  fireEvent.click(screen.getByText("Scroll to bottom"));
  expect(history.scrollTop).toBeGreaterThanOrEqual(500);
  fireEvent.scroll(history, { target: { scrollTop: 500 } });
  expect(screen.queryByText("Scroll to bottom")).toBeNull();
});

it("groups previously saved change logs behind a compact summary", () => {
  render(<ConversationReply turn={{ message: "Garden", reply: "Garden · Prompt: add → sky · Prompt: mist → remove" }} />);
  expect(screen.getByText("1 added · 1 removed")).toBeVisible();
  expect(screen.getByText("sky")).not.toBeVisible();
  fireEvent.click(screen.getByText("Recipe updated"));
  expect(screen.getByText("sky")).toBeVisible();
});
