import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Attachment } from "../lib/pictures";
import type { QueueBody } from "../lib/generate";
import { CalibrationHost, CheckpointFindings } from "./Calibration";
import { CalibrationHere } from "./CalibrationHere";
import { ExperimentStart, type ExperimentProps } from "./ExperimentStart";

const BODY = { prompt: "street" } as unknown as QueueBody;
const PLAN = { kind: "experiment", available: true, why: "", seconds_per_image: 20, vision: "ok" };
const RETEST = "Test this workflow again to see how many images it makes";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

type Post = { url: string; body: Record<string, unknown> };
function serve(answer: (url: string, body: Record<string, unknown> | undefined, method: string) => unknown) {
  const posts: Post[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (init?.method === "POST" && !url.endsWith("/plan")) posts.push({ url, body });
    const got = answer(url, body, init?.method ?? "GET");
    return got instanceof Response ? got : Response.json(got ?? null);
  }));
  return posts;
}
const show = (ui: React.ReactNode) => render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider></MemoryRouter>);

function experiment(over: Partial<ExperimentProps> = {}) {
  const started = vi.fn(), close = vi.fn();
  show(<ExperimentStart body={() => BODY} goal="More fog" given={{ thread: "t", private: false, keep: ["empty street"], locks: [], lock_negative: true }} where={() => "Harbour"} started={started} close={close} {...over} />);
  return { started, close, go: () => screen.getByRole("button", { name: /^Run up to/ }) };
}

