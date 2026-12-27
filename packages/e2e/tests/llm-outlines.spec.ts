import { expect, test, type Page } from "@playwright/test";
import { API, connectFakeLlm, imageByPath, resetLlm, viewerUrl } from "./helpers";

// What an AI insight points at, lifted off the picture. The outline model's
// answers are always faked in the browser, so nothing here depends on whether
// it is downloaded; the check itself comes from the fake LLM server.

type Region = [number, number, number, number];
type Check = { missed: { regions?: Region[] }[]; unwanted: { regions?: Region[] }[] };

// A white 2x2 picture: any shape does.
const MASK =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4DwQMIAICGAAAT98H+SI5tkIAAAAASUVORK5CYII=";

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});
test.afterEach(async ({ request }) => {
  await resetLlm(request);
});

/** The image view on a checked picture's insights; the regions it points at. */
async function openInsights(page: Page) {
  const img = await imageByPath(page.request, "weighted/weighted.png");
  const url = `${API}/llm/feedback/${encodeURIComponent(img._id)}`;
  if (!(await (await page.request.get(url)).json())?.missed) await page.request.post(url);
  await expect.poll(async () => ((await (await page.request.get(url)).json()) as Check | null)?.missed?.length ?? 0).toBeGreaterThan(0);
  const check = (await (await page.request.get(url)).json()) as Check;
  await page.goto(viewerUrl(img._id));
  await page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: "AI Insights" }).click();
  return [...check.missed, ...check.unwanted].flatMap((f) => f.regions ?? []);
}

/** The highlight over the big picture that is lit, not one fading out. */
const lit = (page: Page, how: string) => page.locator(`svg[data-lift="${how}"]:not(.invisible):visible`);

test("an insight lights a soft window without the outline model", async ({ page }) => {
  await page.route("**/api/v1/llm/outlines/**", (route) => route.fulfill({ json: { ready: false, outlines: [] } }));
  await openInsights(page);
  const chip = page.getByRole("button", { name: /^Locate / }).first();
  // Anywhere on its row: here, past the end of the note.
  const row = await chip.locator("xpath=ancestor::div[1]").boundingBox();
  if (!row) throw new Error("Missing row");
  await page.mouse.move(row.x + row.width - 40, row.y + row.height / 2);
  await expect(lit(page, "window")).toHaveCount(1);
  await expect(lit(page, "window")).toHaveCSS("opacity", "1");
  await expect(lit(page, "window")).toHaveCSS("pointer-events", "none");
  await page.mouse.move(0, 0);
  await expect(page.locator("svg[data-lift]:visible")).toHaveCount(0);
});

test("an insight lifts off the picture along its real outline", async ({ page }) => {
  let regions: Region[] = [];
  let clean = true;
  let send = () => {};
  const held = new Promise<void>((done) => { send = done; });
  await page.route("**/api/v1/llm/outlines/**", async (route) => {
    await held;
    // Out of order, with one of another check: they are matched by place.
    const outlines = [[0, 0, 0.01, 0.01] as Region, ...[...regions].reverse()]
      .map((box) => ({ box, bounds: clean ? box : null, mask: clean ? MASK : null }));
    await route.fulfill({ json: { ready: true, outlines } });
  });
  regions = await openInsights(page);
  expect(regions.length).toBeGreaterThan(0);

  // Soft until they arrive, then the shape.
  const chip = page.getByRole("button", { name: /^Locate / }).first();
  await chip.click();
  await expect(lit(page, "window")).toHaveCount(1);
  send();
  await expect(lit(page, "outline")).toHaveCount(1);
  await expect(lit(page, "window")).toHaveCount(0);
  const box = await lit(page, "outline").locator("image").first().boundingBox();
  const picture = await lit(page, "outline").boundingBox();
  if (!box || !picture) throw new Error("Missing outline");
  const at = [(box.x - picture.x) / picture.width, (box.y - picture.y) / picture.height];
  expect(regions.some(([l, t]) => Math.abs(l - at[0]) < 0.01 && Math.abs(t - at[1]) < 0.01)).toBe(true);

  // Pinned: it stays with the pointer away, until clicked again.
  await page.mouse.move(0, 0);
  await expect(lit(page, "outline")).toHaveCount(1);
  await chip.click();
  await page.mouse.move(0, 0);
  await expect(page.locator("svg[data-lift]:visible")).toHaveCount(0);

  // No clean outline found: the soft window stays.
  clean = false;
  // Listening first: the open tab asks by itself, maybe before the hover.
  const answered = page.waitForResponse("**/api/v1/llm/outlines/**");
  await page.reload();
  await page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: "AI Insights" }).click();
  await chip.hover();
  await answered;
  await expect(lit(page, "window")).toHaveCount(1);
});

test("Settings offers, downloads and switches the insight outlines", async ({ page, request }) => {
  const idle = { status: "idle", error: null, cancel_requested: false, done: null, total: null };
  let state: { downloaded: boolean; download: object } = { downloaded: false, download: idle };
  const posted: string[] = [];
  await page.route("**/api/v1/ai/outlines**", async (route) => route.fulfill({ json: { model: "m", enabled: true, ...state } }));
  await page.route("**/api/v1/ai/outlines/*", async (route) => {
    posted.push(route.request().url().split("/").pop()!);
    await route.fulfill({ json: { model: "m", enabled: true, ...state } });
  });
  await page.goto("/settings?section=tagging#insight-outlines");
  const part = page.locator("#settings-insight-outlines");
  await expect(part).toBeInViewport();
  await expect(part.getByText(/^Not downloaded/)).toBeVisible();
  await expect(part.getByRole("checkbox")).toHaveCount(0);

  state = { downloaded: false, download: { ...idle, status: "downloading", done: 10_000_000, total: 40_000_000 } };
  await part.getByRole("button", { name: "Download" }).click();
  await expect(part.getByText("Downloading the outline model")).toBeVisible();
  await expect(part.getByRole("progressbar")).toHaveJSProperty("value", 25);

  // It polls while downloading: the failure shows by itself.
  state = { downloaded: false, download: { ...idle, status: "error", error: "No connection" } };
  await expect(part.getByText("Download failed: No connection")).toBeVisible();
  state = { downloaded: true, download: { ...idle, status: "done" } };
  await part.getByRole("button", { name: "Retry" }).click();
  await expect(part.getByText("Downloaded", { exact: true })).toBeVisible();
  expect(posted).toEqual(["download", "download"]);

  // On unless switched off; saved with the page.
  const saved = async () => (await (await request.get(`${API}/ai/settings`)).json()).insight_outlines;
  const on = part.getByRole("checkbox", { name: /^Lift insights off the picture/ });
  await expect(on).toBeChecked();
  try {
    await part.getByText("Lift insights off the picture", { exact: true }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(saved).toBe(false);
  } finally {
    await request.post(`${API}/ai/settings`, { data: { insight_outlines: true } });
  }
  expect(await saved()).toBe(true);
});

test("Escape unpins an insight before closing the image view", async ({ page }) => {
  await page.route("**/api/v1/llm/outlines/**", route => route.fulfill({ json: { ready: false, outlines: [] } }));
  await openInsights(page);
  const url = page.url();
  const chip = page.getByRole("button", { name: /^Locate / }).first();
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("tab", { name: "AI Insights" }).focus();
  await page.mouse.move(0, 0);
  await page.keyboard.press("Escape");
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(url);
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(url);
});
