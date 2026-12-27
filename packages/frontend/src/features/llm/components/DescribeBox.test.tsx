import { useContext, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import { DEFAULT_FORM, type GenerateForm } from "@/features/generate/lib/generateForm";
import { AssistantProvider, SetDraftContext } from "./AssistantProvider";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { DescribeBox } from "./DescribeBox";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const known = (...tags: string[]) => tags.map((tag) => ({ tag, status: "known" }));
const written = (terms: object[], characters: string[] = [], title = "Library at night") =>
  ({ model: "org/local-7b", secs: 1, variants: [{ title, terms, dropped: [], characters, hidden: 0 }] });
const edited = (changes: object[], more: object = {}) => ({ variants: [{ changes, characters: [], reason: "", ...more }] });

type Body = Record<string, unknown> & { conversation?: string };

/** The box on a page of its own, `answer` giving each request's reply (a
 * promise holds it). */
function mount(initial: Partial<GenerateForm>, answer: (url: string, n: number) => unknown = () => written([]), status: object | null = { configured: true, ok: true, vision: true }, board: BoardLayer[] = [], sharing?: object) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (status) client.setQueryData(["llm", "status"], status);
  client.setQueryData(["llm", "connection"], { profiles: [], in_use: "" });
  client.setQueryData(["llm", "settings"], { check_generated: false, check_all: false, attach_latest: false, use_taste: false });
  if (sharing) client.setQueryData(["llm", "memory"], { items: [], settings: sharing });
  const asked: { url: string; body: Body }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (!status && url.includes("llm/status")) return new Response(null, { status: 500 });
    if (sharing && url.endsWith("/llm/memory")) return Response.json({ items: [], settings: sharing });
    if (!/llm\/(write|edit)/.test(url)) return Response.json(/characters/.test(url) ? [] : { profiles: [] });
    asked.push({ url, body: JSON.parse(init!.body as string) });
    const got = await answer(url, asked.length);
    return got instanceof Response ? got : Response.json(got);
  }));
  const out = { asked, form: DEFAULT_FORM, onApply: vi.fn() } as {
    asked: typeof asked; form: GenerateForm; onApply: ReturnType<typeof vi.fn>;
    set: (fn: (f: GenerateForm) => GenerateForm) => void; draft: (id: number) => void; show: (on: boolean) => void; unmount: () => void;
  };
  function Switcher() {
    out.draft = useContext(SetDraftContext)!;
    return null;
  }
  function Page() {
    const [form, setForm] = useState<GenerateForm>({ ...DEFAULT_FORM, ...initial });
    const [shown, setShown] = useState(true);
    out.form = form;
    out.set = setForm;
    out.show = setShown;
    return (
      <AssistantProvider form={form} setForm={setForm} layers={[]}>
        <Switcher />
        {shown && <DescribeBox form={form} setForm={setForm} layers={board} onApply={out.onApply} />}
      </AssistantProvider>
    );
  }
  const page = render(<MemoryRouter><QueryClientProvider client={client}><ToastProvider><Page /></ToastProvider></QueryClientProvider></MemoryRouter>);
  out.unmount = page.unmount;
  return out;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const say = (text: string, key: object = {}) => {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ...key });
};
const held = () => {
  let go!: (v: unknown) => void;
  const wait = new Promise((r) => { go = r; });
  return { wait, go };
};
const PREFIX = { id: 1, name: "Usual", kind: "positive", text: "masterpiece" } as unknown as GenerateForm["prefix"];
const PRESET = { id: 2, name: "Usual", kind: "negative", text: "blurry" } as unknown as GenerateForm["negativePreset"];

it("applies positive and negative edits together, on asking only", async () => {
  const page = mount({ prompt: "cross_swimsuit, smile", negative: "rain" }, () => edited(
    [{ before: "cross_swimsuit", after: "swimsuit" }], { negative: [{ before: "", after: "cross" }], reason: "The symbol is unintended." }));
  fireEvent.click(button("Edit prompt"));
  say("The model misunderstood the swimsuit");
  expect(await screen.findByText("The symbol is unintended.")).toBeTruthy();
  expect(page.form.prompt).toBe("cross_swimsuit, smile");
  fireEvent.click(button("Apply"));
  expect(page.form).toMatchObject({ prompt: "swimsuit, smile", negative: "rain, cross" });
  expect(page.onApply).toHaveBeenCalledWith("swimsuit, smile", [expect.objectContaining({ before: "cross_swimsuit", after: "swimsuit" })]);
  expect(screen.queryByRole("group", { name: "Suggestion" })).toBeNull();
});

