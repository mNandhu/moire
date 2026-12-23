import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { API } from "./helpers";

// Experiments with the server's half answered here: the run's routes give
// `state.run`, and its steps show real images, made on the fake ComfyUI from
// the draft the page would send.

export const RUNS = `${API}/generate/runs`;

export type Made = { image_id: string; batch_id: number; thumb_url: string; width: number; height: number };
type Change = { field: string; before: string | null; after: string | null; text: string };
export const added = (tag: string): Change => ({ field: "prompt", before: null, after: tag, text: `Prompt +${tag}` });

/** `n` images, each a batch of its own like a run's, once in the library. */
export async function makeImages(request: APIRequestContext, body: object, n: number): Promise<Made[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const made = await request.post(`${API}/generate/batches`, { data: { ...body, name: `Run image ${i}`, count: 1, per_request: null } });
    expect(made.ok(), await made.text()).toBeTruthy();
    ids.push((await made.json())._id);
  }
  const out: Made[] = [];
  for (const id of ids) {
    await expect.poll(async () => {
      const b = await (await request.get(`${API}/generate/batches/${id}`)).json();
      const o = b.requests[0]?.outputs[0];
      if (!o?.thumb_url) return false;
      out.push({ image_id: o.image_id, batch_id: id, thumb_url: o.thumb_url, width: o.width, height: o.height });
      return true;
    }, { timeout: 60_000 }).toBe(true);
  }
  return out;
}

/** A step as the server answers it: made, unless `over` says otherwise. */
export function step(n: number, made: Made | null, change: Change[], over: object = {}) {
  return {
    n, state: made ? "done" : "queued", parent: n ? 0 : null, baseline: n === 0, changes: change, change, data: {}, images: 1,
    batch_id: made?.batch_id ?? null, image_id: made?.image_id ?? null, thumb_url: made?.thumb_url ?? null,
    width: made?.width ?? null, height: made?.height ?? null, seconds: made ? 11 : null, loading: false, error: null,
    progress: null, elapsed: null, created_at: 1, settled_at: made ? 2 : null, reading: null, ...over,
  };
}

export type FakeRun = { id: string; state: string; steps: ReturnType<typeof step>[]; [k: string]: unknown };
export function experiment(over: Partial<FakeRun> & { steps: FakeRun["steps"] }): FakeRun {
  return {
    id: "run", kind: "experiment", mode: "supervised", thread: null, state: "running", reason: null, detail: "", goal: "More fog",
    generator: { _id: "builtin", name: "Built-in" }, seed: 7, image_id: null, allowed: ["prompt", "weights"], locks: [],
    images: { used: over.steps.filter(s => s.state !== "proposed" && s.state !== "skipped").length, cap: 8 }, seconds: { used: 80, cap: 600 },
    stages: [], pick: null, held: null, unstopped: null, best: 0, asking: null, summary: null, created_at: 1, ended_at: null, ...over,
  };
}

export type RunState = {
  run: FakeRun | null;
  /** What was sent, newest last: "POST /id/pause", with its body. */
  sent: { path: string; body: Record<string, unknown> }[];
  /** The page's own draft, as it asked for a plan with it. */
  body?: object;
  plan?: object;
  /** What an action does to the run, by the end of its path. */
  on?: (action: string, body: Record<string, unknown>, run: FakeRun) => FakeRun;
  /** The run a start answers with. */
  begin?: (body: Record<string, unknown>) => FakeRun;
};

export async function answerRuns(page: Page, state: RunState) {
  await page.route(url => url.pathname.startsWith(RUNS), async route => {
    const r = route.request();
    const path = new URL(r.url()).pathname.slice(RUNS.length);
    if (path.startsWith("/findings")) return route.fallback();
    if (r.method() === "GET") {
      if (path === "/active") return route.fulfill({ json: state.run && state.run.state !== "ended" ? state.run : null });
      return state.run && path === `/${state.run.id}` ? route.fulfill({ json: state.run }) : route.fulfill({ status: 404, json: { detail: "No such run" } });
    }
    const body = (r.postDataJSON() ?? {}) as Record<string, unknown>;
    if (path === "/plan") {
      state.body = body.body as object;
      return route.fulfill({ json: { kind: "experiment", available: true, why: null, seconds_per_image: 21, vision: "ok", ...state.plan } });
    }
    state.sent.push({ path, body });
    if (path === "" || path === "/") state.run = state.begin!(body);
    else if (state.run && state.on) state.run = state.on(path.split("/").slice(2).join("/"), body, state.run);
    return route.fulfill({ json: state.run });
  });
}
