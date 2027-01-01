import { ConversationReply } from "./ConversationReply";
import { ProposalChips } from "./ProposalChips";
import { VERDICT_SETTLE } from "../hooks/useAutoReview";
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog";
import { ToastProvider } from "@/components/ui/Toasts";
import { MemoryRouter } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { preloadCalibration } from "./Calibration";
import { Conversation, preloadConversation } from "./Conversation";
import { PROFILES_KEY } from "@/features/generate/lib/generate";
import { TAKE_LABELS, TAKE_PARTS, type TakePart } from "../lib/takeRecipe";
import { DEFAULT_FORM, toQueueBody } from "../lib/generateForm";
import type { Batch } from "../lib/generate";
import { newThread } from "../lib/conversationState";
import { applyProposal, protectedBy, writtenProposal } from "../lib/conversationLocks";
import { OLD_KEY as storageKey, readThreads } from "../lib/threadStore";
import { conversationServer } from "@/test/conversationServer";
import { TURN_DEADLINE } from "../hooks/useConversationAsk";

beforeAll(async () => { await preloadConversation(); await preloadCalibration(); });

const batch = {
  _id: 27, created_at: 123, name: "Test batch", state: "done", inputs: {},
  requests: [{ seed: 42, state: "done", ran: 47, outputs: ["first", "second"].map(image_id => ({
    image_id, in_library: true, width: 768, height: 1152, thumb_url: "/thumb/" + image_id,
  })) }],
} as Batch;
const enqueue = vi.fn(async () => batch);
afterEach(() => {
  // Unmounted first: Conversation saves its threads as it closes.
  cleanup();
  vi.unstubAllGlobals();
  enqueue.mockClear();
  localStorage.clear();
});

type SetDraft = Dispatch<SetStateAction<typeof DEFAULT_FORM>>;
type Heard = (secret: boolean) => void;
/** `came`: the page's draft is marked private as Conversation opens. */
function Harness({ start = DEFAULT_FORM, edit, heard, came = false }: { start?: typeof DEFAULT_FORM; edit?: (set: SetDraft) => void; heard?: Heard; came?: boolean }) {
  const [form, setForm] = useState(start);
  const [secret, setSecret] = useState(came);
  const tell = useCallback((s: boolean) => { heard?.(s); setSecret(s); }, [heard]);
  // The user's own hand on the draft, from outside.
  useEffect(() => edit?.(setForm), [edit]);
  return <Conversation visible draftPrivate={secret} tellPrivate={tell} form={form} setForm={setForm} switchDraft={setForm}
    board={[]} layers={part => part === "Prompt" ? <output>{form.prompt}</output> : null}
    blocked={null} queuePending={false} enqueue={enqueue} queueBody={f => toQueueBody(f, "builtin", [], undefined, undefined)} autoName="Demo" defaultPerRequest={1} />;
}
let cache: QueryClient;
function mount(answer?: (url: string, body: { text?: string }, init?: RequestInit) => unknown, vision = false, start = DEFAULT_FORM, edit?: (set: SetDraft) => void, confirms = false, heard?: Heard, came = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache = client;
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision, model: "Test" });
  client.setQueryData(PROFILES_KEY, { bases: [], checkpoints: [], loras: [] });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const given = await answer?.(url, init?.body ? JSON.parse(String(init.body)) : {}, init);
    if (given instanceof Response) return given;
    if (given) return Response.json(given);
    if (url.endsWith("/write")) return Response.json({ variants: [{
      title: "Sunset", terms: [{ tag: "sky", status: "known" }], characters: [], dropped: [],
    }] });
    if (url.endsWith("/edit")) return Response.json({ variants: [{
      changes: [{ before: "sky", after: "clouds" }], characters: [],
    }] });
    if (url.endsWith("/runs/active")) return Response.json(null);
    if (url.endsWith("/batches/27")) return Response.json(batch);
    if (url.endsWith("/llm/connection")) return Response.json({ profiles: [], active: "", current_model: "", providers: [] });
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter><QueryClientProvider client={client}><ToastProvider>{confirms ? <ConfirmProvider><Harness start={start} edit={edit} heard={heard} came={came} /></ConfirmProvider> : <Harness start={start} edit={edit} heard={heard} came={came} />}</ToastProvider></QueryClientProvider></MemoryRouter>);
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
  const queue = screen.getByRole("button", { name: "Queue" });
  expect(queue).toBeDisabled();
  fireEvent.pointerEnter(queue.parentElement!, { pointerType: "mouse" });
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Apply or dismiss the suggestion first");
  fireEvent.pointerLeave(queue.parentElement!, { pointerType: "mouse" });
  fireEvent.click(screen.getByLabelText("Lock Prompt"));
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Unlock Prompt"));
  fireEvent.click(apply);
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  expect(enqueue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByLabelText("Select image #2"));
  expect(screen.getByText("Active image #2")).toBeInTheDocument();
  send("Make it cloudy");
  fireEvent.click(await screen.findByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("clouds");
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/edit"))?.[1]?.body));
  expect(body.conversation).toContain("A sunset");
  expect(body.reference_id).toBeUndefined();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns[1].batch?.recipe.prompt).toBe("sky"));
  send("Go back to #1");
  expect(screen.getByText("Using the prompt, settings and seed of #1")).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))).toHaveLength(1);
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].draft.seed).toEqual({ mode: "fixed", value: 42 }));
  // Settings alone keep the prompt as it is.
  send("Make it cloudy");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Use image" }));
  take(["checkpoint", "sampling", "size", "seed"]);
  expect(screen.getByRole("status")).toHaveTextContent("clouds");
  fireEvent.click(screen.getByRole("button", { name: "Use image" }));
  take(TAKE_PARTS);
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  fireEvent.click(screen.getByText("New conversation"));
  expect(screen.queryByLabelText("Select image #1")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sunset" }));
  await waitFor(() => expect(screen.getByText("Active image #1")).toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("sky");
  expect(enqueue).toHaveBeenCalledTimes(1);
  // A finished batch says how long it took.
  expect(screen.getAllByText("47s").length).toBeGreaterThan(0);
// A long walk through the whole view: near the default limit on a busy machine.
}, 15_000);

/** Switches the open Use image panel to `parts`, and takes them. */
const take = (parts: readonly TakePart[]) => {
  const panel = within(screen.getByRole("dialog", { name: "Use image" }));
  for (const part of TAKE_PARTS) {
    const chip = panel.getByRole("button", { name: new RegExp(`^${TAKE_LABELS[part]}$`, "i") });
    if ((chip.getAttribute("aria-pressed") === "true") !== parts.includes(part)) fireEvent.click(chip);
  }
  fireEvent.click(panel.getByRole("button", { name: "Use" }));
};

const sendAs = (value: string) => {
  fireEvent.change(screen.getByLabelText("Message"), { target: { value } });
  fireEvent.click(screen.getByLabelText("Send"));
};
const judge = (n: number, verdict = "Works") =>
  fireEvent.click(within(screen.getByRole("group", { name: `Your verdict on #${n}` })).getByRole("button", { name: verdict }));
const said = (reply: string, changes: unknown[] = []) => ({ variants: [{ reply, changes, characters: [] }] });

it("talks: a question is answered, and a reply stays after Apply or Dismiss", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : /improve/.test(body.text ?? "") ? said("Softer light would help the face.")
    : /cloudy/.test(body.text ?? "") ? said("Clouds it is.", [{ before: "sky", after: "clouds" }])
    : said("Rain could suit it.", [{ before: "", after: "rain" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("How can we improve this?");
  expect(await screen.findByText("Softer light would help the face.")).toBeInTheDocument();
  expect(screen.queryByText("Apply changes")).toBeNull();
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/edit"))?.[1]?.body));
  expect(body.chat).toBe(true);
  sendAs("Make it cloudy");
  expect(await screen.findByText("Clouds it is.")).toBeVisible();
  // The chips list the changes: no count beside the model's own words.
  expect(screen.queryByText(/Replace “sky”/)).toBeNull();
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByText("Clouds it is.")).toBeVisible();
  expect(screen.getAllByText("Recipe updated")).toHaveLength(2);
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.getByText("Rain could suit it.")).toBeInTheDocument();
  expect(screen.getByText("Suggested")).toBeInTheDocument();
  expect(screen.queryByText("Dismissed")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("clouds");
});

const compared = (other: string) => {
  const side = (key: string) => ({ key, name: key, images: 40, scores: { count: 2, mean: 4, stars: [] } });
  const mark = (rate: number) => ({ state: rate < 0.4 ? "rarely" : "usually", rate, n: 40, seen: 1, unsure: false });
  return { current: side("one"), other: side(other), tags: [{ tag: "fog", current: mark(0.1), other: mark(0.9) }], of: 5 };
};

it("shows the checkpoints an answer compared, under its words, before and after it is settled", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : { ...said("The counts don't settle it.", /which/i.test(body.text ?? "") ? [] : [{ before: "", after: "rain" }]), advice: compared("two") });
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Which checkpoint suits this?");
  const table = await screen.findByRole("table", { name: "one and two on this prompt" });
  expect(within(table).getByRole("row", { name: /fog/ })).toHaveTextContent(/10%.*90%/);
  // Not installed here: nothing to use.
  expect(screen.queryByRole("button", { name: /^Use two/ })).toBeNull();
  sendAs("Add rain, whatever the checkpoint");
  await screen.findByText("Apply changes");
  expect(screen.getAllByRole("table")).toHaveLength(2);
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.getAllByRole("table")).toHaveLength(2);
  const asked = fetch.mock.calls.filter(([url]) => /\/(write|edit)$/.test(url)).map(([, init]) => JSON.parse(String(init?.body)));
  const { key } = readThreads(DEFAULT_FORM)[0];
  for (const body of asked) expect(body).toMatchObject({ thread: key, workflow: DEFAULT_FORM.workflow });
  // Kept with their turns.
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.filter(t => t.advice)).toHaveLength(2));
});

it("says how much of the prompt a comparison is of, and shows none with nothing beside it once edits were asked for", async () => {
  const alone = { ...compared("two"), other: null };
  mount((url, body) => !url.endsWith("/edit") ? undefined
    : { ...said("Here.", /which/i.test(body.text ?? "") ? [] : [{ before: "", after: "rain" }]), advice: /which/i.test(body.text ?? "") ? compared("two") : alone });
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Which checkpoint suits this?");
  expect(await screen.findByRole("table")).toHaveTextContent(/1 of 5 tags/);
  sendAs("Add rain, the checkpoint is fine");
  fireEvent.click(await screen.findByText("Apply changes"));
  expect(screen.getAllByRole("table")).toHaveLength(1);
});

it("previews the trials memory would send, for this conversation and workflow", async () => {
  const fetch = mount(url => !url.endsWith("/memory/preview") ? undefined : { hosted: false, notes: [], examples: [], attach: [],
    observations: [{ id: "obs_a", changes: ["Prompt fog → fog:1.2"], summary: "helped in 2 of 3", aspect: null, workflow: "wf", helped: 2, hurt: 1, total: 3 }] });
  fireEvent.click(await screen.findByRole("button", { name: "Memory options" }));
  fireEvent.click(await screen.findByText("See what gets sent"));
  expect(await screen.findByText(/fog 1\.0 → 1\.2: helped in 2 of 3/)).toBeInTheDocument();
  const panel = screen.getByRole("dialog", { name: "Sent with your message" });
  expect(panel).toHaveTextContent("(local)");
  fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Sent with your message" })).toBeNull();
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/memory/preview"))![1]?.body));
  expect(body).toMatchObject({ thread: expect.stringMatching(/^[0-9a-f]{32}$/), workflow: DEFAULT_FORM.workflow });
});

