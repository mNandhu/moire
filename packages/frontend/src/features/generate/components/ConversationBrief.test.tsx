import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { preloadCalibration } from "./Calibration";
import { Conversation, preloadConversation } from "./Conversation";
import { DEFAULT_FORM, toQueueBody } from "../lib/generateForm";
import type { Batch } from "../lib/generate";
import { OLD_KEY as storageKey, readThreads } from "../lib/threadStore";
import type { Thread } from "../lib/conversationState";

beforeAll(async () => { await preloadConversation(); await preloadCalibration(); });

// Every model answer here comes from a fake: no provider is called.
const batch = {
  _id: 27, created_at: 123, name: "Test batch", state: "done", inputs: {},
  requests: [{ seed: 42, state: "done", ran: 47, outputs: ["first", "second"].map(image_id => ({
    image_id, in_library: true, width: 768, height: 1152, thumb_url: "/thumb/" + image_id,
  })) }],
} as Batch;
const enqueue = vi.fn(async () => batch);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  enqueue.mockClear();
  localStorage.clear();
});

type Body = { text?: string; brief?: Record<string, unknown>; conversation?: string; reference_id?: string };

function Harness({ start }: { start: typeof DEFAULT_FORM }) {
  const [form, setForm] = useState(start);
  return <Conversation visible form={form} setForm={setForm} switchDraft={setForm}
    board={[]} layers={part => part === "Prompt" ? <output>{form.prompt}</output> : null}
    blocked={null} queuePending={false} enqueue={enqueue} queueBody={f => toQueueBody(f, "builtin", [], undefined, undefined)} autoName="Demo" defaultPerRequest={1} />;
}
function mount(answer: (url: string, body: Body) => unknown, start = { ...DEFAULT_FORM, prompt: "rain, street" }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: false, model: "Test" });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const given = await answer(url, init?.body ? JSON.parse(String(init.body)) : {});
    if (given) return Response.json(given);
    if (url.endsWith("/batches/27")) return Response.json(batch);
    if (url.endsWith("/llm/connection")) return Response.json({ profiles: [], active: "", current_model: "", providers: [] });
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter><QueryClientProvider client={client}><Harness start={start} /></QueryClientProvider></MemoryRouter>);
  return fetch;
}
const send = (value: string) => {
  fireEvent.change(screen.getByLabelText("Message"), { target: { value } });
  fireEvent.click(screen.getByLabelText("Send"));
};
const said = (reply: string, extra: Record<string, unknown> = {}) => ({ variants: [{ reply, changes: [], characters: [], ...extra }] });
const bodies = (fetch: ReturnType<typeof mount>) => fetch.mock.calls
  .filter(([url]) => String(url).endsWith("/edit")).map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Body);
const brief = () => screen.getByRole("region", { name: "Brief" });
const grain = { keep: [{ text: "film grain", said: "keep the grain" }] };

it("keeps what the user said in the brief through a reload, and drops it with the message taken back", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : /grain/.test(body.text ?? "") ? said("I'll hold on to the grain.", { brief: grain })
    : said("Sure."));
  send("Keep the grain, please");
  await screen.findByText("I'll hold on to the grain.");
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
  // The user's correction stands beside it.
  fireEvent.change(within(brief()).getByLabelText("Brief entry"), { target: { value: "the empty space" } });
  fireEvent.submit(within(brief()).getByLabelText("Brief entry"));
  send("Anything to try?");
  await screen.findByText("Sure.");
  expect(bodies(fetch)[1].brief).toMatchObject({ keep: [{ text: "film grain" }, { text: "the empty space" }] });
  cleanup();
  // As a reload finds it.
  mount((url, body) => url.endsWith("/edit") && /grain/.test(body.text ?? "") ? said("Again.", { brief: grain }) : undefined);
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
  // A later message taken back leaves it; its own message taken back takes
  // it too, and the user's entry stays.
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(screen.getByLabelText("Message")).toHaveValue("Keep the grain, please\nAnything to try?");
  expect(within(brief()).queryByText("film grain")).toBeNull();
  expect(within(brief()).getByText("the empty space")).toBeInTheDocument();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns).toHaveLength(0));
});

it("drops what an answer added when the message is taken back or asked again", async () => {
  let n = 0;
  mount((url, body) => !url.endsWith("/edit") ? undefined
    : /grain/.test(body.text ?? "") ? said(`Answer ${++n}`, n === 1 ? { brief: grain } : {}) : undefined);
  send("Keep the grain");
  await screen.findByText("Answer 1");
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Answer 2");
  expect(within(brief()).queryByText("film grain")).toBeNull();
});

