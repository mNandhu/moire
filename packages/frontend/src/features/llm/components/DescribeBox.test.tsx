import { useContext, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { AssistantProvider, ProposalsContext } from "./AssistantProvider";
import { DescribeBox } from "./DescribeBox";

afterEach(() => vi.unstubAllGlobals());

it("previews a diagnosis before applying positive and negative tag edits together", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ variants: [{
    changes: [{ before: "cross_swimsuit", after: "swimsuit" }],
    negative: [{ before: "", after: "cross" }],
    characters: [], reason: "The symbol is unintended.",
  }] })));
  function Draft() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "cross_swimsuit, smile", negative: "rain" });
    return <>
      <DescribeBox form={form} setForm={setForm} layers={[]} onApply={vi.fn()} />
      <output>{form.prompt} / {form.negative}</output>
    </>;
  }
  render(<QueryClientProvider client={client}><Draft /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Edit prompt"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "The model misunderstood the swimsuit" } });
  fireEvent.click(screen.getByText("Preview"));
  expect(await screen.findByText("The symbol is unintended.")).toBeTruthy();
  expect(screen.getByText("Negative · + cross")).toBeTruthy();
  expect(screen.getByText("cross_swimsuit, smile / rain")).toBeTruthy();
  fireEvent.click(screen.getByText("Apply"));
  expect(screen.getByText("swimsuit, smile / rain, cross")).toBeTruthy();
});

it("leaves Ctrl+Enter to Generate's Queue and writes on Enter", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  const fetch = vi.fn(async () => Response.json({ model: "local", secs: 1, variants: [] }));
  vi.stubGlobal("fetch", fetch);
  render(
    <QueryClientProvider client={client}>
      <DescribeBox form={{ ...DEFAULT_FORM }} setForm={vi.fn()} layers={[]} onApply={vi.fn()} />
    </QueryClientProvider>,
  );
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "rainy rooftop" } });
  for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
    expect(fireEvent.keyDown(box, { key: "Enter", ...mod })).toBe(true);
  }
  await new Promise((r) => setTimeout(r, 20));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: "Enter" });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
});

it("opens a remix on Edit with the remixed image as its reference, and Write new takes it as a reference for a new idea", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  const fetch = vi.fn(async (url: string) => Response.json(url.includes("/edit")
    ? { variants: [{ changes: [{ before: "smile", after: "grin" }], characters: [], reason: "" }] }
    : { model: "local", secs: 1, variants: [] }));
  vi.stubGlobal("fetch", fetch);
  const form = { ...DEFAULT_FORM, prompt: "smile, rain", remix: { image: "L1:a.png", seed: null } };
  render(
    <QueryClientProvider client={client}>
      <DescribeBox form={form} setForm={vi.fn()} layers={[]} onApply={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("button", { name: /Edit prompt/ }).getAttribute("aria-pressed")).toBe("true");
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "a grin instead" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByText("+ grin")).toBeTruthy();
  expect(screen.queryByText(/Preview again/)).toBeNull();
  // The remix thumbnail fetches too: read only the assistant's requests.
  const sent = () => (fetch.mock.calls as unknown as [string, RequestInit][]).filter(([url]) => url.includes("/llm/"));
  const body = (i: number) => JSON.parse(sent()[i][1].body as string);
  expect(body(0)).toMatchObject({ reference_id: "L1:a.png", current: "smile, rain" });

  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "a library at night" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  await vi.waitFor(() => expect(sent()).toHaveLength(2));
  expect(body(1)).toMatchObject({ reference_id: "L1:a.png" });
  expect(body(1).current).toBeUndefined();
  expect(body(1).image_id).toBeUndefined();
});

const WRITTEN = {
  model: "org/local-7b",
  secs: 1,
  variants: [{ title: "Library at night", terms: [{ tag: "library", status: "known" }, { tag: "night", status: "known" }], dropped: [], characters: [], hidden: 0 }],
};

it("shows a remix's Write new drafts on a model that sees the remixed image", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(WRITTEN)));
  const form = { ...DEFAULT_FORM, prompt: "smile, rain", remix: { image: "L1:a.png", seed: null } };
  render(
    <QueryClientProvider client={client}>
      <DescribeBox form={form} setForm={vi.fn()} layers={[]} onApply={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "a library at night" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(await screen.findByText("Library at night")).toBeTruthy();
  expect(screen.queryByText(/Attachment changed/)).toBeNull();
});

it("keeps a draft's last proposals across typing, a mode switch and leaving, and not under another draft", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: false });
  client.setQueryData(["llm", "settings"], { check_generated: false, check_all: false, attach_latest: false, use_taste: false });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(WRITTEN)));
  let switchDraft!: (id: number) => void;
  function Switcher() {
    switchDraft = useContext(ProposalsContext)!.setDraft;
    return null;
  }
  function Page() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "smile" });
    const [shown, setShown] = useState(true);
    return (
      <AssistantProvider form={form} setForm={setForm} layers={[]}>
        <Switcher />
        <button type="button" onClick={() => setShown((s) => !s)}>Toggle</button>
        {shown && <DescribeBox form={form} setForm={setForm} layers={[]} onApply={vi.fn()} />}
      </AssistantProvider>
    );
  }
  render(<MemoryRouter><QueryClientProvider client={client}><Page /></QueryClientProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "a library" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(await screen.findByText("Library at night")).toBeTruthy();

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "a library, later" } });
  expect(screen.getByText("Library at night")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Edit prompt/ }));
  expect(screen.queryByText("Library at night")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  expect(screen.getByText("Library at night")).toBeTruthy();
  fireEvent.click(screen.getByText("Toggle"));
  fireEvent.click(screen.getByText("Toggle"));
  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  expect(screen.getByText("Library at night")).toBeTruthy();

  act(() => switchDraft(2));
  expect(screen.queryByText("Library at night")).toBeNull();
  act(() => switchDraft(0));
  expect(screen.getByText("Library at night")).toBeTruthy();
});

it("adds nothing to the prompt when no written term is usable", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...WRITTEN, variants: [{ ...WRITTEN.variants[0], terms: [{ tag: "made_up", status: "unknown" }] }] })));
  function Draft() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "smile" });
    return <>
      <DescribeBox form={form} setForm={setForm} layers={[]} onApply={vi.fn()} />
      <output>[{form.prompt}]</output>
    </>;
  }
  render(<QueryClientProvider client={client}><Draft /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Write new/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "something" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  fireEvent.click(await screen.findByText("Add"));
  expect(screen.getByText("[smile]")).toBeTruthy();
});