it("keeps an edit good when a prefix, preset, checkpoint, workflow or size is set while it is written, and once shown", async () => {
  const answer = held();
  const page = mount({ prompt: "smile, rain" }, () => answer.wait);
  fireEvent.click(button("Edit prompt"));
  say("softer");
  await waitFor(() => expect(page.asked).toHaveLength(1));
  act(() => page.set((f) => ({ ...f, prefix: PREFIX, negativePreset: PRESET })));
  await act(async () => answer.go(edited([{ before: "smile", after: "soft smile" }])));
  expect(await screen.findByRole("button", { name: /soft smile/ })).toBeEnabled();
  act(() => page.set((f) => ({ ...f, checkpoint: "other.safetensors", width: 1024, prompt: `${f.prompt}, hat` })));
  expect(screen.queryByText(/out of date/)).toBeNull();
  fireEvent.click(button("Apply"));
  expect(page.form).toMatchObject({ prompt: "soft smile, rain, hat", prefix: PREFIX, negativePreset: PRESET, checkpoint: "other.safetensors", width: 1024 });
});

it("holds back only the change the draft no longer fits", async () => {
  const page = mount({ prompt: "smile, rain" }, () => edited([{ before: "rain", after: "snow" }, { before: "", after: "lantern" }]));
  fireEvent.click(button("Edit prompt"));
  say("winter");
  await screen.findByRole("button", { name: /snow/ });
  act(() => page.set((f) => ({ ...f, prompt: "smile" })));
  expect(button(/snow/)).toBeDisabled();
  fireEvent.click(button("Apply"));
  expect(page.form.prompt).toBe("smile, lantern");
});

it("applies only the parts left on, for an edit and a written prompt", async () => {
  const page = mount({ prompt: "smile" }, (url) => url.includes("/edit")
    ? edited([{ before: "", after: "lantern" }, { before: "", after: "crowd" }])
    : written(known("library", "night", "crowd"), ["friend_(series)"]));
  fireEvent.click(button("Edit prompt"));
  say("lanterns");
  fireEvent.click(await screen.findByRole("button", { name: "+ crowd" }));
  expect(button("+ crowd")).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(button("Apply"));
  expect(page.form.prompt).toBe("smile, lantern");

  fireEvent.click(button("Write new"));
  say("a library");
  fireEvent.click(await screen.findByRole("button", { name: "crowd" }));
  fireEvent.click(button(/friend/i));
  // One is there already: it says what happens to it.
  expect(button("Add")).toBeTruthy();
  fireEvent.click(button("Replace prompt"));
  expect(page.form).toMatchObject({ prompt: "library, night", characters: [] });
});

it("edits a negative prompt with nothing else there", async () => {
  const page = mount({ negative: "blurry, rain" }, () => edited([], { negative: [{ before: "rain", after: "" }] }));
  fireEvent.click(button("Edit prompt"));
  say("rain is fine");
  await screen.findByRole("button", { name: /rain/ });
  expect(page.asked[0].body).toMatchObject({ current: "", negative_tags: ["blurry", "rain"] });
  fireEvent.click(button("Apply"));
  expect(page.form.negative).toBe("blurry");
});

it("takes a written prompt's characters as far as there is room, and shows which", async () => {
  const cast = Array.from({ length: 7 }, (_, i) => `c${i}`);
  const page = mount({ characters: cast }, () => written(known("library"), ["jean", "lisa"]));
  say("a library");
  expect(await screen.findByRole("button", { name: /jean/i })).toBeEnabled();
  expect(button(/lisa/i)).toBeDisabled();
  fireEvent.click(button(/jean/i));
  expect(button(/lisa/i)).toBeEnabled();
  fireEvent.click(button("Use prompt"));
  expect(page.form.characters).toEqual([...cast, "lisa"]);
});

