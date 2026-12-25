import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { runKey, useRuns, type Run, type RunChange, type RunStep } from "../lib/runs";
import { runInView, runNoticeKey } from "../lib/runInView";
import { ToastProvider, useToast } from "@/components/ui/Toasts";
import { RunCard, type RunCardProps } from "./RunCard";

const add = (tag: string): RunChange => ({ field: "prompt", before: null, after: tag, text: "" });
const step = (n: number, over: Partial<RunStep> = {}): RunStep => ({
  n, state: "done", parent: n ? 0 : null, baseline: n === 0, changes: [], change: n ? [add(`tag_${n}`)] : [], data: {}, images: 1, batch_id: null, image_id: `lib:${n}.png`, thumb_url: `/t/${n}`,
  width: 832, height: 1216, seconds: 10, loading: false, error: null, progress: null, elapsed: null, created_at: 1, settled_at: 2, reading: null, checks: [], ...over,
});
const base: Run = {
  id: "r1", kind: "experiment", mode: "supervised", thread: "t", state: "running", reason: null, detail: "", goal: "More fog", generator: { _id: "builtin", name: null }, seed: 1, checkpoint: null,
  image_id: null, references: [], traits: [], allowed: [], locks: [], images: { used: 2, cap: 8 }, seconds: { used: 80, cap: 600 }, steps: [step(0), step(1)], stages: [], pick: null, held: null, unstopped: null,
  best: 1, asking: null, summary: null, created_at: 1, ended_at: null,
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The card over the run as the cache has it; `next` is what an action answers. */
function mount(over: Partial<Run>, props: Partial<RunCardProps> = {}, next: (path: string) => Response | Promise<Response> = () => Response.json({ ...base, ...over })) {
  const sent: { path: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split("/runs/")[1] ?? url;
    if (init?.method !== "POST") return Response.json(null);
    sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return next(path);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(runKey("r1"), { ...base, ...over });
  function Card() {
    const { data } = useQuery<Run>({ queryKey: runKey("r1"), queryFn: () => ({ ...base, ...over }), staleTime: Infinity });
    return <RunCard id="r1" run={data} {...props} />;
  }
  render(<MemoryRouter><QueryClientProvider client={client}><Card /></QueryClientProvider></MemoryRouter>);
  return { sent, answer: (run: Partial<Run>) => act(() => { client.setQueryData(runKey("r1"), { ...base, ...run }); }), card: screen.getByRole("region") };
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

it("shows what it is for, how far it is, and the best", () => {
  const { card } = mount({});
  expect(within(card).getByRole("heading", { name: "More fog" })).toBeInTheDocument();
  expect(card).toHaveTextContent("2 of 8 · 1:20");
  expect(screen.getByRole("progressbar", { name: "Images used" })).toHaveAttribute("aria-valuenow", "2");
  expect(screen.getAllByText("Best")).toHaveLength(1);
  // The next one has its place already.
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});

it("calls a lone first image no best", () => {
  mount({ steps: [step(0)], best: 0 });
  expect(screen.queryByText("Best")).toBeNull();
});

it("asks about the next change in its place, and keeps focus in the card after the answer", async () => {
  const held = { n: 2, change: [add("mist")], positive: "street, mist, lamps", negative: null, before_positive: null, before_negative: null };
  const { sent, card } = mount({ state: "waiting", reason: "approve", held }, {}, () => Response.json({ ...base, steps: [...base.steps, step(2, { state: "queued", image_id: null, change: [add("mist")] })] }));
  fireEvent.click(screen.getByText("Full prompt"));
  expect(card.querySelector("ins")).toHaveTextContent("mist");
  screen.getByRole("button", { name: "Approve" }).focus();
  click("Approve");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Approve" })).toBeNull());
  expect(sent).toEqual([{ path: "r1/steps/2/approve", body: undefined }]);
  expect(card).toHaveFocus();
});

it("sends one answer for a double click, and says why one was refused", async () => {
  const held = { n: 2, change: [add("mist")], positive: "street, mist", negative: null, before_positive: null, before_negative: null };
  const { sent } = mount({ state: "waiting", reason: "approve", held }, {}, () => Response.json({ detail: "It moved on" }, { status: 409 }));
  click("Skip");
  click("Skip");
  expect(await screen.findByRole("alert")).toHaveTextContent("It moved on");
  expect(sent.map(s => s.path)).toEqual(["r1/steps/2/skip"]);
});

it("asks for a verdict on the two, best and new", async () => {
  const { sent } = mount({ state: "waiting", reason: "unsure", steps: [...base.steps, step(2)], asking: { step: 2, against: 1 } });
  expect(screen.getByText("Is Image 3 closer to your goal than Image 2?")).toHaveClass("text-amber-300");
  expect(screen.getByText("New")).toBeInTheDocument();
  click("Worse");
  await waitFor(() => expect(sent).toEqual([{ path: "r1/verdict", body: { step: 2, verdict: "worse" } }]));
});

it("offers Pause while it works, Resume once paused, and neither at its end", async () => {
  const { answer } = mount({});
  expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
  answer({ state: "paused", reason: "user" });
  expect(await screen.findByText("Paused")).toHaveClass("text-muted");
  expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
  answer({ state: "ended", reason: "time" });
  expect(await screen.findByText("Ended, the time limit is up")).toBeInTheDocument();
  for (const name of ["Pause", "Resume", "Stop", "Mode: Supervised"]) expect(screen.queryByRole("button", { name })).toBeNull();
});

it.each([["Pause", "Pausing", "paused"], ["Stop", "Stopping", "stopping"]] as const)(
  "shows %s pending while ComfyUI answers",
  async (button, pending, state) => {
    let finish!: (r: Response) => void;
    const reply = new Promise<Response>(resolve => { finish = resolve; });
    const { sent } = mount({}, {}, () => reply);
    click(button);
    const control = screen.getByRole("button", { name: pending });
    expect(control).toHaveAttribute("aria-busy", "true");
    fireEvent.click(control);
    await waitFor(() => expect(sent).toHaveLength(1));
    await act(async () => finish(Response.json({ ...base, state })));
    if (state === "paused") expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
    else expect(control).toHaveAttribute("aria-busy", "true");
  },
);

it("ends with the two side by side, and its recipe once that is here", () => {
  const takeStep = vi.fn(), summary = { baseline: 0, candidate: 1, changes: [add("heavy_fog")], images: 4, seconds: 60, unsure: 1 };
  const ready = vi.fn(() => false);
  mount({ state: "ended", reason: "finished", summary }, { takeStep, ready });
  expect(screen.getByText("+heavy fog")).toBeInTheDocument();
  expect(screen.getByText(/Best Image 2 · 2 images/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Compare with start" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Use recipe" })).toBeDisabled();
  cleanup();
  mount({ state: "ended", reason: "finished", summary }, { takeStep });
  click("Use recipe");
  expect(takeStep).toHaveBeenCalledWith(expect.objectContaining({ n: 1 }));
});

it("says the start is still the best when nothing beat it", () => {
  mount({ state: "ended", reason: "stalled", best: 0, summary: { baseline: 0, candidate: null, changes: [], images: 3, seconds: 60, unsure: 0 } }, { takeStep: vi.fn() });
  expect(screen.getByText(/Start is best/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use recipe" })).toBeNull();
});

const cfg = (n: number, value: number) => step(n, { change: [], data: { stage: 0, setting: "cfg", value } });
const picking: Partial<Run> = {
  kind: "sweep", mode: null, goal: "", state: "waiting", reason: "pick", best: null, steps: [step(0), cfg(1, 4), cfg(2, 8)],
  stages: [{ setting: "cfg", start: 6, values: [4, 8], base: null, pick: null, closer: false, of: null, begun: true }],
  pick: { stage: 0, steps: [{ n: 1, value: 4 }, { n: 0, value: 6 }, { n: 2, value: 8 }], next: "steps", closer: { 1: [5] } },
};
const picker = () => within(screen.getByRole("dialog", { name: "Choose a CFG" }));

it("takes a calibration's pick in a panel of its own, each button saying what it does", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const { sent } = mount(picking);
  expect(screen.queryByRole("radio")).toBeNull();
  click("Select");
  const radios = () => picker().getAllByRole("radio");
  expect(radios().map(r => r.textContent)).toEqual(["410 s", "6current10 s", "810 s"]);
  const next = () => picker().getByRole("button", { name: /^Next: steps$|then try steps$/ });
  fireEvent.click(next());
  expect(sent).toEqual([]);
  fireEvent.click(radios()[2]);
  expect(next()).toHaveTextContent("Use 8, then try steps");
  expect(picker().queryByRole("button", { name: /^Also try/ })).toBeNull();
  fireEvent.keyDown(radios()[2], { key: "ArrowRight" });
  expect(radios()[0]).toBeChecked();
  expect(picker().getByRole("button", { name: "Also try 5" })).toBeInTheDocument();
  fireEvent.click(next());
  await waitFor(() => expect(sent).toEqual([{ path: "r1/pick", body: { stage: 0, step: 1, then: "next" } }]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("hides the values everywhere while one is picked, and the pick is still the right one", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const { sent, card } = mount(picking, { label: id => `#${id}` });
  click("Select");
  fireEvent.click(picker().getByRole("button", { name: "Hide values" }));
  expect(picker().getAllByRole("radio").map(r => r.textContent)).toEqual(["A", "B", "C"]);
  // Nor on the card: neither its time nor its number, that tell them apart.
  expect(within(card).getAllByRole("listitem").map(li => li.textContent)).toEqual(["A", "B", "C"]);
  const srcs = within(card).getAllByRole("listitem").map(li => li.querySelector("img")!.getAttribute("src"));
  // One at a time: the one shown is the one picked.
  fireEvent.click(picker().getByRole("button", { name: "One at a time" }));
  fireEvent.click(picker().getAllByRole("radio")[1]);
  fireEvent.click(picker().getByRole("button", { name: "Finish" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0].body).toEqual({ stage: 0, step: Number(srcs[1]!.split("/")[2]), then: "finish" });
  localStorage.clear();
});

it("keeps the image shown when an earlier one arrives, and picks nothing once it is gone", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const { answer } = mount({ ...picking, steps: [step(0), cfg(1, 4), cfg(2, 8)].map(s => s.n === 1 ? step(1, { ...s, state: "queued", image_id: null }) : s) });
  click("Select");
  fireEvent.click(picker().getByRole("button", { name: "One at a time" }));
  const on = () => picker().getAllByRole("radio").filter(r => (r as HTMLInputElement).checked || r.getAttribute("aria-checked") === "true").map(r => r.textContent);
  expect(on()).toEqual([expect.stringContaining("6")]);
  answer(picking);
  await waitFor(() => expect(picker().getAllByRole("radio")).toHaveLength(3));
  expect(on()).toEqual([expect.stringContaining("6")]);
  fireEvent.click(picker().getAllByRole("radio")[2]);
  expect(on()).toEqual([expect.stringContaining("8")]);
  answer({ ...picking, steps: [step(0), cfg(1, 4)] });
  await waitFor(() => expect(on()).toEqual([]));
  localStorage.clear();
});

it("says no more than that an image failed while the values are hidden", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  mount({ ...picking, steps: [step(0), cfg(1, 4), { ...cfg(2, 8), state: "failed", image_id: null, error: "CFG 8 is too high" }] });
  click("Select");
  const why = async () => {
    fireEvent.focus(picker().getByText("Failed"));
    return (await screen.findByRole("tooltip")).textContent;
  };
  expect(await why()).toBe("CFG 8 is too high");
  fireEvent.blur(picker().getByText("Failed"));
  fireEvent.click(picker().getByRole("button", { name: "Hide values" }));
  await waitFor(async () => expect(await why()).toBe("It failed"));
  localStorage.clear();
});

it("shows no reference that is hidden or gone", () => {
  mount({ references: [{ library: "lib:ref.png", gone: true }], traits: ["blonde hair"] });
  expect(screen.queryByAltText("Reference")).toBeNull();
});

it("zooms by a pinch, on a trackpad or with two fingers", () => {
  mount(picking);
  click("Open CFG 8 larger");
  const zoom = picker().getByRole("slider", { name: "Zoom" }), at = document.activeElement!;
  // The wheel alone scrolls.
  expect(fireEvent.wheel(at, { deltaY: -20 })).toBe(true);
  expect(zoom).toHaveValue("1");
  expect(fireEvent.wheel(at, { deltaY: -20, ctrlKey: true })).toBe(false);
  expect(Number((zoom as HTMLInputElement).value)).toBeCloseTo(1.22);
  fireEvent.wheel(at, { deltaY: 25, ctrlKey: true });
  expect(zoom).toHaveValue("1");
  const two = (apart: number) => ({ touches: [{ clientX: 0, clientY: 0, target: at }, { clientX: apart, clientY: 0, target: at }] });
  fireEvent.touchStart(at, two(100));
  fireEvent.touchMove(at, two(300));
  fireEvent.touchEnd(at, { touches: [] });
  expect(zoom).toHaveValue("3");
});

it("opens at the image pressed", () => {
  mount(picking);
  click("Open CFG 8 larger");
  expect(picker().getByRole("radio", { checked: true })).toHaveTextContent("8");
  expect(picker().getByRole("button", { name: "One at a time" })).toHaveAttribute("aria-pressed", "true");
});

it("says a run the server no longer has is gone, and can be taken away", () => {
  const close = vi.fn();
  vi.stubGlobal("fetch", vi.fn());
  render(<QueryClientProvider client={new QueryClient()}><RunCard id="x" gone close={close} /></QueryClientProvider>);
  expect(screen.getByText("Run unavailable")).toBeInTheDocument();
  click("Remove");
  expect(close).toHaveBeenCalled();
});

it("names the negative when the next change is to it", () => {
  const held = { n: 2, change: [{ ...add("low_visibility"), field: "negative" }], positive: "street", negative: "low visibility", before_positive: null, before_negative: null };
  mount({ state: "waiting", reason: "approve", held });
  expect(screen.getByText("Negative: add “low visibility”")).toBeInTheDocument();
});

it("counts only what the run made, not the image it started from", async () => {
  const { card, answer } = mount({ images: { used: 1, cap: 1 }, steps: [step(0, { images: 0 }), step(1)] });
  expect(card).toHaveTextContent("1 of 1 ·");
  answer({ state: "ended", reason: "budget", images: { used: 1, cap: 1 }, steps: [step(0, { images: 0 }), step(1)] });
  await waitFor(() => expect(card).toHaveTextContent("1 image · 1m 20s"));
});

it("folds a long ended strip to the start, the best and the last two, in order", () => {
  mount({ state: "ended", reason: "finished", best: 3, steps: Array.from({ length: 8 }, (_, n) => step(n)) });
  const compact = () => screen.getAllByRole("listitem").filter(li => !/max-width:26\.9rem\)\]:hidden/.test(li.className))
    .map(li => within(li).getByRole("button").getAttribute("aria-label"));
  expect(compact()).toEqual(["Open Start larger", "Open Image 4 larger", "Open Image 7 larger", "Open Image 8 larger"]);
  click("Show all 8 images");
  expect(compact()).toHaveLength(8);
});

it("keeps an answer over a read begun before it", async () => {
  let old!: (r: Response) => void;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
    ? Response.json({ ...base, state: "paused", reason: "user" }) : new Promise<Response>(resolve => { old = resolve; })));
  client.setQueryData(runKey("r1"), base, { updatedAt: 1 });
  function Card() {
    const [q] = useRuns(["r1"]);
    return <RunCard id="r1" run={q.data} />;
  }
  render(<MemoryRouter><QueryClientProvider client={client}><Card /></QueryClientProvider></MemoryRouter>);
  await waitFor(() => expect(old).toBeDefined());
  click("Pause");
  expect(await screen.findByRole("button", { name: "Resume" })).toBeInTheDocument();
  await act(async () => old(Response.json(base)));
  expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
});

it("won't use a calibration of a workflow that is gone", () => {
  const takePicked = vi.fn();
  mount({
    kind: "sweep", mode: null, goal: "", state: "ended", reason: "finished", best: null, steps: [step(0), step(1, { change: [], data: { stage: 0, setting: "cfg", value: 4 } })],
    stages: [{ setting: "cfg", start: 6, values: [4], base: null, pick: 1, closer: false, of: null, begun: true }],
  }, { takePicked, canUseWorkflow: () => false });
  expect(screen.getByRole("button", { name: "Use" })).toHaveAttribute("aria-disabled", "true");
  click("Use");
  expect(takePicked).not.toHaveBeenCalled();
});

it("takes its notification away while it is on the screen", () => {
  let see = (_now: boolean) => {};
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: IntersectionObserverCallback) {
      see = now => act(() => cb([{ isIntersecting: now } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    observe() {}
    disconnect() {}
  });
  function Say() {
    const { push } = useToast();
    return <>{["r1", "r2"].map(id => <button key={id} onClick={() => push(`${id} waits`, { title: "Experiment needs you", key: runNoticeKey(id) })}>{id}</button>)}</>;
  }
  const { unmount } = render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><ToastProvider>
    <Say /><RunCard id="r1" run={base} />
  </ToastProvider></QueryClientProvider></MemoryRouter>);
  expect(runInView("r1")).toBe(false);
  click("r1");
  click("r1");
  click("r2");
  // One for each run, however often it asks.
  expect(screen.getAllByText("r1 waits")).toHaveLength(1);
  see(true);
  expect(runInView("r1")).toBe(true);
  expect(screen.queryByText("r1 waits")).toBeNull();
  expect(screen.getByText("r2 waits")).toBeInTheDocument();
  see(false);
  expect(runInView("r1")).toBe(false);
  see(true);
  unmount();
  expect(runInView("r1")).toBe(false);
});

it("shows what it is to match, which of it the best has, and what each image shows", () => {
  const checks = [{ match: "yes", shows: "blonde hair" }, { match: "partly", shows: "straight hair" }] as const;
  mount({
    references: [{ library: "lib:ref.png" }], traits: ["blonde hair", "long wavy hair"],
    steps: [step(0, { checks: [{ match: "no", shows: "red hair" }, checks[1]] }), step(1, { change: [], data: { label: "New seed" }, checks: [...checks] })],
  });
  const list = within(screen.getByRole("list", { name: "To match" })).getAllByRole("listitem");
  expect(within(list[0]).getByRole("img", { name: "Matches" })).toBeInTheDocument();
  expect(within(list[1]).getByRole("img", { name: "Partly" })).toBeInTheDocument();
  expect(screen.getByText("Best")).toBeInTheDocument();
  expect(screen.getByText("New seed")).toBeInTheDocument();
  // Larger, with what is there instead, and the reference beside it.
  click(/Open Image 2 larger/);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("long wavy hair · straight hair");
  fireEvent.click(within(dialog).getByRole("button", { name: "Compare with reference" }));
  expect(within(screen.getByRole("dialog")).getByText("Reference")).toBeInTheDocument();
});

it("says which step waits when it changes nothing of the recipe", () => {
  const held = { n: 2, change: [], positive: "street", negative: null, before_positive: "street", before_negative: null };
  mount({ state: "waiting", reason: "approve", held, steps: [...base.steps, step(2, { state: "proposed", image_id: null, change: [], data: { label: "New seed" } })] });
  expect(screen.getByText("New seed")).toBeInTheDocument();
});

it("lets what it is to match be put right, one kept, dropped or added at a time", async () => {
  const { sent } = mount({ references: [{ library: "lib:ref.png" }], traits: ["blonde hair", "white headband"] });
  const type = (text: string, key: string) => {
    const box = screen.getByRole("textbox", { name: "To match" });
    fireEvent.change(box, { target: { value: text } });
    fireEvent.keyDown(box, { key });
  };
  click("Change white headband");
  type("nothing", "Escape");
  expect(sent).toEqual([]);
  click("Change white headband");
  type("silver circlet", "Enter");
  await waitFor(() => expect(sent).toHaveLength(1));
  await waitFor(() => { click("Add"); type("ahoge", "Enter"); expect(sent).toHaveLength(2); });
  await waitFor(() => { click("Change white headband"); type("", "Enter"); expect(sent).toHaveLength(3); });
  expect(sent.map(x => x.body)).toEqual([["blonde hair", "silver circlet"], ["blonde hair", "white headband", "ahoge"], ["blonde hair"]].map(traits => ({ traits, was: ["blonde hair", "white headband"] })));
});

it("keeps what an ended run was to match as it was", () => {
  mount({ state: "ended", references: [{ library: "lib:ref.png" }], traits: ["blonde hair"] });
  expect(screen.queryByRole("button", { name: "Change blonde hair" })).toBeNull();
});
