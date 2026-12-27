import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import { conversationServer } from "@/test/conversationServer";
import { DEFAULT_FORM, toQueueBody } from "../lib/generateForm";
import { readThreads } from "../lib/threadStore";
import { preloadCalibration } from "./Calibration";
import { Conversation, preloadConversation } from "./Conversation";

beforeAll(async () => { await preloadConversation(); await preloadCalibration(); });

const ID = "d".repeat(32), DATA = btoa("webp");
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

function Harness() {
  const [form, setForm] = useState(DEFAULT_FORM);
  return <Conversation visible form={form} setForm={setForm} switchDraft={setForm} board={[]} layers={() => null}
    blocked={null} queuePending={false} enqueue={vi.fn()} queueBody={f => toQueueBody(f, "builtin", [], undefined, undefined)} autoName="Demo" defaultPerRequest={1} />;
}
/** What the model was sent, and `state` for how the servers behave. */
function mount({ vision = true } = {}) {
  const server = conversationServer();
  const asked: { url: string; body: Record<string, unknown> }[] = [];
  const state: { refuse?: string; library?: { status?: number; quarantined?: boolean }; answer: () => Promise<Response> | Response } = {
    answer: () => Response.json({ variants: [{ title: "Lake", terms: [], characters: [], dropped: [], reply: "A calm lake." }] }),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision, model: "Test" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/images/prepare")) return state.refuse ? Response.json({ detail: state.refuse }, { status: 422 }) : Response.json({ id: ID, data: DATA });
    if (/\/llm\/(write|edit)$/.test(url)) {
      asked.push({ url, body: JSON.parse(String(init!.body)) });
      return state.answer();
    }
    if (/\/images\/lib%3Aa\.png$/.test(url)) return Response.json({ quarantined: state.library?.quarantined }, { status: state.library?.status ?? 200 });
    if (url.endsWith("/thumb-url")) return Response.json({ thumb_url: "/thumb/library" });
    if (url.endsWith("/thumb")) return new Response("thumb");
    if (url.endsWith("/llm/connection")) return Response.json({ profiles: [], active: "", current_model: "", providers: [] });
    return server.handle(url, init) ?? Response.json([]);
  }));
  const show = () => render(<MemoryRouter><QueryClientProvider client={client}><ToastProvider><Harness /></ToastProvider></QueryClientProvider></MemoryRouter>);
  show();
  return { server, asked, state, show };
}
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const file = new File(["png"], "holiday.png", { type: "image/png" });
const clip = (types: Record<string, string>, files: File[] = []) => ({ getData: (t: string) => types[t] ?? "", files, types: [...Object.keys(types), ...(files.length ? ["Files"] : [])] });
const paste = (files = [file], types = {}) => fireEvent.paste(box(), { clipboardData: clip(types, files) });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const send = () => fireEvent.click(screen.getByLabelText("Send"));
const log = () => screen.getByRole("region", { name: "Conversation history" });
const removable = () => screen.findByLabelText("Remove image");

it("shows a pasted image before it is sent, takes it off again, and sends it with its message", async () => {
  const { asked, server } = mount();
  type("Like this");
  paste();
  await removable();
  expect((await screen.findByAltText<HTMLImageElement>("Attached image")).src).toBe(`data:image/webp;base64,${DATA}`);
  fireEvent.click(screen.getByLabelText("Remove image"));
  expect(screen.queryByAltText("Attached image")).toBeNull();
  paste();
  await removable();
  send();
  expect(await within(log()).findByAltText("Attached image")).toBeInTheDocument();
  await within(log()).findByText("A calm lake.");
  expect(asked[0].body).toMatchObject({ text: "Like this", attachments: [{ picture: DATA }] });
  expect(asked[0].body.reference_id).toBeUndefined();
  expect(screen.queryByLabelText("Remove image")).toBeNull();
  await waitFor(() => expect(server.pictures.size).toBe(1), { timeout: 4000 });
  // The next message goes without it, but says there was one.
  type("Softer light");
  send();
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1].body.attachments).toBeUndefined();
  expect(asked[1].body.conversation).toContain("Like this (with an image attached");
});