it("says what a wordless proposal changes", async () => {
  mount((url) => url.endsWith("/edit") ? said("", [{ before: "sky", after: "clouds" }]) : undefined);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Make it cloudy");
  expect(await screen.findByText("Prompt · Replace “sky” with “clouds”")).toBeVisible();
});

it("refines an open proposal with a message: its answer replaces it", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : /blush/.test(body.text ?? "") ? said("Blushing, and still raining.", [{ before: "", after: "rain" }, { before: "", after: "blush" }])
    : said("Rain could suit it.", [{ before: "", after: "rain" }, { before: "", after: "smile" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  sendAs("Make her blush instead of smiling");
  expect(await screen.findByText("Blushing, and still raining.")).toBeInTheDocument();
  expect(screen.getByText(/refined/)).toBeInTheDocument();
  const asked = fetch.mock.calls.filter(([url]) => url.endsWith("/edit")).map(([, init]) => JSON.parse(String(init?.body)));
  expect(asked[asked.length - 1].conversation).toMatch(/still open \(not applied\).*\+rain, .*\+smile/);
  // Sent with the suggestion taken in, and what it is made of.
  const last = asked[asked.length - 1];
  expect(last).toMatchObject({ current: "sky, rain, smile", tags: ["sky", "rain", "smile"] });
  expect(last.open_suggestion).toEqual({ on: ["rain", "smile"].map(after => ({ field: "Prompt", before: "", after })), off: [], draft: { current: "sky", tags: ["sky"], negative: "", negative_tags: [], characters: [] } });
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("blush");
  expect(screen.getByRole("status")).not.toHaveTextContent("smile");
});

it.each([
  ["", {}, true],
  [" of a private turn", { private: true }, false],
  [" with an image attached", { reference: "first" }, true],
  [" answered with memories", { usedMemories: ["m1"] }, false],
])("sends a first draft not applied to be refined, never a private one or one with memories%s: %j", async (_, turn, refines) => {
  const option = writtenProposal({ title: "Sunset", terms: ["sky", "red_hair"].map(tag => ({ tag, status: "known" })), characters: [], dropped: [] } as never);
  saved({ name: "First", turns: [{ id: 1, message: "A sunset", reply: "", ...turn }],
    pending: { options: [option], base: DEFAULT_FORM, option: 0, skipped: [1], turn: 1 } });
  const fetch = mount(url => url.endsWith("/llm/memory") ? { items: [], settings: {} } : undefined);
  sendAs("Make it warmer");
  const sent = () => fetch.mock.calls.filter(([url]) => /\/(write|edit)$/.test(url));
  await waitFor(() => expect(sent()).toHaveLength(1));
  const [url, init] = sent()[0];
  const body = JSON.parse(String(init?.body));
  expect(url).toMatch(refines ? /edit$/ : /write$/);
  if (refines) {
    expect(body).toMatchObject({ current: "sky", tags: ["sky"] });
    expect(body.open_suggestion).toEqual({
      on: [{ field: "Prompt", before: "", after: "sky" }], off: [{ field: "Prompt", before: "", after: "red hair" }],
      draft: { current: "", tags: [], negative: "", negative_tags: [], characters: [] },
    });
  } else expect(body.open_suggestion).toBe(false);
  // What the history leaves out isn't told of there either.
  expect(/still open \(not applied\)/.test(body.conversation)).toBe(refines && !("reference" in turn));
  if (!refines) expect(JSON.stringify(body)).not.toMatch(/sky|red.hair/);
  await screen.findByText("Apply changes");
});

it("offers no Retry while another model is being checked", async () => {
  mount((url) => url.endsWith("/edit") ? said("Fog could help.") : undefined);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Would fog do?");
  await screen.findByText("Fog could help.");
  const mark = (outdated: boolean) => act(() => { cache.setQueryData(["llm", "status"], { configured: true, ok: true, vision: false, model: "Test", outdated }); });
  expect(screen.getAllByRole("button", { name: /Retry/ })).not.toHaveLength(0);
  mark(true);
  await waitFor(() => expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull());
  mark(false);
  await waitFor(() => expect(screen.getAllByRole("button", { name: /Retry/ })).not.toHaveLength(0));
});

it("asks a refinement again over the suggestion it was sent over", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : /fog/.test(body.text ?? "") ? said("Fog could help.") : said("Rain could suit it.", [{ before: "", after: "rain" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  sendAs("Would fog do?");
  await screen.findByText("Fog could help.");
  const asked = () => fetch.mock.calls.filter(([url]) => url.endsWith("/edit")).map(([, init]) => JSON.parse(String(init?.body)));
  const again = screen.getAllByRole("button", { name: /Retry/ });
  // The question's, under the open suggestion's own.
  fireEvent.click(again[again.length - 1]);
  await waitFor(() => expect(asked()).toHaveLength(3));
  expect(asked()[2]).toMatchObject({ text: "Would fog do?", current: "sky, rain", open_suggestion: { on: [{ after: "rain" }], off: [] } });
  expect(asked()[2].conversation).toBe(asked()[1].conversation);
  await waitFor(() => expect(screen.queryByLabelText("Waiting for the reply")).toBeNull());
  // Still there to refine, past the reply.
  sendAs("Make it a storm");
  await waitFor(() => expect(asked()).toHaveLength(4));
  expect(asked()[3]).toMatchObject({ current: "sky, rain", open_suggestion: { on: [{ after: "rain" }] } });
});

it.each([["refined", "refined"], ["restarted", "not applied"]])("closes the suggestion a message left nothing of: %s", async (outcome, label) => {
  mount((url, body) => !url.endsWith("/edit") ? undefined
    : /no rain/.test(body.text ?? "") ? { variants: [{ changes: [], characters: [], reply: "", outcome }] }
    : said("Rain could suit it.", [{ before: "", after: "rain" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Apply changes");
  sendAs("no rain");
  expect(await screen.findByText("Nothing is left of the suggestion.")).toBeInTheDocument();
  expect(screen.queryByText("Apply changes")).toBeNull();
  expect(screen.getByText(new RegExp(label))).toBeInTheDocument();
  // Taken back, it is open again.
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(await screen.findByText("Apply changes")).toBeInTheDocument();
});

const openRain = (turn: number) => ({
  options: [{ reply: "", title: "", dropped: [], images: [], calls: [], changes: [{ field: "Prompt", before: "", after: "rain" }] }],
  base: { ...DEFAULT_FORM, prompt: "sky" }, option: 0, skipped: [], turn,
});

it.each([[1, true], [7, false], [undefined, false]])("sends an interrupted message again over the suggestion it was sent over (%s), never another", async (over, same) => {
  const draft = { ...DEFAULT_FORM, prompt: "sky" };
  localStorage.setItem(storageKey, JSON.stringify([{ id: 1, name: "First", draft, seen: draft, text: "", locks: [],
    turns: [{ id: 1, message: "Weather?", reply: "" }], pending: openRain(1), sending: { message: "Make it a storm", over } }]));
  const fetch = mount(undefined, false, draft);
  fireEvent.click(within(await screen.findByRole("group", { name: "Interrupted message" })).getByRole("button", { name: "Retry" }));
  const sent = () => fetch.mock.calls.filter(([url]) => url.endsWith("/edit"));
  await waitFor(() => expect(sent()).toHaveLength(1));
  const body = JSON.parse(String(sent()[0][1]?.body));
  expect(body.current).toBe(same ? "sky, rain" : "sky");
  expect("open_suggestion" in body).toBe(same);
});

it("doesn't call a first message a refinement", async () => {
  const fetch = mount();
  sendAs("A sunset");
  await screen.findByText("Apply changes");
  expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/write"))?.[1]?.body)).open_suggestion).toBe(false);
});

it("shows each lookup while the answer is on its way", async () => {
  let finish = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const line = (x: unknown) => c.enqueue(new TextEncoder().encode(JSON.stringify(x) + "\n"));
      line({ did: "Searched your library · hat" });
      finish = () => {
        line({ did: "Searched your library · hat", got: "1 image · 5 stars" });
        line({ result: { variants: [{ title: "", terms: [], characters: [], dropped: [], reply: "Found it." }] } });
        c.close();
      };
    },
  });
  mount((url, sent) => !url.endsWith("/write") ? undefined
    : (expect((sent as { stream?: boolean }).stream).toBe(true),
      new Response(body, { headers: { "content-type": "application/x-ndjson" } })));
  sendAs("Show my best");
  const waiting = await screen.findByLabelText("Waiting for the reply");
  expect(await within(waiting).findByText("Searched your library · hat")).toBeInTheDocument();
  finish();
  expect(await screen.findByText("Found it.")).toBeInTheDocument();
});

/** The texts, each shown once, read down the page in this order. */
function inOrder(...texts: string[]) {
  const at = texts.map(text => screen.getByText(text));
  for (let i = 1; i < at.length; i++) {
    expect(at[i - 1].compareDocumentPosition(at[i]) & Node.DOCUMENT_POSITION_FOLLOWING, texts[i]).toBeTruthy();
  }
}

it("answers a question sent over an open proposal, leaving the proposal open", async () => {
  mount((url, body) => !url.endsWith("/edit") ? undefined
    : /generic/.test(body.text ?? "") ? said("The plain sky reads as stock.")
    : said("Rain could suit it.", [{ before: "", after: "rain" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  sendAs("What makes this image generic?");
  expect(await screen.findByText("The plain sky reads as stock.")).toBeInTheDocument();
  expect(screen.queryByText(/not applied/)).toBeNull();
  // In the order it was said: the proposal, the question, its answer.
  inOrder("Rain could suit it.", "What makes this image generic?", "The plain sky reads as stock.");
  fireEvent.click(screen.getByText("Apply changes"));
  // Applied from under the reply, it still offers to render.
  expect(await screen.findByRole("button", { name: "Generate" })).toBeInTheDocument();
});

it("takes a turn on its own once the newest output has Insights", async () => {
  const insights = {
    image_id: "first", model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [],
    missed: [{ tag: "sky", verdict: "absent", note: "No sky at all", taggable: true }], unwanted: [], fixes: [],
  };
  const fetch = mount((url, body) => url.includes("/feedback/first") ? insights
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? said("The sky never showed; try blue_sky.", [{ before: "sky", after: "blue_sky" }])
    : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  // Viewing an image asks nothing; judging it lets the comment be asked for.
  fireEvent.click(await screen.findByLabelText("Select image #1"));
  await screen.findByText("A plain test picture.");
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))).toHaveLength(0);
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  expect(await screen.findByText("The sky never showed; try blue_sky.")).toBeInTheDocument();
  const asked = fetch.mock.calls.filter(([url]) => url.endsWith("/edit"));
  expect(asked).toHaveLength(1);
  const body = JSON.parse(String(asked[0][1]?.body));
  expect(body.conversation).toContain("No sky at all");
  expect(screen.queryByText(/just judged/)).toBeNull();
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

it("shows a character change by name, as Manual does", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ConversationReply turn={{ message: "Furina", reply: "Cast",
    changes: [{ field: "Characters", before: "", after: "furina_(genshin_impact)" }] }} /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Recipe updated"));
  expect(screen.getByText(/^furina$/i)).toBeVisible();
  expect(screen.queryByText("furina_(genshin_impact)")).toBeNull();
});

it("strikes a character a change takes out, by the name itself", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const removal = { field: "Characters" as const, before: "furina_(genshin_impact)", after: "" };
  const form = { ...DEFAULT_FORM, characters: ["furina_(genshin_impact)"] };
  render(<QueryClientProvider client={client}>
    <ConversationReply turn={{ message: "Alone", reply: "Empty", changes: [removal] }} />
    <ProposalChips changes={[removal]} base={form} now={form} skipped={[]} toggle={() => {}} />
  </QueryClientProvider>);
  fireEvent.click(screen.getByText("Recipe updated"));
  const names = screen.getAllByText(/^furina$/i);
  expect(names).toHaveLength(2);
  for (const name of names) expect(name.tagName).toBe("S");
  expect(screen.getByRole("button", { name: /− furina/i })).toBeVisible();
});

it("groups applied changes behind a compact summary", () => {
  render(<ConversationReply turn={{ message: "Garden", reply: "Garden", changes: [
    { field: "Prompt", before: "", after: "sky" }, { field: "Prompt", before: "mist", after: "" },
  ] }} />);
  expect(screen.getByText("1 added · 1 removed")).toBeVisible();
  expect(screen.getByText("sky")).not.toBeVisible();
  fireEvent.click(screen.getByText("Recipe updated"));
  expect(screen.getByText("sky")).toBeVisible();
});

it("shows the message at once and a placeholder until the reply comes", async () => {
  let reply = (_: unknown) => {};
  mount(url => url.endsWith("/write") ? new Promise(r => { reply = r; }) : undefined);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "a cat on a roof" } });
  fireEvent.click(screen.getByLabelText("Send"));
  expect(await screen.findByText("a cat on a roof")).toBeInTheDocument();
  expect(screen.getByLabelText("Message")).toHaveValue("");
  expect(screen.getByLabelText("Waiting for the reply")).toBeInTheDocument();
  reply({ variants: [{ reply: "A cat it is.", title: "Cat", terms: [{ tag: "cat", status: "known" }], characters: [], dropped: [] }] });
  expect(await screen.findByText("A cat it is.")).toBeInTheDocument();
  expect(screen.queryByLabelText("Waiting for the reply")).not.toBeInTheDocument();
  expect(screen.getAllByText("a cat on a roof")).toHaveLength(1);
});

it("shows library images the model found and takes one into the recipe", async () => {
  const remix = {
    image_id: "L1:best.png", source: "comfyui", workflow: null, seed: 7, batch: null,
    prompt: "lighthouse, dusk", prompt_from: "image", negative: "", characters: [], width: 832, height: 1216,
    sampling: { steps: 30 }, checkpoint: "b.safetensors", loras: [],
  };
  const fetch = mount(url => url.endsWith("/write") ? { variants: [{
    reply: "Here is your best one.", title: "", terms: [], characters: [], dropped: [], images: ["L1:best.png"],
    calls: [{ did: "Searched your library · best", got: "1 image · 5 stars" }],
  }] } : url.includes("/remix") ? remix
    : url.endsWith("/generators") ? [{ _id: "builtin", kind: "builtin", name: "Built-in", ready: true, slots: {} }]
    : url.includes("thumb-url") ? { thumb_url: "/t/best.png" } : undefined);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "fetch one of my best images" } });
  fireEvent.click(screen.getByLabelText("Send"));
  expect(await screen.findByText("Here is your best one.")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Looked up" })).toHaveTextContent("Searched your library · best");
  expect(screen.getByRole("link", { name: "Open library image 1" })).toHaveAttribute("href", "/image/L1%3Abest.png");
  // Nothing to apply: an answer that shows images is just a reply.
  expect(screen.queryByText("Apply changes")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use library image 1" }));
  take(TAKE_PARTS);
  expect(await screen.findByText("Using the prompt, settings and seed of this image")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("lighthouse, dusk");
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].draft).toMatchObject({
    seed: { mode: "fixed", value: 7 }, width: 832, height: 1216,
  }));
  const asked = JSON.parse(String(fetch.mock.calls.filter(([url]) => url.endsWith("/write"))[0][1]?.body));
  expect(asked.chat).toBe(true);
});

it("starts a conversation of its own from a remix, leaving the open one's draft as it was", async () => {
  const open = { ...newThread(1, { ...DEFAULT_FORM, prompt: "my own idea" }), name: "Mine", turns: [{ id: 1, message: "hi", reply: "hello" }] };
  localStorage.setItem(storageKey, JSON.stringify([open]));
  const remix = { private: false, form: { ...DEFAULT_FORM, prompt: "lighthouse", seed: { mode: "fixed" as const, value: 7 }, remix: { image: "L1:best.png", seed: 7 } } };
  const started = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Page() {
    // Manual's draft, as the page has it when the remix comes in.
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "manual's draft" });
    const [visible, setVisible] = useState(false);
    const [given] = useState(remix);
    return <Conversation visible={visible} remix={visible ? undefined : given} remixStarted={() => { started(); setVisible(true); }}
      form={form} setForm={setForm} switchDraft={setForm} board={[]} layers={part => part === "Prompt" ? <output>{form.prompt}</output> : null}
      blocked={null} queuePending={false} enqueue={enqueue} queueBody={f => toQueueBody(f, "builtin", [], undefined, undefined)} autoName="Demo" defaultPerRequest={1} />;
  }
  render(<MemoryRouter><QueryClientProvider client={client}><ToastProvider><Page /></ToastProvider></QueryClientProvider></MemoryRouter>);
  expect(await screen.findByText("Using the prompt, settings and seed of this image")).toBeInTheDocument();
  expect(started).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("lighthouse");
  cleanup();
  const threads = readThreads(DEFAULT_FORM);
  expect(threads.map(t => t.draft.prompt).sort()).toEqual(["lighthouse", "my own idea"]);
});