it("refines an edit: the whole suggestion again, told what was turned off", async () => {
  const page = mount({ prompt: "smile" }, (_, n) => edited(n === 1
    ? [{ before: "", after: "lantern" }, { before: "", after: "crowd" }] : [{ before: "", after: "paper lantern" }]));
  fireEvent.click(button("Edit prompt"));
  say("lanterns");
  fireEvent.click(await screen.findByRole("button", { name: "+ crowd" }));
  expect(page.asked[0].body).not.toHaveProperty("open_suggestion");
  expect(page.asked[0].body).not.toHaveProperty("conversation");
  say("paper ones");
  expect(await screen.findByRole("button", { name: "+ paper lantern" })).toBeTruthy();
  const { body } = page.asked[1];
  expect(body).toMatchObject({ text: "paper ones", current: "smile, lantern", tags: ["smile", "lantern"] });
  expect(body.open_suggestion).toEqual({ on: [{ field: "Prompt", before: "", after: "lantern" }], off: [{ field: "Prompt", before: "", after: "crowd" }],
    draft: { current: "smile", tags: ["smile"], negative: "", negative_tags: [], characters: [] } });
  expect(body).not.toHaveProperty("chat");
  expect(body.conversation).toMatch(/lanterns[\s\S]*still open \(not applied\).*\+lantern/);
  expect(body.conversation).toMatch(/User turned down.*\+crowd/);
  expect(screen.queryByRole("button", { name: "+ lantern" })).toBeNull();
  // Applied, the next ask starts over.
  fireEvent.click(button("Apply"));
  say("again");
  await waitFor(() => expect(page.asked).toHaveLength(3));
  expect(page.asked[2].body).not.toHaveProperty("conversation");
});

it("writes knowing the character's look and outfit, not the other layers", async () => {
  const page = mount({ characters: ["miko"] }, () => written(known("library")), undefined, [
    { key: "part:0", label: "Prefix", text: "masterpiece" },
    { key: "character:miko", label: "Miko", outfit: "Beach", tags: [{ tag: "miko", self: true }, { tag: "ahoge" }, { tag: "sun_hat", worn: true }] },
  ]);
  say("a library");
  await waitFor(() => expect(page.asked).toHaveLength(1));
  expect(page.asked[0].body).toMatchObject({ characters: ["miko"], layers: "Miko: miko, ahoge\nMiko outfit (Beach): sun_hat" });
});

it("refines a written prompt from the words and characters left on", async () => {
  const page = mount({}, (_, n) => n === 1 ? written(known("library", "crowd"), ["friend_(series)"]) : written(known("library", "lamp")));
  say("a library");
  fireEvent.click(await screen.findByRole("button", { name: "crowd" }));
  say("add a lamp");
  await screen.findByRole("button", { name: "lamp" });
  expect(page.asked[1].body).toMatchObject({ current: "library", characters: ["friend_(series)"], open_suggestion: true });
  fireEvent.click(button("Use prompt"));
  expect(page.form).toMatchObject({ prompt: "library, lamp", characters: ["friend_(series)"] });
});

it("keeps the suggestion and the message when a refinement fails, is stopped or proposes nothing", async () => {
  const stuck = held();
  const page = mount({ prompt: "smile" }, (_, n) => n === 1 ? edited([{ before: "", after: "lantern" }])
    : n === 2 ? Response.json({ detail: "Busy" }, { status: 502 }) : n === 3 ? stuck.wait : edited([], { reason: "It is warm already." }));
  fireEvent.click(button("Edit prompt"));
  say("lanterns");
  await screen.findByRole("button", { name: "+ lantern" });
  say("warmer");
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  await waitFor(() => expect(page.asked).toHaveLength(3));
  expect(button("+ lantern")).toBeDisabled();
  await act(async () => { stuck.go(new Response(null, { status: 500 })); fireEvent.click(button("Stop")); });
  await screen.findByRole("button", { name: "Send" });
  fireEvent.click(button("Send"));
  expect(await screen.findByText("It is warm already.")).toBeTruthy();
  expect(button("+ lantern")).toBeEnabled();
  expect(screen.getByRole("textbox")).toHaveValue("warmer");
});