it("keeps what a message added when its new answer says the same", async () => {
  let n = 0;
  const fetch = mount(url => url.endsWith("/edit") ? said(`Answer ${++n}`, { brief: grain }) : undefined);
  send("Keep the grain");
  await screen.findByText("Answer 1");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Answer 2");
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
  // Asked as it was the first time, before it had added anything.
  expect(JSON.stringify(bodies(fetch)[1].brief ?? {})).not.toContain("film grain");
});

it("sends the brief with every request whatever the history leaves out", async () => {
  const long = "a very long message about the street ".repeat(60);
  const turns = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, message: long + i, reply: "ok" }));
  const thread: Thread = {
    id: 1, name: "Rain", draft: { ...DEFAULT_FORM, prompt: "rain" }, text: "", locks: [], turns,
    branches: [{ id: 0, created: 0, brief: {
      keep: [{ id: 1, text: "the grain from the start", source: "chat", turn: 1, said: "keep the grain" }],
      change: [], avoid: [{ id: 2, text: "gloss", source: "user" }], concerns: [], verdicts: [],
    } }],
  };
  localStorage.setItem(storageKey, JSON.stringify([thread]));
  const fetch = mount(url => url.endsWith("/edit") ? said("Fine.") : undefined, thread.draft);
  send("Try a lower angle");
  await screen.findByText("Fine.");
  const [body] = bodies(fetch);
  expect(body.conversation!.length).toBeLessThanOrEqual(16000);
  expect(body.conversation).toContain("Earlier turns, in short");
  expect(body.conversation).not.toContain("the grain from the start");
  expect(body.brief).toMatchObject({ keep: [{ text: "the grain from the start" }], avoid: [{ text: "gloss" }] });
});