it("retries the latest turn in its place, hidden while the new answer comes", async () => {
  let n = 0;
  const fetch = mount(url => url.endsWith("/write") ? { variants: [{
    reply: `Answer ${++n}`, title: "", terms: [], characters: [], dropped: [],
  }] } : undefined);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "what makes a good sky?" } });
  fireEvent.click(screen.getByLabelText("Send"));
  expect(await screen.findByText("Answer 1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.queryByText("Answer 1")).toBeNull();
  expect(await screen.findByText("Answer 2")).toBeInTheDocument();
  expect(screen.queryByText("Answer 1")).toBeNull();
  expect(screen.getAllByText("what makes a good sky?", { selector: "p" })).toHaveLength(1);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/write"))).toHaveLength(2);
});

it("takes the last message back to edit, dropping the answer to it", async () => {
  mount(url => url.endsWith("/write") ? { variants: [{
    reply: "A dragon, then.", title: "", terms: [], characters: [], dropped: [],
  }] } : undefined);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "a dragn" } });
  fireEvent.click(screen.getByLabelText("Send"));
  expect(await screen.findByText("A dragon, then.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(screen.queryByText("A dragon, then.")).toBeNull();
  expect(screen.queryByText("a dragn", { selector: "p" })).toBeNull();
  expect(screen.getByLabelText("Message")).toHaveValue("a dragn");
});

it("leaves cancelled images out of a batch's count", async () => {
  const cancelled = { ...batch, requests: [
    batch.requests[0], { seed: 43, state: "cancelled", images: 1, outputs: [] },
  ] } as Batch;
  mount(url => url.endsWith("/write") ? { variants: [{ title: "Sky", terms: [{ tag: "sky", status: "known" }], characters: [], dropped: [] }] }
    : url.endsWith("/batches/27") ? cancelled : undefined);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "a sky" } });
  fireEvent.click(screen.getByLabelText("Send"));
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(await screen.findByText("2/2")).toBeInTheDocument();
  expect(screen.getByText("· 1 cancelled")).toBeInTheDocument();
});

it("starts a new conversation with the same image count and batch size", async () => {
  mount(undefined, false, { ...DEFAULT_FORM, count: 2, perRequest: 3 });
  fireEvent.click(screen.getAllByRole("button", { name: "New conversation" })[0]);
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].draft).toMatchObject({ count: 2, perRequest: 3 }));
});

it.each([false, true])("comments once after judging an output (private origin: %s)", async privateOrigin => {
  const one = { ...batch, requests: [
    { ...batch.requests[0], outputs: [batch.requests[0].outputs[0]] },
    { seed: 43, state: "cancelled", images: 1, outputs: [] },
  ] } as Batch;
  const insights = {
    image_id: "first", model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [],
    missed: [], unwanted: [], fixes: [],
  };
  const fetch = mount((url, body) => url.includes("/feedback/first") ? insights
    : url.endsWith("/llm/settings") ? { check_generated: true, attach_latest: false, check_all: false, use_taste: false }
    : url.endsWith("/batches/27") ? one
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? { variants: [{ reply: "Looks right.", changes: [], characters: [] }] }
    : undefined, true);
  if (privateOrigin) {
    fireEvent.click(screen.getByRole("button", { name: "Memory options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
  }
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("A plain test picture.");
  expect(screen.queryByRole("button", { name: "Comment now" })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/edit"))).toBe(false);
  judge(1, "Something's off");
  // While the why is being typed it waits; then it comes by itself.
  fireEvent.click(screen.getByRole("button", { name: "Add why, for #1" }));
  const why = screen.getByLabelText("Why, for #1");
  fireEvent.change(why, { target: { value: "too flat" } });
  await new Promise(r => setTimeout(r, VERDICT_SETTLE + 300));
  expect(screen.queryByText("Looks right.")).toBeNull();
  fireEvent.submit(why);
  expect(await screen.findByText("Looks right.", undefined, { timeout: VERDICT_SETTLE + 2000 })).toBeInTheDocument();
  expect(screen.queryByLabelText("Waiting for the check")).toBeNull();
  const review = fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))
    .map(([, init]) => JSON.parse(String(init?.body))).find(b => /just judged/.test(b.text));
  expect(review.reference_id).toBe("first");
  expect(review.text).toContain('the new image: #1 is off ("too flat")');
  expect(review.conversation).toContain("Selected image prompt: sky");
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0]?.auto).toBe(true));
  expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0]?.reference).toBeUndefined();
  sendAs("Try a longer lens");
  await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.body
    && JSON.parse(String(init.body)).text === "Try a longer lens")).toBe(true));
  const later = fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))
    .map(([, init]) => JSON.parse(String(init?.body))).find(b => b.text === "Try a longer lens");
  // Without the conversation's key no other conversation's trials are read.
  expect(!!review.thread).toBe(!privateOrigin);
  if (privateOrigin) {
    expect(review.brief?.verdicts ?? []).toEqual([]);
    expect(later.brief?.verdicts ?? []).toEqual([]);
    expect(later.conversation).not.toContain("too flat");
    expect(later.conversation).not.toContain("Looks right.");
  } else {
    expect(later.brief.verdicts).toMatchObject([{ image: "#1", note: "too flat" }]);
    expect(later.conversation).toContain("Looks right.");
  }
}, 20_000);

