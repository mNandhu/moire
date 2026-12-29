import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));

// Ports away from `pnpm dev` (8000/5173) and the dev-tools sandbox (8010/8190/5180).
// E2E_BACKEND_PORT / E2E_COMFY_PORT / E2E_LLM_PORT move them, so a second checkout's run
// (a worktree) can go at the same time as this one.
export const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT) || 8020;
export const COMFY_PORT = Number(process.env.E2E_COMFY_PORT) || 8191;
export const LLM_PORT = Number(process.env.E2E_LLM_PORT) || 8192;
/** Seconds the fake ComfyUI takes per prompt; a spec that slows it puts this back. */
export const FAKE_COMFY_RUN = 0.3;

/** Wiped and laid out on every run by `servers/start_backend.py`. */
export const SANDBOX_DIR = path.resolve(here, `../.sandbox${process.env.E2E_HALF ? `-${process.env.E2E_HALF}` : ""}`);
/** Where the fake ComfyUI saves; Generate's output folder in the specs. */
export const COMFY_OUT = path.join(SANDBOX_DIR, "comfy-out");
/** The tagger model cache: kept between runs, outside the wiped sandbox. */
export const MODEL_CACHE_DIR = process.env.E2E_MODEL_CACHE_DIR || path.resolve(here, "../.models");

type Manifest = { images: number; dir: string };
let manifest: Manifest | undefined;

/** What `servers/start_backend.py` laid out: test_images plus filler, more
 * than one feed page. Read once the server has started. */
export function sandbox(): Manifest {
  manifest ??= JSON.parse(readFileSync(path.join(SANDBOX_DIR, "manifest.json"), "utf8")) as Manifest;
  return manifest;
}

export const API = "/api/v1";

type Library = { _id: string; path: string; scanning?: boolean; indexed_count?: number };