it("keeps the image through a failed send, Retry and Edit", async () => {
  const { asked, state } = mount();
  const works = state.answer;
  state.answer = () => Response.json({ detail: "LLM: no" }, { status: 502 });
  type("Like this");
  paste();
  await removable();
  send();
  await waitFor(() => expect(box().value).toBe("Like this"));
  await removable();
  state.answer = works;
  send();
  await within(log()).findByText("A calm lake.");
  fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
  await waitFor(() => expect(asked).toHaveLength(3));
  expect(asked[2].body.attachments).toEqual([{ picture: DATA }]);
  fireEvent.click(await screen.findByLabelText("Edit message"));
  await removable();
  expect(box().value).toBe("Like this");
  expect(within(log()).queryByAltText("Attached image")).toBeNull();
});

it("keeps the image of a message a reload cut off", async () => {
  const { state, asked, show } = mount();
  state.answer = () => new Promise(() => { });
  type("Like this");
  paste();
  await removable();
  send();
  await waitFor(() => expect(asked).toHaveLength(1));
  cleanup();
  show();
  const line = () => screen.getByRole("group", { name: "Interrupted message" });
  expect(await within(log()).findByAltText("Attached image")).toBeInTheDocument();
  fireEvent.click(within(line()).getByRole("button", { name: "Edit" }));
  await removable();
  expect(box().value).toBe("Like this");
});

it("sends a private turn's image to the model alone", async () => {
  const { asked, server } = mount();
  fireEvent.click(screen.getByLabelText("Memory options"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
  paste();
  await removable();
  type("Between us");
  send();
  await within(log()).findByText("A calm lake.");
  expect(asked[0].body).toMatchObject({ private: true, attachments: [{ picture: DATA }] });
  await waitFor(() => expect(server.rows.size).toBe(1), { timeout: 4000 });
  expect(server.pictures.size).toBe(0);
  expect(JSON.stringify(vi.mocked(fetch).mock.calls.filter(([url]) => !/write$/.test(String(url))))).not.toContain(ID);
});

it("still shows what only this device has once a conversation deleted elsewhere is kept", async () => {
  const { server } = mount();
  type("Like this");
  paste();
  await removable();
  send();
  await within(log()).findByText("A calm lake.");
  await waitFor(() => expect(server.pictures.size).toBe(1), { timeout: 4000 });
  paste();
  await removable();
  const [key] = [...server.rows.keys()];
  server.handle(`/llm/conversations/${key}`, { method: "DELETE" });
  fireEvent.click(await screen.findByRole("button", { name: "Keep" }, { timeout: 8000 }));
  await waitFor(() => expect(screen.getAllByAltText("Attached image")).toHaveLength(2));
  expect(screen.queryByLabelText("Attached image unavailable")).toBeNull();
}, 15_000);

it("takes a library image dropped on the conversation as the library's", async () => {
  const { asked } = mount();
  const library = `${window.location.origin}/api/v1/images/${encodeURIComponent("lib:a.png")}/thumb?v=1`;
  const dataTransfer = clip({ "text/uri-list": library }, [file]);
  fireEvent.dragOver(log(), { dataTransfer });
  expect(screen.getByText("Drop images")).toBeInTheDocument();
  fireEvent.drop(log(), { dataTransfer });
  expect(screen.queryByText("Drop images")).toBeNull();
  await removable();
  type("Like this");
  send();
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0].body.attachments).toEqual([{ library: "lib:a.png" }]);
});

it("says a model can't see the image, and sends nothing until that is settled", async () => {
  const { asked } = mount({ vision: false });
  type("Like this");
  paste();
  await removable();
  expect(screen.getByText(/This model can’t see images/)).toBeInTheDocument();
  expect(screen.getByLabelText("Send")).toBeDisabled();
  fireEvent.keyDown(box(), { key: "Enter" });
  fireEvent.click(screen.getByLabelText("Remove image"));
  expect(asked).toHaveLength(0);
  expect(screen.getByLabelText("Send")).toBeEnabled();
});

it("says why a file can't be used and leaves what is typed alone; words paste as words", async () => {
  const { state } = mount();
  state.refuse = "That image is damaged and can’t be read.";
  type("Half a thought");
  fireEvent.change(screen.getByLabelText("Image file"), { target: { files: [file] } });
  expect(await screen.findByText(state.refuse)).toBeInTheDocument();
  expect(box().value).toBe("Half a thought");
  expect(screen.queryByLabelText("Remove image")).toBeNull();
  // Not taken over: the browser puts the words in.
  expect(paste([file], { "text/plain": "a cell" })).toBe(true);
  expect(paste()).toBe(false);
  await waitFor(() => expect(readThreads(DEFAULT_FORM)[0].text).toBe("Half a thought"));
});