it("answers every verdict of a batch in one comment, once all its images are judged", async () => {
  const insights = (id: string) => ({
    image_id: id, model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [], missed: [], unwanted: [], fixes: [],
  });
  const fetch = mount((url, body) => url.includes("/feedback/") ? insights(url.includes("first") ? "first" : "second")
    : url.endsWith("/llm/settings") ? { check_generated: true, attach_latest: false, check_all: false, use_taste: false }
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? said("Go on from the first.") : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Active image #1");
  judge(1);
  expect(screen.getByText("1 of 2 judged")).toBeInTheDocument();
  await new Promise(r => setTimeout(r, VERDICT_SETTLE + 300));
  const asked = () => fetch.mock.calls.filter(([url]) => String(url).endsWith("/edit")).map(([, init]) => JSON.parse(String(init?.body)));
  expect(asked()).toHaveLength(0);
  fireEvent.click(screen.getByLabelText("Select image #2"));
  judge(2, "Something's off");
  expect(await screen.findByText("Go on from the first.", undefined, { timeout: VERDICT_SETTLE + 2000 })).toBeInTheDocument();
  expect(asked()).toHaveLength(1);
  expect(asked()[0].text).toContain("2 of the 2 new images: #1 works; #2 is off.");
  // It looks at the one that works.
  expect(asked()[0].reference_id).toBe("first");
}, 20_000);

it("isn't named after its own review of a batch queued without a message", async () => {
  mount((url, body) => url.includes("/feedback/") ? {
    image_id: url.includes("first") ? "first" : "second", model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [], missed: [], unwanted: [], fixes: [],
  } : url.endsWith("/llm/settings") ? { check_generated: true, attach_latest: false, check_all: false, use_taste: false }
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? said("Go on from the first.") : undefined, true, { ...DEFAULT_FORM, prompt: "sky" });
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await screen.findByText("Active image #1");
  judge(1);
  fireEvent.click(screen.getByLabelText("Select image #2"));
  judge(2, "Something's off");
  await screen.findByText("Go on from the first.", undefined, { timeout: VERDICT_SETTLE + 2000 });
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0].reply).toBe("Go on from the first."));
  expect(readThreads(DEFAULT_FORM)[0].name).toBe("New conversation");
}, 20_000);

it("comments on a batch larger than a request's verdicts once all are judged, each still marked", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `out${i + 1}`);
  const many = { ...batch, requests: [{ ...batch.requests[0], outputs: ids.map(image_id => ({ ...batch.requests[0].outputs[0], image_id })) }] } as Batch;
  const fetch = mount((url, body) => url.includes("/feedback/") ? {
    image_id: decodeURIComponent(url.split("/feedback/")[1]), model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [], missed: [], unwanted: [], fixes: [],
  } : url.endsWith("/llm/settings") ? { check_generated: true, attach_latest: false, check_all: false, use_taste: false }
    : url.endsWith("/batches/27") ? many
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? said("All twelve read.") : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Active image #1");
  for (let n = 1; n <= 12; n++) {
    fireEvent.click(screen.getByLabelText(`Select image #${n}`));
    judge(n, n % 2 ? "Works" : "Something's off");
    if (n < 12) expect(screen.getByText(`${n} of 12 judged`)).toBeInTheDocument();
  }
  expect(await screen.findByText("All twelve read.", undefined, { timeout: VERDICT_SETTLE + 3000 })).toBeInTheDocument();
  const asked = fetch.mock.calls.filter(([url]) => String(url).endsWith("/edit")).map(([, init]) => JSON.parse(String(init?.body)));
  expect(asked).toHaveLength(1);
  expect(asked[0].text).toContain("12 of the 12 new images: #1 works; #2 is off;");
  // What goes beside it stays within what the server takes.
  expect(asked[0].brief.verdicts).toHaveLength(8);
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].branches![0].brief.verdicts).toHaveLength(12));
}, 30_000);

it("keeps a trial private when what it continues from came of a private turn", async () => {
  const fetch = mount();
  fireEvent.click(screen.getByRole("button", { name: "Memory options" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByRole("button", { name: "Continue from this" }));
  // An ordinary turn since, so the private one is no longer the latest.
  sendAs("Make it cloudy");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  const trials = () => fetch.mock.calls.filter(([url, init]) => String(url).endsWith("/llm/trials") && init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)));
  await waitFor(() => expect(trials()).toHaveLength(1));
  expect(trials()[0].private).toBe(true);
  // Said to the server too: the batch keeps it once the conversation is gone.
  expect(enqueue.mock.calls).toEqual([[true], [true]]);
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.filter(t => t.batch).map(t => t.batch!.private)).toEqual([true, true]));
});

it("still says how an image came out when the user continues from it before its check is in", async () => {
  const one = { ...batch, total: 1, state: "done", requests: [
    { ...batch.requests[0], outputs: [batch.requests[0].outputs[0]] },
  ] } as Batch;
  let checkIn = (_: unknown) => {};
  const check = new Promise(r => { checkIn = r; });
  mount((url, body) => url.includes("/feedback/first") ? check
    : url.endsWith("/llm/settings") ? { check_generated: true, attach_latest: false, check_all: false, use_taste: false }
    : url.endsWith("/batches/27") ? one
    : url.endsWith("/edit") && /just judged/.test(body.text ?? "") ? { variants: [{ reply: "Looks right.", changes: [], characters: [] }] }
    : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByRole("button", { name: "Continue from this" });
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue from this" }));
  expect(await screen.findByText("Continuing from #1")).toBeInTheDocument();
  expect(screen.queryByText("Looks right.")).toBeNull();
  checkIn({ image_id: "first", model: "m", secs: 1, at: 1, summary: "A plain test picture.", unchecked: [], matched: [],
    missed: [], unwanted: [], fixes: [] });
  expect(await screen.findByText("Looks right.")).toBeInTheDocument();
});

it("keeps a private turn private when its send fails and is sent again", async () => {
  let fail = true;
  const fetch = mount(url => url.endsWith("/write") && fail ? new Response("no", { status: 500 }) : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Memory options" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
  // Said in words, and turned off where it is said.
  expect(screen.getByLabelText("Message")).toHaveAttribute("placeholder", "Private message");
  fireEvent.click(screen.getByRole("button", { name: "Turn off private" }));
  expect(screen.queryByText("Private")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Memory options" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
  expect(screen.getByText("Private")).toBeInTheDocument();
  sendAs("A sunset");
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Message")).toHaveValue("A sunset");
  expect(screen.getByRole("button", { name: "Memory options (private turn)" })).toBeInTheDocument();
  fail = false;
  fireEvent.click(screen.getByLabelText("Send"));
  await screen.findByText("Apply changes");
  const asked = fetch.mock.calls.filter(([url]) => url.endsWith("/write")).map(([, init]) => JSON.parse(String(init?.body)));
  expect(asked.map(b => [b.private, b.capture])).toEqual([[true, false], [true, false]]);
});

it("sends no image on its own review with checks off and Attach off, even once judged", async () => {
  const one = { ...batch, requests: [
    { ...batch.requests[0], outputs: [batch.requests[0].outputs[0]] },
    { seed: 43, state: "cancelled", images: 1, outputs: [] },
  ] } as Batch;
  const fetch = mount((url) => url.endsWith("/llm/settings") ? { check_generated: false, attach_latest: false, check_all: false, use_taste: false }
    : url.includes("/feedback/") ? new Response("none", { status: 404 })
    : url.endsWith("/batches/27") ? one : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/batches/27"))).toBe(true));
  await screen.findByRole("group", { name: "Your verdict on #1" });
  judge(1);
  await new Promise(r => setTimeout(r, VERDICT_SETTLE + 300));
  expect(screen.getByRole("button", { name: "Comment now" })).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url, init]) => String(url).endsWith("/edit") || (init as RequestInit | undefined)?.method === "POST" && /\/llm\/pending\//.test(String(url)))).toBe(false);
  expect(screen.queryByLabelText("Waiting for the check")).toBeNull();
}, 20_000);

it("says why Send is off while the model is being checked, and offers a retry when the check failed", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/llm/status")
    ? new Promise<Response>(() => {}) : Response.json(url.endsWith("/llm/connection") ? { profiles: [], active: "", current_model: "", providers: [] } : [])));
  render(<MemoryRouter><QueryClientProvider client={client}><Harness /></QueryClientProvider></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "a sky" } });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Send" }).parentElement!);
  expect(await screen.findByText("Checking the model…")).toBeInTheDocument();
});

it("sends on Enter and adds a line on Shift+Enter in the message box", async () => {
  const fetch = mount();
  const box = screen.getByLabelText("Message");
  expect(box.tagName).toBe("TEXTAREA");
  fireEvent.change(box, { target: { value: "a sky" } });
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/write"))).toBe(false);
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/write"))).toBe(true));
});