export async function libraries(request: APIRequestContext): Promise<Library[]> {
  const res = await request.get(`${API}/libraries`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

/** Wait until no library is scanning and every image is indexed. */
export async function waitForScan(request: APIRequestContext, count = sandbox().images) {
  await expect
    .poll(
      async () => {
        const libs = await libraries(request);
        if (libs.some((l) => l.scanning)) return -1;
        return libs.reduce((n, l) => n + (l.indexed_count ?? 0), 0);
      },
      { timeout: 90_000, intervals: [500, 1000] },
    )
    .toBe(count);
}

type FeedRow = { _id: string; score?: number };

/** A fixture image by a piece of its path, e.g. "weighted/weighted.png". */
export async function imageByPath(request: APIRequestContext, part: string): Promise<FeedRow> {
  // The most one page gives: a whole run adds hundreds above the fixtures.
  const res = await request.get(`${API}/images?limit=1000`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const found = ((body.items ?? body) as FeedRow[]).find((i) => i._id.includes(part));
  if (!found) throw new Error(`no fixture image matching ${part}`);
  return found;
}

export const viewerUrl = (id: string) => `/image/${encodeURIComponent(id)}`;

/** One image's full row (tags included). */
export async function imageById(request: APIRequestContext, id: string): Promise<{ tags: string[]; score?: number; gen?: { seed?: number } }> {
  const res = await request.get(`${API}/images/${encodeURIComponent(id)}`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

/** An image view opened and on screen, its keys bound (its code may still be
 * loading when the address says so). */
export async function viewOpened(page: Page) {
  await expect(page).toHaveURL(/\/image\//);
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
}

/** The arrows are in the batch's row: it is lit, where on the feed it is dim. */
export async function inBatchRow(page: Page) {
  await expect(page.getByRole("navigation", { name: "Batch filmstrip" })).toHaveCSS("opacity", "1");
}

/** No LLM connection saved: every profile removed, the environment's in use. */
export async function resetLlm(request: APIRequestContext) {
  const info = await (await request.get(`${API}/llm/connection`)).json();
  for (const p of info.profiles ?? []) await request.delete(`${API}/llm/connection/profiles/${p.id}`);
}

/** The fake LLM server (`servers/fake_llm_server.py`). */
export const FAKE_LLM = `http://127.0.0.1:${LLM_PORT}`;

/** No conversation on the server: every browser of the run lists the same
 * ones, so a spec would meet those of the specs before it. */
export async function resetConversations(request: APIRequestContext) {
  const rows = (await (await request.get(`${API}/llm/conversations`)).json()) as { key: string }[];
  for (const r of rows) await request.delete(`${API}/llm/conversations/${r.key}`);
}

/** The fake LLM put back to its defaults and saved as the one connection,
 * with no conversations yet. */
export async function connectFakeLlm(request: APIRequestContext) {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetConversations(request);
  await resetLlm(request);
  const saved = await request.put(`${API}/llm/connection`, {
    data: { provider: "openai_compatible", base_url: `${FAKE_LLM}/v1`, model: "fake-vision", api_key: "" },
  });
  expect(saved.ok()).toBeTruthy();
  const status = await (await request.get(`${API}/llm/status?fresh=true`)).json();
  expect(status).toMatchObject({ ok: true, vision: true });
}

/** The schema names the fake LLM was asked for, newest last. */
export async function fakeLlmCalls(request: APIRequestContext): Promise<string[]> {
  return (await request.get(`${FAKE_LLM}/fake/calls`)).json();
}

/** The images the fake LLM was sent, a request each (data URLs), newest last
 * (an answer can take several requests, and the probe's own is left out). */
export async function fakeLlmImages(request: APIRequestContext): Promise<string[][]> {
  return (await request.get(`${FAKE_LLM}/fake/images`)).json();
}

/** The files of images added to conversations, as the server keeps them. */
export function conversationImageFiles(): string[] {
  const root = path.join(SANDBOX_DIR, "home/data/thumbs/_conversations");
  return existsSync(root) ? readdirSync(root, { recursive: true }).map(String).filter((f) => f.includes(".webp")) : [];
}

/** A picture nobody has: a plain lamp on a wall, drawn in the page (PNG). */
export async function drawnImage(page: Page, width = 900, height = 1200): Promise<Buffer> {
  const url = await page.evaluate(([w, h]) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const draw = canvas.getContext("2d")!;
    const wall = draw.createLinearGradient(0, 0, w, h);
    wall.addColorStop(0, "#31506b");
    wall.addColorStop(1, "#d8a25e");
    draw.fillStyle = wall;
    draw.fillRect(0, 0, w, h);
    draw.fillStyle = "#ffe9b0";
    draw.beginPath();
    draw.arc(w / 2, h / 3, w / 6, 0, 7);
    draw.fill();
    draw.fillStyle = "#1d2630";
    draw.fillRect(w / 2 - 12, h / 3 + w / 6, 24, h / 2);
    return canvas.toDataURL("image/png");
  }, [width, height]);
  return Buffer.from(url.split(",")[1], "base64");
}

/** `image` pasted into the message box, or dropped on the conversation. */
export async function giveImage(page: Page, how: "paste" | "drop", image: Buffer | null, types: Record<string, string> = {}) {
  const data = await page.evaluateHandle(([base64, extra]) => {
    const dt = new DataTransfer();
    if (base64) dt.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], "picture.png", { type: "image/png" }));
    for (const [type, text] of Object.entries(extra)) dt.setData(type, text);
    return dt;
  }, [image?.toString("base64") ?? "", types] as const);
  if (how === "drop") {
    const log = page.getByRole("region", { name: "Conversation history" });
    await log.dispatchEvent("dragover", { dataTransfer: data });
    await expect(page.getByText("Drop images")).toBeVisible();
    await log.dispatchEvent("drop", { dataTransfer: data });
    await expect(page.getByText("Drop images")).toHaveCount(0);
  } else {
    await page.getByLabel("Message", { exact: true }).evaluate((box, clipboardData) => {
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, data);
  }
}

/** Leaves only `parts` on in the open Use image panel, and takes them. */
export async function takeParts(page: Page, ...parts: string[]) {
  const panel = page.getByRole("dialog", { name: "Use image" });
  for (const chip of await panel.locator("[aria-pressed]").all()) {
    if ((await chip.getAttribute("aria-pressed")) === "true") await chip.click();
  }
  await expect(panel.getByRole("button", { name: "Use", exact: true })).toBeDisabled();
  for (const part of parts) await panel.getByRole("button", { name: part, exact: true }).click();
  await panel.getByRole("button", { name: "Use", exact: true }).click();
}
