import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, COMFY_OUT, inBatchRow, viewerUrl } from "./helpers";

// A real run, end to end, on the fake ComfyUI: it saves small PNGs into the
// sandbox folder set as Generate's output folder, and Moiré indexes them.
test("a Generate run lands its images in the output library", async ({ page, request }) => {
  test.setTimeout(120_000);
  const comfy_out = COMFY_OUT;

  const stored = (await (await request.get(`${API}/generate/comfyui`)).json()) as Record<string, string | null>;
  await page.goto("/settings?section=comfyui");
  // The boxes render empty and take the stored values once they load: typed
  // before that, the load overwrites it. The address (set at onboarding)
  // shows when they have.
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue(stored.address ?? "");
  expect(stored.address).toBeTruthy();
  // The fake runs on this machine and saves into comfy_out: that folder is
  // both the output library and ComfyUI's own output root, so finished
  // images are linked where they are.
  for (const [name, key] of [
    ["Output folder", "output_path"],
    ["ComfyUI saves to", "output_root"],
  ] as const) {
    const box = page.getByRole("textbox", { name });
    const save = box.locator("xpath=following-sibling::button[1]");
    await expect(box).toHaveValue(stored[key] ?? "");
    await box.fill(comfy_out);
    // Save is enabled only when the value changed. Wait on the save itself:
    // Save is also disabled while any save is in flight, so the next box's
    // Save reads disabled before this one lands.
    if ((stored[key] ?? "") !== comfy_out) {
      await expect(save).toBeEnabled();
      const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `${API}/generate/comfyui`);
      await save.click();
      expect((await saved).ok()).toBeTruthy();
    }
    await expect(save).toBeDisabled();
  }
  await expect
    .poll(async () => (await (await request.get(`${API}/generate/comfyui`)).json()).output_root)
    .toBe(comfy_out);

  await page.goto("/generate");
  await page.getByLabel("Prompt", { exact: true }).fill("1girl, smile, garden");
  await page.getByRole("spinbutton", { name: "Images", exact: true }).fill("2");
  await page.getByRole("button", { name: "Fewer Images" }).click();
  await page.getByRole("button", { name: "More Images" }).click();
  await expect(page.getByRole("spinbutton", { name: "Images", exact: true })).toHaveValue("2");

  // The batch name: renamed on Enter, Escape keeps it, the auto name comes back.
  await page.getByRole("button", { name: "Rename batch" }).click();
  await page.getByRole("textbox", { name: "Batch name" }).fill("Garden test");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Garden test", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Rename batch" }).click();
  await page.getByRole("textbox", { name: "Batch name" }).fill("Dropped");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Garden test", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Rename batch" }).click();
  await page.getByRole("button", { name: "Use auto name" }).click();
  await expect(page.getByText("Garden test", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Test run" }).click();
  const run = page.getByRole("button", { name: "Queue 2 images" });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  const queued = page.waitForResponse((r) => r.request().method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
  await run.click();
  const batch: { _id: number } = await (await queued).json();

  const output = page.getByRole("complementary", { name: "Output" });
  await expect(output).not.toContainText("Nothing in queue");
  await expect
    .poll(
      async () => {
        const libs = await (await request.get(`${API}/libraries`)).json();
        const out = libs.find((l: { path: string }) => l.path === comfy_out);
        return out?.indexed_count ?? 0;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBeGreaterThanOrEqual(2);

  // The batch page renames on Enter and keeps the name on Escape.
  await page.goto(`/generations/${batch._id}`);
  await page.getByRole("button", { name: "Rename batch" }).click();
  await page.getByRole("textbox", { name: "Batch name" }).fill("Garden, renamed");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Garden, renamed/ })).toBeVisible();
  await page.getByRole("button", { name: "Rename batch" }).click();
  await page.getByRole("textbox", { name: "Batch name" }).fill("Dropped");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("heading", { name: /Garden, renamed/ })).toBeVisible();
});

type BatchDoc = { requests: { outputs: { image_id: string; in_library: boolean }[] }[] };