it("shows a failed read of the check as such, refreshing without asking the model", async () => {
  const fetch = mount(url => url.includes("/llm/pending/") ? new Response("no", { status: 500 })
    : url.includes("/feedback/") ? new Response("no", { status: 500 }) : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByLabelText("Select image #1"));
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  const line = (await screen.findByText(/Couldn't load the check of #1/)).closest("p")!;
  fireEvent.click(within(line).getByRole("button", { name: "Refresh" }));
  expect(fetch.mock.calls.some(([url, init]) =>
    String(url).includes("/llm/pending/") && (init as RequestInit | undefined)?.method === "POST")).toBe(false);
});

it("separates a failed status request from not being set up", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/llm/status")
    ? new Response("down", { status: 500 }) : Response.json(url.endsWith("/llm/connection") ? { profiles: [], active: "", current_model: "", providers: [] } : [])));
  render(<MemoryRouter><QueryClientProvider client={client}><Harness /></QueryClientProvider></MemoryRouter>);
  expect(await screen.findByText(/Couldn't check the model\./)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});

it("says it is waiting while the picked image's check is still to come", async () => {
  // A check from before (outdated): the new one is still to come.
  mount(url => url.includes("/feedback/") ? {
    image_id: "first", model: "m", secs: 1, at: 1, summary: "", unchecked: [], matched: [],
    missed: [], unwanted: [], fixes: [], outdated: true,
  } : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByLabelText("Select image #1"));
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  expect(await screen.findByLabelText("Waiting for the check")).toHaveTextContent("Checking #1");
});

it("starts the picked image's check when nothing else will", async () => {
  const fetch = mount((url, _body) => url.includes("/llm/pending/") ? { pending: false }
    : url.includes("/feedback/") ? {
      image_id: "first", model: "m", secs: 1, at: 1, summary: "", unchecked: [], matched: [],
      missed: [], unwanted: [], fixes: [], outdated: true,
    } : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByLabelText("Select image #1"));
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  await waitFor(() => expect(fetch.mock.calls.some(([url, init]) =>
    String(url).includes("/llm/pending/") && (init as RequestInit | undefined)?.method === "POST")).toBe(true));
});

it("shows a check running elsewhere on the image's Check button, and takes no click", async () => {
  const fetch = mount(url => url.includes("/llm/pending/") ? { pending: true }
    : url.includes("/feedback/") ? {
      image_id: "first", model: "m", secs: 1, at: 1, summary: "", unchecked: [], matched: [],
      missed: [], unwanted: [], fixes: [], outdated: true,
    } : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  const check = await screen.findByRole("button", { name: "Checking…" });
  expect(check).toBeDisabled();
  fireEvent.click(check);
  expect(fetch.mock.calls.some(([url, init]) =>
    String(url).includes("/llm/feedback/") && (init as RequestInit | undefined)?.method === "POST")).toBe(false);
});

it("offers to check again when the picked image's check failed", async () => {
  mount(url => url.includes("/llm/pending/") ? { pending: false, failed: "The check failed" }
    : url.includes("/feedback/") ? {
      image_id: "first", model: "m", secs: 1, at: 1, summary: "", unchecked: [], matched: [],
      missed: [], unwanted: [], fixes: [], outdated: true,
    } : undefined, true);
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByLabelText("Select image #1"));
  judge(1);
  fireEvent.click(screen.getByRole("button", { name: "Comment now" }));
  const line = (await screen.findByText(/^Check failed for #1/)).closest("p")!;
  expect(within(line).getByRole("button", { name: "Check again" })).toBeInTheDocument();
});

it("keeps the seed a click away and fills an empty negative with the usual one on asking", async () => {
  mount(url => url.includes("/generate/usual") ? {
    prefix: null, negative: { preset: { id: "n1", text: "blurry" }, text: "grainy" },
  } : undefined);
  const quick = screen.getByRole("group", { name: "Quick settings" });
  const seed = within(quick).getByRole("button", { name: "Seed" });
  expect(seed).toHaveTextContent("Random");
  fireEvent.click(seed);
  const drop = within(screen.getByRole("dialog", { name: "Seed" }));
  fireEvent.click(drop.getByRole("button", { name: "Fixed" }));
  expect(seed).toHaveTextContent(/\d{3}/);
  fireEvent.click(drop.getByRole("button", { name: "Random" }));
  expect(seed).toHaveTextContent("Random");
  // Escape shuts it, and the cell has the focus again.
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Seed" })).toBeNull();
  expect(seed).toHaveFocus();
  // Said, not filled: the tile reads Not set until the user asks.
  const negative = screen.getByRole("button", { name: /^Negative/ });
  expect(negative).toHaveTextContent("Not set");
  fireEvent.click(negative);
  fireEvent.click(await screen.findByRole("button", { name: "Use your usual" }));
  expect(negative).toHaveTextContent("blurry, grainy");
  expect(screen.queryByRole("button", { name: "Use your usual" })).toBeNull();
});

it("greets an empty conversation until its first message is sent", async () => {
  mount();
  expect(screen.getByText("Describe the image you want to make.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A sunset" } });
  fireEvent.click(screen.getByLabelText("Send"));
  await waitFor(() => expect(screen.queryByText("Describe the image you want to make.")).toBeNull());
  expect(await screen.findByText("Apply changes")).toBeInTheDocument();
  expect(screen.queryByText("Describe a change to your current prompt.")).toBeNull();
});

it("deletes a conversation, keeping the others", async () => {
  vi.stubGlobal("confirm", () => true);
  mount();
  sendAs("A sunset");
  await screen.findByText("Apply changes");
  fireEvent.click(screen.getAllByRole("button", { name: "New conversation" })[0]);
  sendAs("A lighthouse");
  await waitFor(() => expect(screen.getAllByText("Apply changes")).toHaveLength(1));
  await waitFor(() => expect(readThreads(DEFAULT_FORM)).toHaveLength(2));
  // The shown one's row in the list: its menu.
  fireEvent.click(screen.getAllByRole("button", { name: /^Options for / })[0]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  // The one shown goes; the next most recent opens.
  await waitFor(() => expect(screen.queryByText("A lighthouse")).toBeNull());
  expect(screen.getByText("A sunset")).toBeInTheDocument();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)).toHaveLength(1));
  expect(readThreads(DEFAULT_FORM)[0].turns[0].message).toBe("A sunset");
});

it("says so when asked to use an image the conversation doesn't have", () => {
  mount();
  sendAs("use #3");
  expect(screen.getByRole("alert")).toHaveTextContent("That image isn’t in this conversation.");
  expect(screen.getByLabelText("Message")).toHaveValue("use #3");
});

it("switches between drafts, and tells the model what was turned down or held by a lock", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Weather", draft: DEFAULT_FORM, text: "", locks: ["tag:sky"], turns: [],
  }]));
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined
    : /again/.test(body.text ?? "") ? said("Fine.")
    : { variants: [
      { reply: "One way.", changes: [{ before: "", after: "rain" }, { before: "", after: "fog" }, { before: "", after: "sky" }], characters: [] },
      { reply: "Another way.", changes: [{ before: "", after: "snow" }], characters: [] },
    ] }, false, { ...DEFAULT_FORM, prompt: "sky" });
  sendAs("Change the weather");
  await screen.findByText("One way.");
  fireEvent.click(screen.getByRole("button", { name: "Option 2" }));
  expect(screen.getByText("Another way.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "+ snow" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Option 1" }));
  expect(screen.queryByRole("button", { name: "+ snow" })).toBeNull();
  // Untick fog; sky is locked.
  fireEvent.click(screen.getByRole("button", { name: "+ fog" }));
  expect(screen.getByRole("button", { name: "+ fog" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "Locked · + sky" })).toBeDisabled();
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("rain");
  expect(screen.getByRole("status")).not.toHaveTextContent("fog");
  sendAs("Try again");
  await screen.findByText("Fine.");
  const asked = fetch.mock.calls.filter(([url]) => url.endsWith("/edit"));
  const body = JSON.parse(String(asked[asked.length - 1][1]?.body));
  expect(body.conversation).toContain("User applied: Prompt +rain");
  expect(body.conversation).toContain("User turned down (leave out, and don't suggest again unless they ask): Prompt +fog");
  expect(body.conversation).toContain("Held by a lock: Prompt +sky");
});

it("numbers images once and keeps the gaps: a hidden one or a batch gone moves none of the rest", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Numbers", draft: DEFAULT_FORM, text: "", locks: [],
    // #1 was in a batch since deleted.
    numbers: { gone: 1 },
    turns: [
      { message: "", reply: "", batch: { id: 26, created: 100, recipe: DEFAULT_FORM } },
      { message: "", reply: "", batch: { id: 27, created: 123, recipe: DEFAULT_FORM } },
    ],
  }]));
  const outputs = [
    { image_id: "hidden", in_library: true, hidden: true, width: 768, height: 1152, thumb_url: "/thumb/hidden" },
    ...batch.requests[0].outputs,
  ];
  mount(url => url.endsWith("/batches/26") ? new Response("", { status: 404 })
    : url.endsWith("/batches/27") ? { ...batch, requests: [{ ...batch.requests[0], outputs }] } : undefined);
  expect(await screen.findByLabelText("Select image #3")).toBeInTheDocument();
  expect(screen.getByLabelText("Select image #4")).toBeInTheDocument();
  expect(screen.queryByLabelText("Select image #1")).toBeNull();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].numbers).toEqual({ gone: 1, hidden: 2, first: 3, second: 4 }));
  sendAs("use #4");
  expect(screen.getByText("Using the prompt, settings and seed of #4")).toBeInTheDocument();
});

it("numbers a batch that loads late before the ones after it", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Order", draft: DEFAULT_FORM, text: "", locks: [],
    turns: [
      { message: "", reply: "", batch: { id: 26, created: 100, recipe: DEFAULT_FORM } },
      { message: "", reply: "", batch: { id: 27, created: 123, recipe: DEFAULT_FORM } },
    ],
  }]));
  let release!: () => void;
  const late = new Promise<void>(resolve => { release = resolve; });
  const early = { ...batch, _id: 26, created_at: 100, requests: [{ ...batch.requests[0], outputs: batch.requests[0].outputs.map(o => ({
    ...o, image_id: "early-" + o.image_id,
  })) }] };
  const fetch = mount(async url => {
    if (!url.endsWith("/batches/26")) return undefined;
    await late;
    return early;
  });
  // The later batch has loaded, but waits for its numbers.
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith("/batches/27"))).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(screen.getByText("Test batch")).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Select image #/)).toBeNull();
  release();
  expect(await screen.findByLabelText("Select image #1")).toBeInTheDocument();
  expect(screen.getByLabelText("Select image #4")).toBeInTheDocument();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].numbers).toEqual({
    "early-first": 1, "early-second": 2, first: 3, second: 4,
  }));
});

it("loads only the batches of the latest turns, the rest on asking or for a jump", async () => {
  const early = { ...batch, _id: 26, created_at: 100, requests: [{ ...batch.requests[0], outputs: batch.requests[0].outputs.map(o => ({
    ...o, image_id: "early-" + o.image_id,
  })) }] };
  const chat = Array.from({ length: 45 }, (_, i) => ({ message: `Message ${i}`, reply: `Reply ${i}` }));
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Long", draft: DEFAULT_FORM, text: "", locks: [],
    numbers: { "early-first": 1, "early-second": 2 },
    turns: [
      { message: "", reply: "", batch: { id: 26, created: 100, recipe: DEFAULT_FORM, outputs: ["early-first", "early-second"] } },
      ...chat,
      { message: "", reply: "", batch: { id: 27, created: 123, recipe: DEFAULT_FORM } },
    ],
  }]));
  const fetch = mount(url => url.endsWith("/batches/26") ? early : undefined);
  const asked = (id: number) => fetch.mock.calls.some(([url]) => url.endsWith(`/batches/${id}`));
  expect(await screen.findByLabelText("Select image #3")).toBeInTheDocument();
  expect(asked(26)).toBe(false);
  expect(screen.queryByText("Message 0")).toBeNull();
  // The newest batch, settled, keeps its outputs on its turn.
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0]?.batch?.outputs).toEqual(["first", "second"]));
  // A jump to an output not loaded loads its batch, then takes it.
  sendAs("use #2");
  expect(await screen.findByText("Using the prompt, settings and seed of #2")).toBeInTheDocument();
  expect(asked(26)).toBe(true);
  expect(screen.getByText("Active image #2")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show earlier" }));
  expect(screen.getByText("Message 0")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Show earlier" })).toBeNull();
});

/** A reply held until `release`, rejecting as fetch does when its request
 * is aborted. */