it("starts one experiment, under one id through a double click and another try", async () => {
  let fail = true;
  const posts = serve(url => url.endsWith("/plan") ? PLAN : url.endsWith("/active") ? null : fail ? Response.json({ detail: RETEST }, { status: 400 }) : { id: "r", state: "running" });
  const { go, started, close } = experiment();
  expect(await screen.findByText(/about/)).toBeInTheDocument();
  expect(posts).toEqual([]);
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/plan") && JSON.parse(String(init?.body)).lock_negative === true)).toBe(true);
  fireEvent.click(go());
  fireEvent.click(go());
  expect(await screen.findByRole("alert")).toHaveTextContent(RETEST);
  expect(posts).toHaveLength(1);
  fail = false;
  await waitFor(() => expect(go()).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(go());
  await waitFor(() => expect(started).toHaveBeenCalled());
  expect(close).toHaveBeenCalled();
  expect(posts[1].body.id).toBe(posts[0].body.id);
  expect(posts[1].body).toMatchObject({ kind: "experiment", goal: "More fog", mode: "supervised", lock_negative: true, allowed: ["prompt", "weights"], keep: ["empty street"], max_images: 8, max_seconds: 600 });
});

it.each([
  ["no goal", { goal: " " }, PLAN],
  ["a private turn", { blocked: "Not from a private turn" }, PLAN],
  ["what the plan says", {}, { ...PLAN, available: false, why: RETEST }],
])("can't start with %s", async (_name, over, plan) => {
  const posts = serve(url => url.endsWith("/plan") ? plan : null);
  const { go } = experiment(over);
  if (!plan.available) expect(await screen.findByRole("alert")).toHaveTextContent(RETEST);
  await waitFor(() => expect(go()).toHaveAttribute("aria-disabled", "true"));
  fireEvent.click(go());
  expect(posts).toEqual([]);
});

const A = { library: "lib:a.png" }, B = { library: "lib:b.png" };
const match = { thread: "t", images: [A, B], sent: async (all: Attachment[]) => all };

it("goes towards the images with it, on what may change, and none of that once they are off", async () => {
  const posts = serve(url => url.endsWith("/plan") ? PLAN : url.includes("/runs") && !url.endsWith("/active") ? { id: "r", state: "running" } : null);
  const { go, started } = experiment({ match, checkpoint: { now: "one.safetensors", all: ["one.safetensors", "two.safetensors", "three.safetensors"] } });
  fireEvent.click(screen.getByRole("button", { name: "Match image 2" }));
  expect(go()).toHaveTextContent("Run up to 16 images");
  fireEvent.click(screen.getByRole("button", { name: "CFG and sampler" }));
  fireEvent.click(screen.getByRole("button", { name: "Add a checkpoint" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: "two" }));
  await waitFor(() => expect(go()).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(go());
  await waitFor(() => expect(started).toHaveBeenCalled());
  expect(posts[0].body).toMatchObject({ goal: "More fog", references: [A], plan: { checkpoints: ["two.safetensors"] }, allowed: ["prompt", "weights", "checkpoint", "seed"], max_images: 16, max_seconds: 1800 });
  fireEvent.click(screen.getByRole("button", { name: "Match image 1" }));
  expect(screen.queryByRole("button", { name: "Seed" })).toBeNull();
  expect(go()).toHaveTextContent("Run up to 8 images");
  await waitFor(() => expect(go()).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(go());
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1].body.references).toBeUndefined();
  expect(posts[1].body.allowed).toEqual(["prompt", "weights"]);
});

it("takes an earlier message's words for the goal, and only offers its images once something else is typed", async () => {
  serve(url => url.endsWith("/plan") ? PLAN : null);
  const { go } = experiment({ goal: "", match: { ...match, goal: "Recreate this character" } });
  expect(within(screen.getByRole("group", { name: "Goal" })).getByText("Recreate this character")).toBeInTheDocument();
  await waitFor(() => expect(go()).not.toHaveAttribute("aria-disabled"));
  cleanup();
  experiment({ goal: "More fog", match: { ...match, goal: "Recreate this character" } });
  expect(screen.getByRole("button", { name: "Match image 1" })).toHaveAttribute("aria-pressed", "false");
});

it("can't go towards images the model isn't shown", async () => {
  serve(url => url.endsWith("/plan") ? { ...PLAN, vision: "no_vision" } : null);
  const { go } = experiment({ match });
  await waitFor(() => expect(screen.getByText(/about/)).toBeInTheDocument());
  expect(go()).toHaveAttribute("aria-disabled", "true");
});

it("names the conversation that has the run, with the way to it", async () => {
  serve(url => url.endsWith("/plan") ? PLAN : url.endsWith("/active") ? { id: "r9", kind: "experiment", thread: "t9", state: "waiting" } : null);
  const { go } = experiment();
  expect(await screen.findByText(/An experiment is going in Harbour/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show it" })).toHaveAttribute("href", "/generate?mode=conversation&thread=t9&run=r9");
  expect(go()).toHaveAttribute("aria-disabled", "true");
});

const finding = { id: "f1", run_id: "r", setting: "cfg", tried: [{ value: 4 }, { value: 6 }], pick: { value: 4, kept: false }, conditions: {}, outdated: false, created_at: 1 };
function profile(findings: object[], offer: boolean) {
  const use = vi.fn();
  const state = { findings, offer };
  const settings = [{ setting: "cfg", start: 6, values: [4, 8], why: null }, { setting: "steps", start: 28, values: [20], why: "Fixed by the workflow" }, { setting: "sampler", start: { sampler: "euler", scheduler: "normal" }, values: [{ sampler: "dpmpp_2m", scheduler: "karras" }], why: null }];
  const posts = serve((url, _body, method) => {
    if (url.endsWith("/plan")) return { settings, stages: [], baseline_made: false, images: 3, seconds: 30, refused: null, active: null };
    if (method === "DELETE") { state.findings = []; return {}; }
    if (url.endsWith("/dismiss")) state.offer = false;
    if (url.includes("/findings")) return { checkpoint: "a.safetensors", workflow: "wf", dismissed: !state.offer, ...state };
    return url.endsWith("/active") ? null : { id: "r", state: "running" };
  });
  const started = vi.fn();
  show(<CalibrationHost workflow="wf" body={() => BODY} checkpoints={["a.safetensors"]} thread={null} private={false} where={() => undefined} started={started} use={use}>
    <CheckpointFindings checkpoint="a.safetensors" workflow="wf" />
  </CalibrationHost>);
  return { use, posts, started };
}

it("offers a calibration quietly, until Dismiss", async () => {
  const { posts } = profile([], true);
  expect(await screen.findByText("Not calibrated yet")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText("Not calibrated yet")).toBeNull());
  expect(posts[0].body).toEqual({ workflow: "wf", checkpoint: "a.safetensors" });
  expect(screen.getByRole("button", { name: "Calibrate" })).toBeInTheDocument();
});

it("shows a finding with its conditions, uses it and removes it", async () => {
  const { use } = profile([finding], false);
  expect(await screen.findByText("CFG 4")).toBeInTheDocument();
  expect(screen.getByText(/one prompt, one seed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use CFG 4" }));
  expect(use).toHaveBeenCalledWith([{ setting: "cfg", value: 4 }], "a.safetensors");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText("CFG 4")).toBeNull());
});

it("calibrates the values left on, and only what the workflow lets change", async () => {
  const { posts, started } = profile([], false);
  fireEvent.click(await screen.findByRole("button", { name: "Calibrate" }));
  const panel = await screen.findByRole("dialog");
  fireEvent.click(await within(panel).findByRole("button", { name: "CFG 8" }));
  expect(within(panel).queryByText("Steps")).toBeNull();
  // Two values are left out; a closer look has room.
  expect(within(panel).getByText("Up to 4")).toBeInTheDocument();
  fireEvent.click(within(panel).getByRole("button", { name: "Add a CFG value" }));
  const box = within(panel).getByRole("textbox", { name: "Add a CFG value" });
  fireEvent.change(box, { target: { value: "5,5" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(within(panel).getByText("Up to 5")).toBeInTheDocument();
  expect(posts).toEqual([]);
  fireEvent.click(within(panel).getByRole("button", { name: /^Run up to/ }));
  await waitFor(() => expect(started).toHaveBeenCalled());
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toMatchObject({ kind: "sweep", thread: null, plan: { stages: [{ setting: "cfg", values: [4, 5.5] }] }, max_images: 5 });
});

it("lets a run a link asked for be taken away once it is gone", async () => {
  serve(url => url.endsWith("/active") ? null : Response.json({ detail: "No such run" }, { status: 404 }));
  render(<MemoryRouter initialEntries={["/generate?run=r1"]}><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CalibrationHere /></QueryClientProvider></MemoryRouter>);
  expect(await screen.findByText("Run unavailable")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText("Run unavailable")).toBeNull());
});

it("asks the server nothing about calibrating a private recipe, and says why it can't start", async () => {
  serve(url => url.includes("/findings") ? { checkpoint: "a.safetensors", workflow: "wf", dismissed: false, offer: true, findings: [] } : null);
  show(<CalibrationHost workflow="wf" body={() => BODY} checkpoints={["a.safetensors"]} thread={null} private where={() => undefined} started={vi.fn()} use={vi.fn()}>
    <CheckpointFindings checkpoint="a.safetensors" workflow="wf" />
  </CalibrationHost>);
  fireEvent.click(await screen.findByRole("button", { name: "Calibrate" }));
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByText("Not from a private turn or recipe")).toBeInTheDocument();
  expect(within(panel).queryByLabelText("Reading the workflow")).toBeNull();
  const start = within(panel).getByRole("button", { name: /^Run/ });
  expect(start).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(start);
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
});