it("says so when what is dropped is only a link", () => {
  mount();
  const dataTransfer = clip({ "text/uri-list": "https://example.com/a" });
  fireEvent.dragOver(log(), { dataTransfer });
  expect(screen.getByText("Drop images")).toBeInTheDocument();
  expect(fireEvent.drop(log(), { dataTransfer })).toBe(false);
  expect(screen.getByText(/only gave a link/)).toBeInTheDocument();
});

const GONE = "An attached image is no longer here. Remove it, or add it again.";
const dropLibrary = async () => {
  fireEvent.drop(log(), { dataTransfer: clip({ "text/uri-list": `${window.location.origin}/image/${encodeURIComponent("lib:a.png")}` }) });
  await removable();
};
/** What the server answers for a library image it can't show. */
const gone = () => Response.json({ detail: GONE }, { status: 422 });

it("says so when a library image is gone, on Send, Retry and an interrupted Retry, and keeps the message", async () => {
  const { asked, state, show } = mount();
  const works = state.answer;
  type("Like this");
  await dropLibrary();
  state.answer = gone;
  send();
  expect(await screen.findByText(GONE)).toBeInTheDocument();
  await waitFor(() => expect(box().value).toBe("Like this"));
  await removable();
  // Asked to say so, never to leave it out.
  expect(asked[0].body).toMatchObject({ attachments: [{ library: "lib:a.png" }] });
  state.answer = works;
  send();
  await within(log()).findByText("A calm lake.");
  state.answer = gone;
  fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
  expect(await screen.findByText(GONE)).toBeInTheDocument();
  expect(asked[2].body).toMatchObject({ attachments: [{ library: "lib:a.png" }] });
  // The answer it had stays.
  expect(within(log()).getByText("A calm lake.")).toBeInTheDocument();

  state.answer = () => new Promise(() => { });
  type("And this");
  await dropLibrary();
  send();
  await waitFor(() => expect(asked).toHaveLength(4));
  cleanup();
  show();
  state.answer = gone;
  const line = () => screen.getByRole("group", { name: "Interrupted message" });
  fireEvent.click(within(line()).getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(GONE)).toBeInTheDocument();
  expect(asked[4].body).toMatchObject({ text: "And this", attachments: [{ library: "lib:a.png" }] });
  expect(within(line()).getByRole("button", { name: "Edit" })).toBeInTheDocument();
});

it.each([["hidden", { status: 403 }], ["deleted", { status: 404 }], ["quarantined", { quarantined: true }]])(
  "never sends a %s library image with a private turn, and says so", async (_, library) => {
    const { asked, state } = mount();
    fireEvent.click(screen.getByLabelText("Memory options"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Use private turn" }));
    await dropLibrary();
    type("Between us");
    state.library = library;
    send();
    expect(await screen.findByText(GONE)).toBeInTheDocument();
    expect(asked).toHaveLength(0);
    state.library = undefined;
    await waitFor(() => expect(box().value).toBe("Between us"));
    send();
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].body).toMatchObject({ private: true, attachments: [{ picture: DATA }] });
    expect(asked[0].body.reference_id).toBeUndefined();
  });

it("takes several images at once, says what is too many, and sends those left", async () => {
  const { asked } = mount();
  let n = 0;
  const serve = fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/images/prepare")
    ? Response.json({ id: String(n).repeat(32), data: btoa(`webp${n++}`) }) : serve(url, init)));
  type("Like these");
  paste(Array.from({ length: 7 }, (_, i) => new File(["png"], `${i}.png`, { type: "image/png" })));
  await screen.findByLabelText("Remove image 6");
  expect(await screen.findByText("A message takes up to 6 images. The first 6 were added.")).toBeInTheDocument();
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByLabelText("Remove image 1"));
  send();
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0].body.attachments).toEqual([3, 4, 5].map(i => ({ picture: btoa(`webp${i}`) })));
  await within(log()).findByText("A calm lake.");
  expect(within(log()).getAllByAltText("Attached image")).toHaveLength(3);
});
