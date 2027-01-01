import { expect, test, type Page } from "@playwright/test";
import { imageByPath, viewerUrl, viewOpened } from "./helpers";

// docs/dev/e2e-scenarios.md, "Compare and the pinned image".

const view = (page: Page) => page.getByRole("region", { name: "Compare images" });
const pinned = (page: Page) => page.getByRole("group", { name: "Pinned image" });
/** The images compared, in the address. */
const compared = (page: Page) => new URL(page.url()).searchParams.getAll("image");
const loaded = (page: Page) => expect.poll(() => page.evaluate(() =>
  [...document.querySelectorAll<HTMLImageElement>("[aria-label^='Image '] img")].filter((i) => i.naturalWidth > 0).length)).toBeGreaterThan(1);

test("two images picked in the gallery are compared, with where their settings differ", async ({ page, request }) => {
  const a = await imageByPath(request, "furina/furina_41.png");
  const b = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto("/");
  await page.getByRole("button", { name: "Select images" }).click();
  const compare = page.getByRole("button", { name: "Compare", exact: true });
  await page.locator(`[data-tile-id="${a._id}"]`).click();
  // One alone has nothing to be held against.
  await expect(compare).toBeDisabled();
  await page.locator(`[data-tile-id="${b._id}"]`).click();
  await compare.click();
  await expect(view(page)).toBeVisible();
  // The first one picked leads.
  expect(compared(page)).toEqual([a._id, b._id]);
  await loaded(page);
  const diff = page.getByRole("complementary", { name: "Differences" });
  await expect(diff.getByText("Seed", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("side.png") });

  // On top of each other: a line to slide, or one at a time.
  await page.getByRole("button", { name: "Slider" }).click();
  const line = page.getByRole("slider", { name: "Slide between A and B" });
  await line.focus();
  await page.keyboard.press("ArrowRight");
  await expect(line).toHaveAttribute("aria-valuenow", "55");
  await page.screenshot({ path: test.info().outputPath("slide.png") });
  await page.getByRole("button", { name: /^Flip/ }).click();
  await expect(page.getByRole("group", { name: "Image B" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("group", { name: "Image A" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("group", { name: "Image B" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("flip.png") });
  // The zoom slider, let go of, leaves the keys to the view.
  await page.getByRole("slider", { name: "Zoom" }).click();
  await page.keyboard.press("Space");
  await expect(page.getByRole("group", { name: "Image A" })).toBeVisible();

  // Back is where it was opened from, the selection still there.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "2 selected" })).toBeVisible();
});

test("a pinned image stays on screen, and the image on screen is compared with it", async ({ page, request }) => {
  const a = await imageByPath(request, "furina/furina_41.png");
  const b = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto("/");
  await page.locator(`[data-tile-id="${a._id}"]`).hover();
  await page.keyboard.press("p");
  await expect(pinned(page)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("pin-gallery.png") });
  // On other pages, and after a reload.
  await page.goto("/discover");
  await expect(pinned(page)).toBeVisible();

  // Over another image it is one press from the comparison; over itself it is not shown.
  await page.goto("/");
  await page.locator(`[data-tile-id="${b._id}"]`).click();
  await viewOpened(page);
  const over = pinned(page).last();
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
  await expect(over).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("pin-view.png") });
  await page.keyboard.press("c");
  await expect(view(page)).toBeVisible();
  expect(compared(page)).toEqual([a._id, b._id]);
  // The arrows walk the gallery's list, the pinned one staying put.
  await page.getByRole("button", { name: "Side by side" }).click();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => compared(page)[1]).not.toBe(b._id);
  expect(compared(page)[0]).toBe(a._id);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => compared(page)).toEqual([a._id, b._id]);
  // Back to the image it was opened from.
  await page.keyboard.press("Escape");
  await viewOpened(page);

  // Dragged, it stays where it is let go, the details panel included, and
  // that press compares nothing.
  const box = (await over.boundingBox())!;
  const by = { x: 1000 - box.x, y: 250 - box.y };
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 60 + by.x, box.y + 60 + by.y, { steps: 8 });
  await page.mouse.up();
  const near = async () => { const b = (await over.boundingBox())!; return Math.abs(b.x - 1000) < 6 && Math.abs(b.y - 250) < 6; };
  await expect.poll(near).toBe(true);
  await expect(view(page)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("pin-moved.png") });
  // There on the next visit too.
  await page.reload();
  await expect.poll(near).toBe(true);

  await over.hover();
  await over.getByRole("button", { name: "Unpin" }).click();
  await expect(pinned(page)).toHaveCount(0);
});

