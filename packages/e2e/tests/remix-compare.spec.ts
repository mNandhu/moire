import { expect, test, type Page } from "@playwright/test";
import { API, imageByPath, viewerUrl } from "./helpers";

// docs/dev/e2e-scenarios.md, "Compare and the pinned image". Runs after
// generate-run.spec.ts, which sets the output folder and passes the test run.

const compared = (page: Page) => new URL(page.url()).searchParams.getAll("image");

test("a remixed image stays beside what comes of it, and each output is compared with it", async ({ page, request }) => {
  test.setTimeout(90_000);
  const view = page.getByRole("region", { name: "Compare images" });
  const original = (await imageByPath(request, "furina/furina_41.png"))._id;
  await page.goto(viewerUrl(original));
  await page.getByRole("button", { name: /^Remix/ }).click();
  const target = page.getByRole("option").first();
  await target.or(page.getByText("Remixing an image")).first().waitFor();
  if (await target.isVisible()) await target.click();
  await expect(page.getByText("Remixing an image")).toBeVisible();

  // At the head of the output column, not floating over the page.
  const output = page.getByRole("complementary", { name: "Output" });
  const pin = output.getByRole("region", { name: "Pinned image" });
  await expect(pin.getByText("Original")).toBeVisible();
  await expect(page.getByRole("group", { name: "Pinned image" })).toHaveCount(0);

  // Earlier specs leave batches in the column.
  const clear = output.getByRole("button", { name: "Clear output", exact: true });
  await expect(clear).toBeVisible({ timeout: 30_000 });
  await clear.click();
  await page.getByRole("spinbutton", { name: "Images", exact: true }).fill("2");
  await page.getByRole("button", { name: /^Queue 2 images/ }).click();
  // The column shows a batch's images one at a time.
  await expect(output.getByRole("tablist", { name: "Images in this batch" }).getByRole("tab")).toHaveCount(2, { timeout: 30_000 });
  const tile = output.locator("[aria-keyshortcuts]");
  await expect(tile).toHaveCount(1, { timeout: 60_000 });
  // Both in the library: the first can be stepped to from the last.
  await expect.poll(async () => {
    const [b] = await (await request.get(`${API}/generate/batches?limit=1`)).json();
    return b.images;
  }, { timeout: 30_000 }).toBe(2);
  await page.screenshot({ path: test.info().outputPath("docked.png") });

  // From the pin: against the newest. The arrows walk the column.
  await pin.getByRole("button", { name: "Compare with the latest image" }).click();
  await expect(view).toBeVisible();
  const [a, latest] = compared(page);
  expect(a).toBe(original);
  await expect(page.getByRole("complementary", { name: "Differences" }).getByText("Seed", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("remix-compare.png") });
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => compared(page)[1]).not.toBe(latest);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/generate$/);

  // From a tile, by its button and its key.
  await tile.hover();
  await tile.getByRole("button", { name: "Compare with the pinned image" }).click();
  await expect(view).toBeVisible();
  expect(compared(page)[0]).toBe(original);
  await page.keyboard.press("Escape");
  await tile.focus();
  await page.keyboard.press("c");
  await expect(view).toBeVisible();
  expect(compared(page)[0]).toBe(original);
  const made = compared(page)[1];

  // Dragged out of the column, it floats where it is let go, and goes back.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/generate$/);
  const floating = page.getByRole("group", { name: "Pinned image" });
  const head = (await pin.getByText("Original").boundingBox())!;
  await page.mouse.move(head.x + 20, head.y + 8);
  await page.mouse.down();
  await page.mouse.move(520, 300, { steps: 10 });
  await expect(floating).toBeVisible();
  await page.mouse.move(420, 260, { steps: 5 });
  await page.mouse.up();
  await expect(pin).toHaveCount(0);
  await page.waitForTimeout(300);
  const at = (await floating.boundingBox())!;
  expect(Math.abs(at.x + at.width / 2 - 420)).toBeLessThan(8);
  await page.screenshot({ path: test.info().outputPath("undocked.png") });
  await floating.hover();
  await floating.getByRole("button", { name: "Back to the output column" }).click();
  await expect(pin).toBeVisible();

  // Detached by its button, it floats where it last did.
  await pin.getByRole("button", { name: "Detach" }).click();
  await expect(pin).toHaveCount(0);
  await expect.poll(async () => Math.round((await floating.boundingBox())!.x)).toBe(Math.round(at.x));
  await floating.hover();
  await floating.getByRole("button", { name: "Back to the output column" }).click();
  await expect(pin).toBeVisible();

  // An output knows what it was remixed from, with nothing pinned.
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(pin).toHaveCount(0);
  await page.goto(viewerUrl(made));
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("region", { name: "Remixed from" }).getByRole("button").click();
  await expect.poll(() => compared(page)).toEqual([original, made]);

  // In a conversation, and on a phone, the pin floats instead.
  await page.goto("/generate");
  await page.evaluate((id) => localStorage.setItem("moire.compare.pin", JSON.stringify({ id })), original);
  await page.goto("/generate?mode=conversation");
  await expect(page.getByRole("group", { name: "Pinned image" })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("conversation.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/generate");
  await expect(page.getByRole("group", { name: "Pinned image" })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("phone-generate.png") });
});