/** A batch's images, once every one is in the library. */
async function batchImages(request: APIRequestContext, id: number, count: number): Promise<string[]> {
  let ids: string[] = [];
  await expect
    .poll(
      async () => {
        const b: BatchDoc = await (await request.get(`${API}/generate/batches/${id}`)).json();
        const outs = b.requests.flatMap((q) => q.outputs);
        ids = outs.map((o) => o.image_id);
        return outs.filter((o) => o.in_library).length;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBe(count);
  return ids;
}

// Runs after the test above, which set the output folder. The report: a
// second Queue press of the same prompt, queued while the first still ran,
// showed in the first one's "This batch" strip but not on its batch page.
test("a second Queue press of the same prompt is its own batch", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  await page.goto("/generate");
  await page.getByLabel("Prompt", { exact: true }).fill("1girl, batch strip, park");
  const images = page.getByRole("spinbutton", { name: "Images", exact: true });
  const queue = async (n: number): Promise<number> => {
    await images.fill(String(n));
    const run = page.getByRole("button", { name: `Queue ${n} image${n === 1 ? "" : "s"}` });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    const queued = page.waitForResponse((r) => r.request().method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
    await run.click();
    return ((await (await queued).json()) as { _id: number })._id;
  };
  const first = await queue(2);
  const second = await queue(1);
  const [a, b] = await batchImages(request, first, 2);
  const [c] = await batchImages(request, second, 1);

  // The first batch's strip holds its own two images, and names its page.
  await page.goto(viewerUrl(a));
  await page.getByRole("tab", { name: /^Generation/ }).click();
  const strip = page.getByRole("group", { name: "This batch" });
  await expect(strip.getByRole("link")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "This batch", exact: true })).toHaveAttribute("href", `/generations/${first}`);

  // Under the feed's filmstrip, a row of the batch; the feed shows the batch
  // as one tile. Down takes the arrows into the batch's row, up back out.
  const fileName = (id: string) => id.split(/[\\/]/).pop()!;
  const feedRow = page.getByRole("navigation", { name: "Filmstrip", exact: true });
  const batchRow = page.getByRole("navigation", { name: "Batch filmstrip" });
  await expect(batchRow.getByRole("button")).toHaveCount(2);
  await expect(feedRow.getByRole("button", { name: fileName(a), exact: true })).toBeVisible();
  await expect(feedRow.getByRole("button", { name: fileName(b), exact: true })).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => new URL(page.url()).searchParams.get("group_id")).toBe(`batch:${first}`);
  await inBatchRow(page);
  await expect(batchRow.getByRole("button", { name: fileName(a), exact: true })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => new URL(page.url()).searchParams.get("group_id")).toBeNull();
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(`/image/${a}`);

  // By finger: up goes to the batch's row first, then brings the details; down
  // puts them away, then goes back to the feed. With the details at the side
  // (a tablet), up and down only change rows.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    const page = await touch.newPage();
    const client = await touch.newCDPSession(page);
    const batchRow = page.getByRole("navigation", { name: "Batch filmstrip" });
    const swipe = async (dy: number, x = 195, y = dy < 0 ? 420 : 150) => {
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (dy * i) / 8 }] });
      }
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const scope = () => new URL(page.url()).searchParams.get("group_id");
    await page.goto(viewerUrl(a));
    const show = page.getByRole("button", { name: "Show details" });
    await expect(batchRow.getByRole("button")).toHaveCount(2);
    await swipe(-250);
    await expect.poll(scope).toBe(`batch:${first}`);
    await expect(show).toBeVisible();
    await swipe(-250);
    await expect(page.getByRole("button", { name: "Raise details" })).toBeInViewport();
    await swipe(500);
    await expect(show).toBeVisible();
    expect(scope()).toBe(`batch:${first}`);
    await swipe(250);
    await expect.poll(scope).toBeNull();
    // Starting on the rows themselves, too.
    const row = (await batchRow.boundingBox())!;
    await swipe(-250, 195, row.y + 5);
    await expect.poll(scope).toBe(`batch:${first}`);
    await expect(show).toBeVisible();
    // Hiding the filmstrip leaves the batch: nothing would say the view is in
    // it. Hidden, a swipe up is the details' alone.
    await page.getByRole("button", { name: "Hide filmstrip" }).click();
    await expect.poll(scope).toBeNull();
    await swipe(-250);
    await expect(page.getByRole("button", { name: "Raise details" })).toBeInViewport();
    expect(scope()).toBeNull();
    await swipe(500);
    await page.getByRole("button", { name: "Show filmstrip" }).click();
    await expect(batchRow.getByRole("button")).toHaveCount(2);

    await page.setViewportSize({ width: 820, height: 1100 });
    await page.goto(viewerUrl(a));
    await expect(batchRow.getByRole("button")).toHaveCount(2);
    await swipe(-250);
    await expect.poll(scope).toBe(`batch:${first}`);
    await swipe(-250);
    await swipe(250);
    await expect.poll(scope).toBeNull();
    await expect(show).toBeVisible();
  } finally {
    await touch.close();
  }

  // Settings, Appearance can put the batch in the feed row instead: no row
  // under it, the batch's images side by side in the feed, underlined. The
  // old Image View tab's link lands there.
  await page.goto("/settings?section=image-view");
  await expect(page).toHaveURL(/section=appearance#image-view$/);
  await page.getByText("In the feed", { exact: true }).click();
  await expect(page.getByRole("radio", { name: /^In the feed/ })).toBeChecked();
  await page.goto(viewerUrl(a));
  await expect(feedRow.getByRole("button", { name: fileName(b), exact: true })).toBeVisible();
  await expect(feedRow.getByRole("button", { name: fileName(a), exact: true })).toBeVisible();
  await expect(batchRow).toHaveCount(0);
  await page.goto("/settings?section=appearance");
  await page.getByText("Own row", { exact: true }).click();

  // The second is alone in its batch: no strip, though the prompt is the same.
  const read = page.waitForResponse((r) => new URL(r.url()).searchParams.get("group_id") === `batch:${second}`);
  await page.goto(viewerUrl(c));
  await page.getByRole("tab", { name: /^Generation/ }).click();
  await read;
  await expect(strip).toHaveCount(0);
  await expect(batchRow).toHaveCount(0);

  // The gallery stacks each Queue press apart too, and its stack opens in the
  // image view, not on a page of the batch alone.
  await page.goto("/?group=1");
  const tile = (id: string) => page.locator(`[data-tile-id="${id}"]`);
  const stack = tile(a).or(tile(b));
  await expect(stack.getByRole("img", { name: "2 variations in this batch" })).toBeVisible();
  await expect(tile(c)).toBeVisible();
  await expect(tile(c).getByRole("img", { name: /variations in this batch/ })).toHaveCount(0);

  // A batch on its own by its link: its back control says where it goes, and
  // goes there.
  await page.goto(`/?group=1&group_id=batch:${first}`);
  await expect(page.getByRole("heading", { name: "Batch Images" })).toBeVisible();
  await expect(page.locator("[data-tile-index]")).toHaveCount(2);
  // Grouping is still on inside the stack, and the toggle says so.
  await expect(page.getByRole("button", { name: "Group batches" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Back to All Images" }).click();
  await expect(page.getByRole("heading", { name: "All Images" })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("group_id")).toBeNull();
  expect(new URL(page.url()).searchParams.get("group")).toBe("1");
});