test("with nothing pinned, Compare offers the pin through the gallery", async ({ page, request }) => {
  const a = await imageByPath(request, "furina/furina_41.png");
  const b = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto("/?q=blue_hair");
  await page.locator(`[data-tile-id="${a._id}"]`).click();
  // Its own keys, not those of the frame shown while its code loads.
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
  await page.keyboard.press("c");
  const picker = page.getByRole("dialog", { name: "Compare with" });
  await expect(picker).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("picker.png") });
  await picker.getByRole("button", { name: "Pick in the gallery" }).click();
  // The gallery, as it was left.
  await expect(page).toHaveURL(/\/\?q=blue_hair$/);
  await expect(pinned(page)).toBeVisible();
  await page.goto("/");
  await page.locator(`[data-tile-id="${b._id}"]`).hover();
  await page.keyboard.press("c");
  await expect(view(page)).toBeVisible();
  expect(compared(page)).toEqual([a._id, b._id]);
});

test("on a phone the images and their differences share the screen", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ids = await Promise.all(["furina/furina_41.png", "frieren/frieren_31.png"].map((p) => imageByPath(request, p)));
  await page.goto(`/compare?${ids.map((i) => `image=${encodeURIComponent(i._id)}`).join("&")}`);
  await expect(view(page)).toBeVisible();
  await loaded(page);
  await expect(page.getByRole("complementary", { name: "Differences" }).getByText("Seed", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("phone.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  // Pinned from here, it is in reach over another image.
  await page.getByRole("button", { name: "Keep on screen" }).first().click();
  await page.goto(viewerUrl(ids[1]._id));
  await expect(pinned(page).last()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("phone-pin.png") });
});

test("what only one image records is said to be so, not called the same", async ({ page, request }) => {
  const ids = await Promise.all(["furina/furina_41.png", "filler/filler_003.png"].map((p) => imageByPath(request, p)));
  await page.goto(`/compare?${ids.map((i) => `image=${encodeURIComponent(i._id)}`).join("&")}`);
  const partial = page.getByRole("region", { name: "Not recorded for every image" });
  await expect(partial.getByText("Recorded only for A")).toBeVisible();
  await expect(partial.getByText("Checkpoint", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Same settings" })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("partial.png") });
});

test("Compare's picker goes to the gallery from an image opened elsewhere", async ({ page }) => {
  await page.goto("/discover");
  await page.locator('a[href*="/image/"]').first().click();
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
  await page.keyboard.press("c");
  await page.getByRole("dialog", { name: "Compare with" }).getByRole("button", { name: "Pick in the gallery" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await expect(pinned(page)).toBeVisible();
});

test("differences that can't be read say so and are asked for again", async ({ page, request }) => {
  test.setTimeout(60_000);
  const ids = await Promise.all(["furina/furina_41.png", "frieren/frieren_31.png"].map((p) => imageByPath(request, p)));
  await page.route("**/api/v1/images/compare?*", (r) => r.fulfill({ status: 500, json: { detail: "no" } }));
  await page.goto(`/compare?${ids.map((i) => `image=${encodeURIComponent(i._id)}`).join("&")}`);
  const diff = page.getByRole("complementary", { name: "Differences" });
  await expect(diff.getByRole("alert")).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/api/v1/images/compare?*");
  await diff.getByRole("button", { name: "Try again" }).click();
  await expect(diff.getByText("Seed", { exact: true })).toBeVisible();
});

test("on Generate with no ComfyUI connected the pinned image floats", async ({ page, request }) => {
  const a = await imageByPath(request, "furina/furina_41.png");
  await page.addInitScript((id) => localStorage.setItem("moire.compare.pin", JSON.stringify({ id })), a._id);
  await page.route("**/api/v1/generate/status", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), configured: false } });
  });
  await page.goto("/generate");
  await expect(page.getByText("Connect ComfyUI")).toBeVisible();
  await expect(page.getByRole("group", { name: "Pinned image" })).toBeVisible();
});

test("a remix's original leaves the screen when another recipe takes its place", async ({ page, request }) => {
  const a = await imageByPath(request, "furina/furina_41.png");
  await page.goto("/");
  await page.evaluate((id) => {
    localStorage.setItem("moire.compare.pin", JSON.stringify({ id, remix: true }));
    localStorage.setItem("moire.generate.draft", JSON.stringify({ prompt: "1girl", remix: { image: id, seed: null } }));
  }, a._id);
  await page.goto("/generate");
  const docked = page.getByRole("region", { name: "Pinned image" });
  await expect(docked).toBeVisible();
  // As a batch's Edit and queue leaves it. Away from Generate first: still
  // settling, it would save its own draft over this one.
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("moire.generate.draft", JSON.stringify({ prompt: "garden" })));
  await page.goto("/generate");
  await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue("garden");
  await expect(docked).toHaveCount(0);
});