it("folds to a line that remembers, shows what waits and loses nothing typed", async () => {
  const answer = held();
  const page = mount({ prompt: "smile" }, () => answer.wait);
  fireEvent.click(button("Edit prompt"));
  say("lanterns");
  await waitFor(() => expect(page.asked).toHaveLength(1));
  fireEvent.click(button("Hide the prompt assistant"));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("Working");
  await act(async () => answer.go(edited([{ before: "", after: "lantern" }, { before: "", after: "night" }])));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 changes"));
  expect(button("Show the prompt assistant: 2 changes")).toBeTruthy();
  expect(localStorage.getItem("moire.generate.assistantFolded")).toBe("1");
  fireEvent.click(button(/^Show the prompt assistant/));
  expect(button("+ lantern")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a thought" } });
  fireEvent.click(button("Hide the prompt assistant"));
  expect(screen.getByText("half a thought")).toBeTruthy();
  // Leaving the page and coming back: folded still, and all there.
  page.unmount();
  mount({ prompt: "smile" });
  fireEvent.click(button(/^Show the prompt assistant/));
  expect(screen.getByRole("textbox")).toHaveValue("half a thought");
  expect(button("+ lantern")).toBeTruthy();
});

it("folded, shows a suggestion waiting in the other mode and opens on it", async () => {
  mount({ prompt: "smile" }, () => written(known("library")));
  say("a library");
  await screen.findByRole("button", { name: "library" });
  fireEvent.click(button("Edit prompt"));
  fireEvent.click(button("Hide the prompt assistant"));
  expect(screen.getByRole("status")).toHaveTextContent("Prompt ready");
  expect(button("Show the prompt assistant: Prompt ready")).toBeTruthy();
  fireEvent.click(button(/^Show the prompt assistant/));
  expect(button("Write new")).toHaveAttribute("aria-pressed", "true");
  expect(button("library")).toBeTruthy();
});

it("leaves Ctrl+Enter to Generate's Queue; Enter sends and Shift+Enter asks for three", async () => {
  const page = mount({}, () => written(known("rooftop")));
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "rainy rooftop" } });
  for (const mod of [{ ctrlKey: true }, { metaKey: true }]) expect(fireEvent.keyDown(box, { key: "Enter", ...mod })).toBe(true);
  await new Promise((r) => setTimeout(r, 20));
  expect(page.asked).toHaveLength(0);
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByRole("button", { name: "rooftop" });
  say("brighter", { shiftKey: true });
  await waitFor(() => expect(page.asked.map((a) => a.body.variants)).toEqual([1, 3]));
});

it("opens a remix on Edit with the remixed image as its reference, and Write new takes it for a new idea", async () => {
  const page = mount({ prompt: "smile, rain", remix: { image: "L1:a.png", seed: null } }, (url) => url.includes("/edit")
    ? edited([{ before: "smile", after: "grin" }]) : written(known("library", "night")));
  expect(button("Edit prompt")).toHaveAttribute("aria-pressed", "true");
  say("a grin instead");
  expect(await screen.findByRole("button", { name: /grin/ })).toBeTruthy();
  expect(page.asked[0].body).toMatchObject({ reference_id: "L1:a.png", current: "smile, rain" });
  fireEvent.click(button("Write new"));
  say("a library at night");
  expect(await screen.findByText("Library at night")).toBeTruthy();
  expect(page.asked[1].body).toMatchObject({ reference_id: "L1:a.png" });
  expect(page.asked[1].body.current).toBeUndefined();
});

it("leaves the remixed image out where images aren't shared, and sends its prompt", async () => {
  const page = mount({ prompt: "smile, rain", remix: { image: "L1:a.png", seed: null } }, () => written(known("library", "night")),
    undefined, [], { paused: false, hosted: true, pixels_local: true, pixels_hosted: false });
  fireEvent.click(button("Write new"));
  say("a library at night");
  expect(await screen.findByText("Library at night")).toBeTruthy();
  expect(page.asked[0].body).toMatchObject({ current: "smile, rain" });
  expect(page.asked[0].body.reference_id).toBeUndefined();
});

it("keeps a draft's suggestions across typing, a mode switch and leaving, and not under another draft", async () => {
  const page = mount({ prompt: "smile" }, () => written(known("library")), { configured: true, ok: true, vision: false });
  say("a library");
  expect(await screen.findByText("Library at night")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "later" } });
  fireEvent.click(button("Edit prompt"));
  expect(screen.queryByText("Library at night")).toBeNull();
  fireEvent.click(button("Write new"));
  expect(screen.getByText("Library at night")).toBeTruthy();
  act(() => page.show(false));
  act(() => page.show(true));
  expect(screen.getByText("Library at night")).toBeTruthy();
  act(() => page.draft(2));
  expect(screen.queryByText("Library at night")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("");
  act(() => page.draft(0));
  expect(screen.getByText("Library at night")).toBeTruthy();
});

it("offers nothing when no written tag is usable, and says which were skipped", async () => {
  mount({ prompt: "smile" }, () => written([{ tag: "made_up", status: "unknown" }]));
  say("something");
  expect(await screen.findByText(/Skipped · made_up/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /(Use|Replace) prompt/ })).toBeNull();
});

it("stays when the model can't be checked", async () => {
  const page = mount({ prompt: "smile" }, undefined, null);
  expect(await screen.findByText("Couldn't check the model.", {}, { timeout: 5000 })).toBeTruthy();
  expect(button("Send")).toBeDisabled();
  expect(page.asked).toHaveLength(0);
});

it("stays, with a way to retry, while the model isn't answering", () => {
  mount({ prompt: "smile" }, undefined, { configured: true, ok: false, error: "Connection refused" });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "lanterns" } });
  expect(button("Send")).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Connection refused");
  expect(button("Retry")).toBeTruthy();
});