it("takes the user's verdict without a vision model, even on an image whose tags all came out", async () => {
  const fetch = mount(url => url.endsWith("/edit") ? said("What feels off: the light or the framing?") : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await screen.findByText("Active image #1");
  fireEvent.click(within(screen.getByRole("group", { name: "Your verdict on #1" })).getByRole("button", { name: "Something's off" }));
  expect(within(brief()).getByText(/Something's off/)).toBeInTheDocument();
  send("Something's off with it");
  await screen.findByText("What feels off: the light or the framing?");
  const [body] = bodies(fetch);
  expect(body.reference_id).toBeUndefined();
  // No reason given: none sent.
  expect(body.brief).toMatchObject({ verdicts: [{ image: "#1", verdict: "off" }] });
  expect((body.brief!.verdicts as { note?: string }[])[0].note).toBeUndefined();
});

it("builds from an output on a branch of its own, and goes back without losing either", async () => {
  const fetch = mount(url => url.endsWith("/edit") ? said("Fine.") : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await screen.findByText("Active image #1");
  fireEvent.change(within(brief()).getByLabelText("Brief entry"), { target: { value: "quiet street" } });
  fireEvent.submit(within(brief()).getByLabelText("Brief entry"));
  fireEvent.click(screen.getByLabelText("Select image #2"));
  fireEvent.click(screen.getByRole("button", { name: "Continue from this" }));
  expect(screen.getByText("Continuing from #2")).toBeInTheDocument();
  // The brief so far still holds on the branch; what it adds stays there.
  expect(within(brief()).getByText("quiet street")).toBeInTheDocument();
  fireEvent.change(within(brief()).getByLabelText("Brief entry"), { target: { value: "warmer light" } });
  fireEvent.submit(within(brief()).getByLabelText("Brief entry"));
  send("Go on");
  await screen.findByText("Fine.");
  expect(bodies(fetch)[0].brief).toMatchObject({ baseline: "#2", keep: [{ text: "quiet street" }, { text: "warmer light" }] });
  await waitFor(() => {
    const t = readThreads(DEFAULT_FORM)[0];
    expect(t.turns.find(x => x.batch)?.batch).toMatchObject({ branch: 0 });
    expect(t.branches?.map(b => b.baseline)).toEqual([undefined, "second"]);
  });
  // Back on the start: its brief, without the branch's addition.
  fireEvent.click(within(brief()).getByRole("button", { name: "Branch" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Start" }));
  expect(screen.getByText("Back to the start")).toBeInTheDocument();
  expect(within(brief()).queryByText("warmer light")).toBeNull();
  send("Go on again");
  await waitFor(() => expect(bodies(fetch)).toHaveLength(2));
  expect(bodies(fetch)[1].brief).toEqual({ keep: [{ text: "quiet street" }], change: [], avoid: [], concerns: [], verdicts: [] });
});

it("resets the brief and undoes the reset", () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Rain", draft: DEFAULT_FORM, text: "", locks: [], turns: [],
    branches: [{ id: 0, created: 0, brief: { keep: [{ id: 1, text: "grain", source: "user" }], change: [], avoid: [], concerns: [], verdicts: [] } }],
  }]));
  mount(() => undefined, DEFAULT_FORM);
  fireEvent.click(within(brief()).getByRole("button", { name: "Reset brief" }));
  expect(within(brief()).queryByText("grain")).toBeNull();
  fireEvent.click(within(brief()).getByRole("button", { name: "Undo brief change" }));
  expect(within(brief()).getByText("grain")).toBeInTheDocument();
});

it("reads old conversations without a brief, and one whose brief is broken", () => {
  localStorage.setItem(storageKey, JSON.stringify([
    { id: 1, name: "Old", draft: DEFAULT_FORM, text: "", locks: [], turns: [{ message: "hi", reply: "hello" }] },
    { id: 2, name: "Broken", draft: DEFAULT_FORM, text: "", locks: [], turns: [], branches: "x", branch: 7 },
  ]));
  const threads = readThreads(DEFAULT_FORM);
  expect(threads.map(t => t.name)).toEqual(["Old", "Broken"]);
  expect(threads[1].branches).toBeUndefined();
  expect(threads[1].branch).toBeUndefined();
});

it("keeps the user's edit made while an answer was on its way", async () => {
  let release: (v: unknown) => void = () => {};
  mount(url => url.endsWith("/edit") ? new Promise(r => { release = r; }) : undefined);
  send("Keep the grain");
  await screen.findByLabelText("Waiting for the reply");
  fireEvent.change(within(brief()).getByLabelText("Brief entry"), { target: { value: "no people" } });
  fireEvent.submit(within(brief()).getByLabelText("Brief entry"));
  release(said("Noted.", { brief: grain }));
  await screen.findByText("Noted.");
  expect(within(brief()).getByText("no people")).toBeInTheDocument();
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
});

it("undoes only the user's own edit, keeping what a later answer added", async () => {
  mount(url => url.endsWith("/edit") ? said("Noted.", { brief: grain }) : undefined);
  fireEvent.change(within(brief()).getByLabelText("Brief entry"), { target: { value: "no people" } });
  fireEvent.submit(within(brief()).getByLabelText("Brief entry"));
  send("Keep the grain");
  await screen.findByText("Noted.");
  fireEvent.click(within(brief()).getByRole("button", { name: "Undo brief change" }));
  expect(within(brief()).queryByText("no people")).toBeNull();
  expect(within(brief()).getByText("film grain")).toBeInTheDocument();
});

it("goes back to the baseline's own recipe, saying when the baseline itself was deleted", async () => {
  const fetch = mount(url => url.includes("/llm/trials/baseline/")
    ? { image: "second", state: "deleted", batch: null, recipe: { source: "none", seed: null, index: null, missing: [] } } : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByLabelText("Select image #2"));
  fireEvent.click(screen.getByRole("button", { name: "Continue from this" }));
  fireEvent.click(within(brief()).getByRole("button", { name: "Back to #2's recipe" }));
  // Its batch is on the thread: that recipe, its own seed fixed.
  expect(await screen.findByText(/^Back to #2's recipe\. #2 itself was deleted\./)).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/llm/trials/baseline/second"))).toBe(true);
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].draft).toMatchObject({ prompt: "rain, street", seed: { mode: "fixed", value: 42 } }));
});

it("changes nothing, and says why, when nothing is known of the baseline's recipe", async () => {
  const thread: Partial<Thread> = {
    id: 1, key: "threadkey0001", name: "Old", draft: { ...DEFAULT_FORM, prompt: "kept" }, text: "", locks: [], turns: [],
    branches: [{ id: 0, created: 0, brief: { keep: [], change: [], avoid: [], concerns: [], verdicts: [] } },
      { id: 1, baseline: "gone", parent: 0, created: 1, brief: { keep: [], change: [], avoid: [], concerns: [], verdicts: [] } }],
    branch: 1,
  };
  localStorage.setItem(storageKey, JSON.stringify([thread]));
  mount(url => url.includes("/llm/trials/baseline/")
    ? { image: "gone", state: "deleted", batch: null, recipe: { source: "none", seed: null, index: null, missing: [] } }
    : url.includes("/remix") ? new Response("gone", { status: 404 }) : undefined, { ...DEFAULT_FORM, prompt: "kept" });
  fireEvent.click(within(brief()).getByRole("button", { name: "Back to the baseline's recipe" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Nothing is known of the baseline's recipe. The baseline itself was deleted.");
  expect(screen.getByRole("status")).toHaveTextContent("kept");
});