function held(init?: RequestInit) {
  let release = (_: unknown) => {};
  const reply = new Promise((resolve, reject) => {
    release = resolve;
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
  return { reply, release: (x: unknown) => release(x) };
}

it("holds an open proposal still while a message refining it is on its way", async () => {
  let refining: ReturnType<typeof held> | undefined;
  mount((url, body, init) => !url.endsWith("/edit") ? undefined
    : /blush/.test(body.text ?? "") ? (refining = held(init)).reply
    : said("Rain could suit it.", [{ before: "", after: "rain" }, { before: "", after: "smile" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  sendAs("Make her blush instead of smiling");
  await screen.findByLabelText("Waiting for the reply");
  inOrder("Anything else?", "Rain could suit it.", "Make her blush instead of smiling");
  expect(screen.getByText("Apply changes")).toBeDisabled();
  expect(screen.getByText("Dismiss")).toBeDisabled();
  expect(screen.getByRole("button", { name: "+ smile" })).toBeDisabled();
  refining!.release(said("Blushing, and still raining.", [{ before: "", after: "rain" }, { before: "", after: "blush" }]));
  expect(await screen.findByText("Blushing, and still raining.")).toBeInTheDocument();
  expect(screen.getByText("Apply changes")).toBeEnabled();
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("blush");
});

it("opens the refined proposal again when its message is taken back", async () => {
  mount((url, body) => !url.endsWith("/edit") ? undefined
    : /blush/.test(body.text ?? "") ? said("Blushing.", [{ before: "", after: "blush" }])
    : said("Rain could suit it.", [{ before: "", after: "rain" }, { before: "", after: "smile" }]));
  sendAs("A sunset");
  fireEvent.click(await screen.findByText("Apply changes"));
  sendAs("Anything else?");
  await screen.findByText("Rain could suit it.");
  sendAs("Make her blush");
  await screen.findByText("Blushing.");
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(screen.getByLabelText("Message")).toHaveValue("Make her blush");
  expect(screen.queryByText("Blushing.")).toBeNull();
  expect(screen.queryByText(/refined/)).toBeNull();
  expect(screen.getByRole("button", { name: "+ smile" })).toBeEnabled();
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("rain, smile");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  const turns = readThreads(DEFAULT_FORM)[0].turns;
  expect(turns[turns.length - 1]).toMatchObject({ message: "Anything else?", recipe: true });
  expect(turns[turns.length - 1].revised).toBeUndefined();
});

it("stops an answer on its way and gives the message back", async () => {
  mount((url, _body, init) => url.endsWith("/write") ? held(init).reply : undefined);
  sendAs("a cat on a roof");
  await screen.findByLabelText("Waiting for the reply");
  expect(screen.queryByLabelText("Send")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(screen.getByLabelText("Message")).toHaveValue("a cat on a roof"));
  expect(screen.queryByLabelText("Waiting for the reply")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("Send")).toBeEnabled();
});

it("gives up on an answer past the deadline, the message kept", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mount((url, _body, init) => url.endsWith("/write") ? held(init).reply : undefined);
    sendAs("a cat on a roof");
    await screen.findByLabelText("Waiting for the reply");
    act(() => { vi.advanceTimersByTime(TURN_DEADLINE); });
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer after 5 minutes");
    expect(screen.getByLabelText("Message")).toHaveValue("a cat on a roof");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a sent message through a reload, offering it again", async () => {
  mount((url, _body, init) => url.endsWith("/write") ? held(init).reply : undefined);
  sendAs("a cat on a roof");
  await screen.findByLabelText("Waiting for the reply");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(readThreads(DEFAULT_FORM)[0].sending).toEqual({ message: "a cat on a roof" });
  cleanup();
  // As a reload finds it: nothing on its way.
  const fetch = mount(url => url.endsWith("/write") ? { variants: [{
    reply: "A cat it is.", title: "Cat", terms: [], characters: [], dropped: [],
  }] } : undefined);
  const line = screen.getByRole("group", { name: "Interrupted message" });
  expect(screen.getByText("a cat on a roof")).toBeInTheDocument();
  fireEvent.click(within(line).getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Message")).toHaveValue("a cat on a roof");
  expect(screen.queryByRole("group", { name: "Interrupted message" })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/write"))).toBe(false);
});

it("keeps what is typed when an earlier message is edited", async () => {
  mount(url => url.endsWith("/write") ? { variants: [{ reply: "A cat it is.", title: "", terms: [], characters: [], dropped: [] }] } : undefined);
  sendAs("a cat on a roof");
  await screen.findByText("A cat it is.");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "my long new text" } });
  fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
  expect(screen.getByLabelText("Message")).toHaveValue("a cat on a roof\nmy long new text");
});

it("sends an interrupted message again on Retry", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{
    id: 1, name: "Cats", draft: DEFAULT_FORM, text: "draft", locks: [], turns: [], sending: { message: "a cat on a roof" },
  }]));
  const fetch = mount(url => url.endsWith("/write") ? { variants: [{
    reply: "A cat it is.", title: "Cat", terms: [], characters: [], dropped: [],
  }] } : undefined);
  fireEvent.click(within(screen.getByRole("group", { name: "Interrupted message" })).getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("A cat it is.")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Interrupted message" })).toBeNull();
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/write"))?.[1]?.body));
  expect(body.text).toBe("a cat on a roof");
  // The box is left as it was.
  expect(screen.getByLabelText("Message")).toHaveValue("draft");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(readThreads(DEFAULT_FORM)[0].sending).toBeUndefined();
});

it("keeps a proposal through a prefix and a negative preset set under it, waiting or shown", async () => {
  let writing: ReturnType<typeof held> | undefined;
  mount((url, _body, init) => url.includes("/generate/usual") ? {
    prefix: { preset: { id: "p1", text: "masterpiece" }, text: "" }, negative: { preset: { id: "n1", text: "blurry" }, text: "" },
  } : url.endsWith("/write") ? (writing = held(init)).reply : undefined);
  sendAs("A sunset");
  await waitFor(() => expect(writing).toBeDefined());
  // While the answer is on its way.
  fireEvent.click(screen.getByRole("button", { name: /^Negative/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Use your usual" }));
  writing!.release({ variants: [{ title: "Sunset", terms: [{ tag: "sky", status: "known" }], characters: [], dropped: [] }] });
  expect(await screen.findByText("Apply changes")).toBeEnabled();
  expect(screen.queryByText(/out of date/)).toBeNull();
  fireEvent.click(screen.getByText("Apply changes"));
  // The negative the user set meanwhile stays.
  expect(screen.queryByRole("button", { name: "Use your usual" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Prompt/ }));
  expect(screen.getByRole("status")).toHaveTextContent("sky");
});

it("holds back only the changes the draft no longer fits, and doesn't tell the model they were turned down", async () => {
  let setDraft!: SetDraft;
  const fetch = mount(url => url.endsWith("/edit") ? { variants: [{
    changes: [{ before: "sky", after: "clouds" }, { before: "", after: "birds" }], characters: [],
  }] } : undefined, false, { ...DEFAULT_FORM, prompt: "sky, hill" }, set => { setDraft = set; });
  sendAs("more clouds");
  await screen.findByText("Apply changes");
  act(() => setDraft(f => ({ ...f, prompt: "hill, hat" })));
  const gone = screen.getByRole("button", { name: /sky → clouds/ });
  expect(gone).toBeDisabled();
  expect(screen.getByRole("button", { name: "+ birds" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getByRole("status")).toHaveTextContent("hill, hat, birds");
  sendAs("and now?");
  await waitFor(() => expect(fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))).toHaveLength(2));
  const { conversation } = JSON.parse(String(fetch.mock.calls.filter(([url]) => url.endsWith("/edit"))[1][1]?.body));
  expect(conversation).toContain("User applied: Prompt +birds");
  expect(conversation).not.toContain("turned down");
});

it("takes one of two characters for the last free slot, and records only that one", async () => {
  const cast = Array.from({ length: 7 }, (_, i) => `c${i}`);
  mount(url => url.endsWith("/edit") ? { variants: [{ reply: "Two more.", changes: [], characters: [...cast, "jean", "lisa"] }] } : undefined,
    false, { ...DEFAULT_FORM, prompt: "sky", characters: cast });
  sendAs("add two");
  await screen.findByText("Two more.");
  expect(screen.getByRole("button", { name: /jean/i })).toBeEnabled();
  expect(screen.getByRole("button", { name: /lisa/i })).toBeDisabled();
  fireEvent.click(screen.getByText("Apply changes"));
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  const [t] = readThreads(DEFAULT_FORM);
  expect(t.draft.characters).toEqual([...cast, "jean"]);
  expect(t.turns[0].changes?.map(c => c.after)).toEqual(["jean"]);
});

it("calls a proposal out of date once none of it fits", async () => {
  let setDraft!: SetDraft;
  mount(undefined, false, { ...DEFAULT_FORM, prompt: "sky" }, set => { setDraft = set; });
  sendAs("more clouds");
  expect(await screen.findByText("Apply changes")).toBeEnabled();
  act(() => setDraft(f => ({ ...f, prompt: "hill" })));
  expect(screen.getByText("Apply changes")).toBeDisabled();
  expect(screen.getByText(/out of date/)).toBeInTheDocument();
});

it("reads a library image into the thread it was asked in, holding the rest meanwhile", async () => {
  let reading: ReturnType<typeof held> | undefined;
  const remix = {
    image_id: "L1:best.png", source: "comfyui", workflow: null, seed: 7, batch: null,
    prompt: "lighthouse, dusk", prompt_from: "image", negative: "", characters: [], width: 832, height: 1216,
    sampling: { steps: 30 }, checkpoint: "b.safetensors", loras: [],
  };
  mount((url, _body, init) => url.endsWith("/write") ? { variants: [{
    reply: "Here is your best one.", title: "", terms: [], characters: [], dropped: [], images: ["L1:best.png"],
  }] } : url.includes("/remix") ? (reading = held(init)).reply
    : url.endsWith("/generators") ? [{ _id: "builtin", kind: "builtin", name: "Built-in", ready: true, slots: {} }]
    : url.includes("thumb-url") ? { thumb_url: "/t/best.png" } : undefined);
  sendAs("fetch one of my best images");
  await screen.findByText("Here is your best one.");
  fireEvent.click(screen.getByRole("button", { name: "Use library image 1" }));
  take(TAKE_PARTS);
  await waitFor(() => expect(reading).toBeDefined());
  for (const b of screen.getAllByRole("button", { name: "New conversation" })) expect(b).toBeDisabled();
  reading!.release(remix);
  expect(await screen.findByText("Using the prompt, settings and seed of this image")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("lighthouse, dusk");
  expect(screen.getAllByRole("button", { name: "New conversation" })[0]).toBeEnabled();
});

it("sends the user's full list on a follow-up and keeps edit diagnostics out of the model history", async () => {
  const fetch = mount((url, body) => !url.endsWith("/edit") ? undefined : { variants: [{
    reply: "A hat would work.", characters: [], diagnostics: ["Diagnostic marker"],
    changes: body.text === "add the tags" ? [{ before: "", after: "hat" }] : [],
  }] }, false, { ...DEFAULT_FORM, prompt: "portrait" });
  sendAs("Let's add hat and scarf");
  // A debugging aid: behind a button.
  await screen.findByText("A hat would work.");
  expect(screen.queryByText("Diagnostic marker")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit diagnostics" }));
  expect(screen.getByText("Diagnostic marker")).toBeVisible();
  sendAs("add the tags");
  await screen.findByText("Apply changes");
  const requests = fetch.mock.calls.filter(([url]) => url.endsWith("/edit"));
  const { conversation } = JSON.parse(String(requests[1][1]?.body));
  expect(conversation).toContain("User: Let's add hat and scarf");
  expect(conversation).toContain("Assistant: A hat would work.");
  expect(conversation).not.toContain("Diagnostic marker");
  expect(screen.getAllByRole("button", { name: "Edit diagnostics" })).toHaveLength(2);
  fireEvent.click(screen.getByText("Apply changes"));
  expect(screen.getAllByRole("button", { name: "Edit diagnostics" })).toHaveLength(2);
});

/** A screen `width` wide, as the phone's media query sees it. */
function screenOf(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0), media: query,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  }));
}
const saved = (...threads: object[]) => localStorage.setItem(storageKey, JSON.stringify(threads.map((t, i) => ({
  id: i + 1, draft: DEFAULT_FORM, text: "", locks: [], last: 100 - i, turns: [{ message: `Said ${i}`, reply: "Yes" }], ...t,
}))));

it("lists the conversations on a phone in a sheet: latest first, the current one marked, one tap to open", async () => {
  screenOf(390);
  saved({ name: "Older", last: 1 }, { name: "Newer", last: 9 });
  mount();
  // The old entry's first is the one shown.
  fireEvent.click(screen.getByRole("button", { name: "Conversations: Older" }));
  const list = screen.getByRole("dialog", { name: "Conversations" });
  expect(within(list).getAllByRole("button").map(b => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
    "New conversation", "Close conversations", "Newer", "Options for Newer", "Older", "Options for Older",
  ]);
  expect(within(list).getByRole("button", { name: "Older" })).toHaveAttribute("aria-current", "true");
  // Its menu renames in place, the list still up.
  fireEvent.click(within(list).getByRole("button", { name: "Options for Newer" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
  fireEvent.change(within(list).getByLabelText("Conversation name"), { target: { value: "Harbour" } });
  fireEvent.keyDown(within(list).getByLabelText("Conversation name"), { key: "Enter" });
  fireEvent.click(await within(list).findByRole("button", { name: "Harbour" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByText("Said 1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Conversations: Harbour" }));
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("folds the list beside the chat away, and remembers it", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Hide conversations" }));
  expect(screen.queryByRole("complementary", { name: "Conversation list" })).toBeNull();
  expect(screen.getByRole("button", { name: "New conversation" })).toBeInTheDocument();
  cleanup();
  mount();
  expect(screen.queryByRole("complementary", { name: "Conversation list" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show conversations" }));
  expect(screen.getByRole("complementary", { name: "Conversation list" })).toBeInTheDocument();
});

it("opens the list over the page where it has no room beside the chat", () => {
  saved({ name: "Older" }, { name: "Newer" });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Conversations" }));
  const list = screen.getByRole("dialog", { name: "Conversations" });
  fireEvent.click(within(list).getByRole("button", { name: "Newer" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Rename conversation" }).parentElement).toHaveTextContent("Newer");
});

it("shows a run of another device's private turns as one row, and leaves them out of the model's history", async () => {
  const place = (id: number) => ({ id, message: "", reply: "", private: true, elsewhere: true });
  saved({ name: "Shared", turns: [{ id: 1, message: "Before", reply: "Yes" }, place(2), place(3), { id: 4, message: "Between", reply: "Yes" }, place(5)] });
  const fetch = mount();
  expect(screen.getByText("2 private turns")).toBeInTheDocument();
  expect(screen.getByText("Private turn")).toBeInTheDocument();
  sendAs("A sunset");
  await screen.findByText("Apply changes");
  const asked = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/write"))?.[1]?.body));
  expect(asked.conversation).toContain("Between");
  expect(asked.conversation).not.toMatch(/private/i);
});

it("offers the recipe another device left, and what to do with a conversation deleted there", async () => {
  const server = conversationServer();
  const at = (key: string) => `/api/v1/llm/conversations/${key}`;
  const post = (key: string, rev: number, parts: object) => server.handle(at(key), { method: "POST", body: JSON.stringify({ rev, last: 1, by: "other", parts }) });
  saved({ name: "Shared", key: "shared-key" }, { name: "Mine", key: "mine-key" });
  mount((url, _body, init) => server.handle(url, init));
  await waitFor(() => expect(server.rows.get("shared-key")?.rev).toBeGreaterThan(0));
  fireEvent.keyDown(document.body, { key: "Shift" });
  const desk = server.rows.get("shared-key")!.parts.get("desk")!.data as { draft: object };
  post("shared-key", server.rows.get("shared-key")!.rev, { desk: { ...desk, draft: { ...desk.draft, prompt: "from the phone" } } });
  fireEvent(window, new Event("visibilitychange"));
  const use = await screen.findByRole("button", { name: "Use it" }, { timeout: 7000 });
  fireEvent.click(use);
  expect(screen.getByText("from the phone")).toBeInTheDocument();
  // Something typed is only here: the conversation stays until the user says.
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Half a thought" } });
  server.handle(at("shared-key"), { method: "DELETE" });
  expect(await screen.findByText("Deleted on another device", {}, { timeout: 7000 })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Delete here" }));
  await waitFor(() => expect(screen.getByText("Said 1")).toBeInTheDocument());
}, 20_000);

it.each([true, false])("settles the proposal a message was sent over, not one another device opened since (answer proposing: %s)", async proposing => {
  const server = conversationServer();
  const key = `shared-key-${proposing}`;
  const at = `/api/v1/llm/conversations/${key}`;
  const post = (parts: object) => server.handle(at, { method: "POST", body: JSON.stringify({ rev: server.rows.get(key)!.rev, last: 1, by: "other", parts }) });
  localStorage.setItem(storageKey, JSON.stringify([{ id: 1, key, name: "Shared", draft: { ...DEFAULT_FORM, prompt: "sky" }, text: "", locks: [], turns: [] }]));
  let second: ReturnType<typeof held> | undefined;
  mount((url, body, init) => server.handle(url, init) ?? (!url.endsWith("/edit") ? undefined
    : /denser/.test(body.text ?? "") ? (second = held(init)).reply
    : said("Rain could suit it.", [{ before: "", after: "rain" }])), false, { ...DEFAULT_FORM, prompt: "sky" });
  sendAs("what about weather");
  await screen.findByText("Apply changes");
  await waitFor(() => expect([...server.rows.get(key)!.parts.keys()].some(k => k.startsWith("turn:"))).toBe(true), { timeout: 4000 });
  const parts = server.rows.get(key)!.parts;
  const [id, first] = [...parts].find(([k]) => k.startsWith("turn:"))!;
  const { open, ...turn } = first.data as { open: { options: object[] }; order: number };
  sendAs("make it denser");
  await waitFor(() => expect(second).toBeDefined());
  post({
    [id]: { ...turn, reply: "Rain could suit it.", changes: [{ field: "Prompt", before: "", after: "rain" }], recipe: true },
    "turn:777": { order: turn.order + 1, message: "snow then", reply: "", open: { ...open, options: [{ ...open.options[0], reply: "Snow it is.", changes: [{ field: "Prompt", before: "", after: "snow" }] }] } },
  });
  await screen.findByText("snow then", {}, { timeout: 7000 });
  await act(async () => { second!.release(said("Fog, then.", proposing ? [{ before: "", after: "fog" }] : [])); });
  await screen.findByText("Fog, then.");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  const [t] = readThreads(DEFAULT_FORM);
  expect(t.turns[0]).toMatchObject({ message: "what about weather", recipe: true });
  expect(t.turns[0].dismissed ?? t.turns[0].revised).toBeUndefined();
  const snow = t.turns.find(x => x.message === "snow then")!;
  expect(snow.changes).toBeUndefined();
  const waiting = proposing ? snow.open : t.pending;
  expect(waiting?.options[0].reply).toBe("Snow it is.");
  if (proposing) expect(t.pending?.options[0].reply).toBe("Fog, then.");
  else expect(t.pending?.turn).toBe(777);
  // What it sends as it closes lands before the next page opens.
  cleanup();
  await new Promise(done => setTimeout(done, 100));
}, 20_000);

it("tells the model a suggestion is open only where it is in what is sent", async () => {
  const change = (after: string) => ({ options: [{ reply: "", title: "", changes: [{ field: "Prompt", before: "", after }], dropped: [], images: [], calls: [] }], base: { ...DEFAULT_FORM, prompt: "sky" }, option: 0, skipped: [] });
  // A private turn another device added after it is left out of the history.
  localStorage.setItem(storageKey, JSON.stringify([{ id: 1, name: "Shared", draft: { ...DEFAULT_FORM, prompt: "sky" }, text: "", locks: [],
    turns: [{ id: 5, order: 1, message: "weather", reply: "" }, { id: 6, order: 2, message: "", reply: "", private: true, elsewhere: true }], pending: { ...change("rain"), turn: 5 } }]));
  const fetch = mount(undefined, false, { ...DEFAULT_FORM, prompt: "sky" });
  sendAs("denser");
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith("/edit"))).toBe(true));
  expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/edit"))![1]!.body)).open_suggestion)
    .toEqual({ on: [{ field: "Prompt", before: "", after: "rain" }], off: [], draft: { current: "sky", tags: ["sky"], negative: "", negative_tags: [], characters: [] } });
});

it("sends the changes alone of an open suggestion made with an image attached", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: 1, name: "First", draft: { ...DEFAULT_FORM, prompt: "sky" }, text: "", locks: [],
    turns: [{ id: 5, message: "SAID WITH IT", reply: "", reference: "L1:x.png" }],
    pending: { ...openRain(5), options: [{ ...openRain(5).options[0], reply: "SEEN IN IT" }] } }]));
  const fetch = mount(undefined, false, { ...DEFAULT_FORM, prompt: "sky" });
  sendAs("not rain");
  const sent = () => fetch.mock.calls.filter(([url]) => url.endsWith("/edit"));
  await waitFor(() => expect(sent()).toHaveLength(1));
  const raw = String(sent()[0][1]!.body);
  expect(JSON.parse(raw).open_suggestion.on).toEqual([{ field: "Prompt", before: "", after: "rain" }]);
  // Neither what was said with it nor its reply.
  expect(raw).not.toMatch(/SAID WITH IT|SEEN IN IT/);
});

it("keeps the keyboard in the phone's sheet and its row menus, and gives the focus back", async () => {
  screenOf(390);
  saved({ name: "Harbour" }, { name: "Rooftop" });
  mount(undefined, false, undefined, undefined, true);
  const opener = screen.getByRole("button", { name: "Conversations: Harbour" });
  opener.focus();
  fireEvent.click(opener);
  const list = screen.getByRole("dialog", { name: "Conversations" });
  const at = () => document.activeElement as HTMLElement;
  const key = (k: string, more = {}) => fireEvent.keyDown(at(), { key: k, ...more });
  const first = within(list).getByRole("button", { name: "New conversation" });
  const last = within(list).getByRole("button", { name: "Options for Rooftop" });
  key("Tab", { shiftKey: true });
  expect(last).toHaveFocus();
  key("Tab");
  expect(first).toHaveFocus();
  // What had the focus is gone: Tab comes back in, not to the chat behind.
  at().blur();
  key("Tab");
  expect(first).toHaveFocus();
  // The row's menu, with the keys.
  last.focus();
  fireEvent.click(last);
  expect(screen.getByRole("menuitem", { name: "Rename" })).toHaveFocus();
  key("ArrowDown");
  expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
  key("Escape");
  expect(last).toHaveFocus();
  expect(list).toBeInTheDocument();
  // Renamed or not, back on the row's button.
  for (const [k, name] of [["Escape", "Rooftop"], ["Enter", "Attic"]]) {
    fireEvent.click(within(list).getByRole("button", { name: "Options for Rooftop" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(at(), { target: { value: "Attic" } });
    key(k);
    expect(within(list).getByRole("button", { name: `Options for ${name}` })).toHaveFocus();
  }
  // A confirm over it closes alone.
  fireEvent.click(within(list).getByRole("button", { name: "Options for Attic" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  await screen.findByRole("dialog", { name: /Delete "Attic"/ });
  key("Escape");
  expect(screen.queryByRole("dialog", { name: /Delete/ })).toBeNull();
  expect(within(list).getByRole("button", { name: "Options for Attic" })).toHaveFocus();
  key("Escape");
  expect(list).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it("keeps a slow experiment Start with the original conversation and preserves a newer message", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  saved({ name: "Original", draft, text: "More fog", turns: [{ id: 7, message: "First", reply: "Yes" }] },
    { name: "Other", draft, text: "Other draft" });
  let finish!: (run: object) => void;
  const pending = new Promise<object>(resolve => { finish = resolve; });
  const fetch = mount(url => {
    if (url.endsWith("/runs/plan")) return { kind: "experiment", available: true, why: "", vision: "ok" };
    if (url.endsWith("/runs")) return pending;
    if (url.endsWith("/runs/run-00001")) return new Response(null, { status: 404 });
  }, false, draft);
  fireEvent.click(screen.getByRole("button", { name: /^Experiment$/ }));
  const start = screen.getByRole("button", { name: "Run up to 8 images" });
  await waitFor(() => expect(start).not.toHaveAttribute("aria-disabled", "true"));
  fireEvent.click(start);
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith("/runs"))).toBe(true));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Edited while waiting" } });
  fireEvent.click(screen.getByRole("button", { name: /^Other$/ }));
  await act(async () => finish({ id: "run-00001", created_at: 2 }));
  expect(screen.getByLabelText("Message")).toHaveValue("Other draft");
  await waitFor(() => expect(readThreads(draft).find(t => t.name === "Original")?.runs).toEqual([{ id: "run-00001", after: 7, at: 2000 }]));
  expect(readThreads(draft).find(t => t.name === "Original")?.text).toBe("Edited while waiting");
});

it("never plans an experiment from a private selected output with Private off", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  saved({ name: "Original", draft, text: "More fog", active: "first", turns: [
    { id: 7, message: "", reply: "", batch: { id: 27, created: 123, recipe: draft, private: true } },
  ] });
  const fetch = mount(undefined, false, draft);
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByRole("button", { name: /^Experiment$/ }));
  const panel = screen.getByRole("dialog", { name: "Experiment" });
  expect(within(panel).getByRole("button", { name: "Run up to 8 images" })).toHaveAttribute("aria-disabled", "true");
  expect(within(panel).getByRole("group", { name: "From" })).toHaveTextContent("#1");
  await act(async () => {});
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/runs/plan"))).toBe(false);
});

it("never plans an experiment from an image built from a private one", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  const turns = [
    { id: 6, message: "", reply: "", batch: { id: 26, created: 122, outputs: ["older"], private: true } },
    { id: 7, message: "", reply: "", batch: { id: 27, created: 123, outputs: ["first", "second"], source: "older" } },
  ];
  saved({ name: "Original", draft, text: "More fog", active: "first", turns: turns.map(t => ({ ...t, batch: { ...t.batch, recipe: draft } })) });
  const fetch = mount(url => url.endsWith("/batches/26") ? new Response(null, { status: 404 }) : undefined, false, draft);
  await screen.findByText(/^Active image #/);
  fireEvent.click(screen.getByRole("button", { name: /^Experiment$/ }));
  const panel = screen.getByRole("dialog", { name: "Experiment" });
  expect(within(panel).getByRole("group", { name: "From" })).toHaveTextContent("#");
  expect(within(panel).getByRole("button", { name: "Run up to 8 images" })).toHaveAttribute("aria-disabled", "true");
  await act(async () => {});
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/runs/plan"))).toBe(false);
});

it("doesn't offer an image a private turn made for an experiment to match", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  const recipe = { ...draft, prompt: "lamp" };
  saved({ name: "Original", draft, text: "More fog", turns: [
    { id: 6, message: "", reply: "", batch: { id: 26, created: 122, outputs: ["secret"], private: true, recipe } },
    { id: 7, message: "Like these", reply: "Yes", attachments: [{ library: "secret" }, { library: "lib:open.png" }] },
  ] });
  mount(url => url.endsWith("/batches/26") ? new Response(null, { status: 404 }) : undefined, true, draft);
  fireEvent.click(screen.getByRole("button", { name: /^Experiment$/ }));
  const panel = screen.getByRole("dialog", { name: "Experiment" });
  expect(await within(panel).findAllByRole("button", { name: /^Match / })).toHaveLength(1);
});

it("says whether its recipe is private: what Manual goes on with is as private", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  const batchTurn = { id: 7, message: "", reply: "", batch: { id: 27, created: 123, recipe: draft, outputs: ["first", "second"], private: true } };
  // The draft is that image's recipe still, with no turn having taken it.
  saved({ name: "Original", draft, active: "first", turns: [batchTurn] });
  const heard = vi.fn();
  mount(undefined, false, draft, undefined, false, heard);
  await screen.findByText(/^Active image #/);
  await waitFor(() => expect(heard).toHaveBeenLastCalledWith(true));
  cleanup();
  localStorage.clear();
  saved({ name: "Original", draft, active: "first", turns: [{ ...batchTurn, batch: { ...batchTurn.batch, private: undefined } }] });
  heard.mockClear();
  mount(undefined, false, draft, undefined, false, heard);
  await screen.findByText(/^Active image #/);
  expect(heard).toHaveBeenLastCalledWith(false);
});

it("takes over a private draft as private, though its own conversation is clean", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  saved({ name: "Clean", draft: { ...DEFAULT_FORM, prompt: "sky" }, turns: [] });
  const heard = vi.fn();
  const fetch = mount(undefined, false, draft, undefined, false, heard, true);
  await waitFor(() => expect(heard).toHaveBeenLastCalledWith(true));
  expect(heard).not.toHaveBeenCalledWith(false);
  fireEvent.click(screen.getByRole("button", { name: /^Experiment$/ }));
  const panel = screen.getByRole("dialog", { name: "Experiment" });
  expect(within(panel).getByRole("button", { name: "Run up to 8 images" })).toHaveAttribute("aria-disabled", "true");
  await act(async () => {});
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/runs/plan"))).toBe(false);
});

it("leaves a clean conversation clean when it is opened from a private one", async () => {
  const draft = { ...DEFAULT_FORM, prompt: "fog" };
  saved({ name: "Kept here", draft, privateRecipe: true, turns: [] });
  const heard = vi.fn();
  mount(undefined, false, draft, undefined, false, heard, true);
  await waitFor(() => expect(heard).toHaveBeenLastCalledWith(true));
  fireEvent.click(screen.getAllByRole("button", { name: "New conversation" })[0]);
  await waitFor(() => expect(heard).toHaveBeenLastCalledWith(false));
  await act(async () => {});
  expect(heard).toHaveBeenLastCalledWith(false);
});

it("keeps the recipe of a library image another conversation made privately out of runs", async () => {
  const remix = {
    image_id: "L1:best.png", source: "comfyui", workflow: null, seed: 7, batch: { id: 27, generator_id: "gone", inputs: {} },
    prompt: "lighthouse, dusk", prompt_from: "image", negative: "", characters: [], width: 832, height: 1216,
    sampling: { steps: 30 }, checkpoint: "b.safetensors", loras: [],
  };
  saved({ name: "Here", draft: DEFAULT_FORM, turns: [{ id: 3, message: "", reply: "Your best one.", images: ["L1:best.png"] }] },
    { name: "Elsewhere", draft: DEFAULT_FORM, turns: [{ id: 7, message: "", reply: "", batch: { id: 27, created: 123, recipe: DEFAULT_FORM, private: true } }] });
  const heard = vi.fn();
  mount(url => url.includes("/remix") ? remix
    : url.endsWith("/generators") ? [{ _id: "builtin", kind: "builtin", name: "Built-in", ready: true, slots: {} }]
    : url.includes("thumb-url") ? { thumb_url: "/t/best.png" } : undefined, false, DEFAULT_FORM, undefined, false, heard);
  const use = await screen.findByRole("button", { name: "Use library image 1" });
  // The workflows are read by then.
  await act(() => new Promise(done => setTimeout(done, 50)));
  fireEvent.click(use);
  expect(heard).toHaveBeenLastCalledWith(false);
  take(TAKE_PARTS);
  expect(await screen.findByText("Using the prompt, settings and seed of this image")).toBeInTheDocument();
  await waitFor(() => expect(heard).toHaveBeenLastCalledWith(true));
});

const seedsOf = (of: string) => ({
  ...batch, _id: 28, created_at: 124, inputs: { seeds: { of, batch: 27 } },
  requests: [{ seed: 7, state: "done", ran: 9, outputs: ["third", "fourth"].map(image_id => ({
    image_id, in_library: true, width: 768, height: 1152, thumb_url: "/thumb/" + image_id,
  })) }],
});

it("queues more seeds of an output beside it, the draft and the active image left alone", async () => {
  const asked: unknown[] = [];
  mount((url, body) => {
    if (url.endsWith("/more-seeds")) { asked.push(body); return seedsOf("second"); }
    if (url.endsWith("/batches/28")) return seedsOf("second");
  });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A sunset" } });
  fireEvent.click(screen.getByLabelText("Send"));
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByLabelText("Select image #2"));
  // Written after a moment.
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].draft.prompt).toBe("sky"));
  const draft = readThreads(DEFAULT_FORM)[0].draft;
  fireEvent.click(screen.getByRole("button", { name: "More seeds" }));
  await screen.findByRole("group", { name: "Batch 28 images" });
  const strip = () => screen.getByRole("group", { name: "Batch 28 images" });
  expect(asked).toEqual([{ image_id: "second", count: 4, private: false, confirmed: false }]);
  // The original leads, then the new ones.
  expect(within(strip()).getAllByRole("button").map(b => b.getAttribute("aria-label")))
    .toEqual(["Select the original, #2", "Select image #3", "Select image #4"]);
  expect(screen.getByText("Active image #2")).toBeInTheDocument();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0].batch).toMatchObject({
    id: 28, recipe: { prompt: "sky", count: 4, seed: { mode: "random", value: null } }, outputs: ["third", "fourth"],
  }));
  const now = readThreads(DEFAULT_FORM)[0];
  expect(now.draft).toEqual(draft);
  expect(now.turns.slice(-1)[0].batch?.private).toBeUndefined();
  fireEvent.click(within(strip()).getByRole("button", { name: "Select the original, #2" }));
  expect(screen.getAllByAltText("Output #2")).toHaveLength(2);
  fireEvent.click(within(strip()).getByRole("button", { name: "Select image #4" }));
  expect(screen.getByText("Active image #4")).toBeInTheDocument();

  // Stepping on from the original by the panel shows where it went.
  fireEvent.click(within(strip()).getByRole("button", { name: "Select the original, #2" }));
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(screen.getByText("Active image #3")).toBeInTheDocument();
  expect(within(strip()).getByRole("button", { name: "Select image #3" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(strip()).getByRole("button", { name: "Select image #4" }));

  // Another count, from the arrow beside it.
  fireEvent.click(screen.getAllByRole("button", { name: "How many more seeds" }).slice(-1)[0]);
  fireEvent.click(screen.getByRole("menuitem", { name: "8 images" }));
  await waitFor(() => expect(asked[1]).toEqual({ image_id: "fourth", count: 8, private: false, confirmed: false }));
});

it("still follows the draft's own batch when more seeds land after it", async () => {
  let land = () => {};
  const landed = new Promise<void>(done => { land = done; });
  const next = { ...batch, _id: 29, created_at: 125, requests: [{ ...batch.requests[0], outputs: [{ ...batch.requests[0].outputs[0], image_id: "fifth" }] }] };
  let ready = false;
  mount(async url => {
    if (url.endsWith("/generate/status")) return { active: [], running: 0 };
    if (url.endsWith("/more-seeds")) { await landed; return seedsOf("first"); }
    if (url.endsWith("/batches/28")) return seedsOf("first");
    if (url.endsWith("/batches/29")) return ready ? next : { ...next, state: "running", requests: [{ ...next.requests[0], state: "running", outputs: [] }] };
  });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A sunset" } });
  fireEvent.click(screen.getByLabelText("Send"));
  fireEvent.click(await screen.findByText("Apply changes"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Active image #1");
  fireEvent.click(screen.getByRole("button", { name: "More seeds" }));
  enqueue.mockResolvedValueOnce(next as Batch);
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.some(t => t.batch?.id === 29)).toBe(true));
  land();
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].turns.slice(-1)[0].batch?.id).toBe(28));
  ready = true;
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].active).toBe("fifth"), { timeout: 8000 });
}, 12_000);

it("drops a look at what gets sent that is answered after the message changed", async () => {
  let answer = () => {};
  const held = new Promise<void>(done => { answer = done; });
  mount(async url => {
    if (!url.endsWith("/memory/preview")) return;
    await held;
    return { hosted: false, notes: [], examples: [], attach: [], observations: [] };
  });
  fireEvent.click(await screen.findByRole("button", { name: "Memory options" }));
  fireEvent.click(await screen.findByText("See what gets sent"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Another" } });
  await act(async () => { answer(); await held; await new Promise(r => setTimeout(r, 20)); });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "" } });
  expect(screen.queryByRole("dialog", { name: "Sent with your message" })).toBeNull();
});
