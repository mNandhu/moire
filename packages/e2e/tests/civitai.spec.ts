import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, COMFY_PORT } from "./helpers";

// CivitAI is the fake one (servers/fake_civitai.py): Harbour Light (seven
// versions) and Night Tram (nothing safe to show) for Illustrious, Paper
// Boats for Anima, and the Ink Wash LoRA.
const FAKE = `http://127.0.0.1:${COMFY_PORT}/civitai/fake/asked`;
const turn = async (request: APIRequestContext, enabled: boolean) =>
  expect((await request.put(`${API}/civitai`, { data: { enabled } })).ok()).toBeTruthy();
const filter = async (request: APIRequestContext, max_level: string | null) =>
  expect((await request.post(`${API}/sensitivity`, { data: { max_level } })).ok()).toBeTruthy();
const card = (page: Page, name: string) => page.getByRole("link", { name: new RegExp(name) });

test.afterEach(async ({ request }) => {
  await filter(request, null);
  await request.put(`${API}/civitai/links`, { data: { kind: "checkpoint", name: "illustriousXL_v01", version_id: null } });
  await turn(request, false);
});

test("CivitAI is off until its switch in Settings is on, and asks nothing before", async ({ page, request }) => {
  await turn(request, false);
  await page.goto("/models");
  await expect(card(page, "illustriousXL_v01")).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Models from" })).toHaveCount(0);
  await page.goto("/models/civitai/1");
  await expect(page.getByText("CivitAI is turned off")).toBeVisible();
  expect(await (await request.get(FAKE)).json()).toEqual([]);
  await page.getByRole("link", { name: "CivitAI settings" }).click();
  await page.getByRole("switch", { name: "Browse CivitAI in Models" }).click();
  await expect(page.getByRole("switch", { name: "Browse CivitAI in Models" })).toBeChecked();
  await page.getByRole("link", { name: "Models", exact: true }).click();
  await page.getByRole("radio", { name: "CivitAI" }).click();
  // Whichever base model the installed checkpoints are of most comes first.
  await expect(card(page, "Harbour Light|Paper Boats").first()).toBeVisible();
});

test("the catalogue lists by base model, kind and name, and follows the sensitivity filter", async ({ page, request }) => {
  await turn(request, true);
  await filter(request, "general");
  await page.goto("/models?from=civitai&base=Illustrious");
  await expect(card(page, "Harbour Light")).toContainText("1.7M");
  await expect(card(page, "Harbour Light")).toContainText("lamp_maker");
  await expect(card(page, "Harbour Light")).toContainText("50.0 MB");
  await expect(card(page, "Paper Boats")).toHaveCount(0);
  await expect(card(page, "Night Tram")).toHaveCount(0);
  // CivitAI has no workflows.
  await expect(page.getByRole("tab", { name: "Workflows" })).toHaveCount(0);
  await page.getByRole("button", { name: "Anima", exact: true }).click();
  await expect(card(page, "Paper Boats")).toBeVisible();
  await page.getByRole("tab", { name: "LoRAs" }).click();
  await expect(card(page, "Ink Wash")).toBeVisible();
  await page.getByRole("tab", { name: "Checkpoints" }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("textbox", { name: "Search CivitAI" }).fill("boats");
  await expect(card(page, "Harbour Light")).toHaveCount(0);
  await expect(card(page, "Paper Boats")).toBeVisible();
  await page.getByRole("radio", { name: "Installed" }).click();
  await expect(card(page, "illustriousXL_v01")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Workflows" })).toBeVisible();
});

test("going back to the catalogue finds the search and the place it was left at", async ({ page, request }) => {
  await turn(request, true);
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto("/models?from=civitai&base=all");
  const box = page.getByRole("textbox", { name: "Search CivitAI" });
  // The list's scroller; `to` scrolls it.
  const top = (to?: number) => card(page, "Paper Boats").evaluate((el, to) => {
    let p = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement!;
    if (to !== undefined) p.scrollTop = to;
    return p.scrollTop;
  }, to);
  const searched = async () => ((await (await request.get(FAKE)).json()) as string[]).filter((q) => q.includes("query=a")).length;
  await box.fill("a");
  await expect(page).toHaveURL(/q=a/);
  await expect.poll(searched).toBeGreaterThan(0);
  await expect(card(page, "Paper Boats")).toBeVisible();
  for (const leave of [() => page.goBack(), () => page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "CivitAI" }).click()]) {
    const was = await top(99_999);
    expect(was).toBeGreaterThan(50);
    await card(page, "Paper Boats").click();
    await expect(page.getByRole("heading", { name: "Paper Boats", level: 2 })).toBeVisible();
    const before = await searched();
    await leave();
    await expect(card(page, "Paper Boats")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Search CivitAI" })).toHaveValue("a");
    await expect.poll(async () => Math.abs((await top()) - was)).toBeLessThan(3);
    // Nothing is asked again.
    expect(await searched()).toBe(before);
  }
  // Opened anew, it starts over.
  await page.goto("/models?from=civitai");
  await expect(page.getByRole("textbox", { name: "Search CivitAI" })).toHaveValue("");
});

test("a model's page: its versions, its description, and an image with what it was made with", async ({ page, request }) => {
  await turn(request, true);
  await filter(request, "general");
  await page.goto("/models/civitai/1");
  await expect(page.getByRole("heading", { name: "Harbour Light", level: 2 })).toBeVisible();
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details).toContainText("1,080");
  await expect(details.getByRole("region", { name: "Trigger words" })).toContainText("harbour_light, soft glow");
  await page.getByRole("tab", { name: "v7.0" }).click();
  await expect(details).toContainText("1,070");
  await page.getByRole("button", { name: "All versions" }).click();
  await page.getByRole("option", { name: /v2\.0/ }).click();
  await expect(page.getByRole("tab", { name: "v2.0" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/version=102/);
  // Its maker's words, none of their markup.
  const about = page.getByRole("region", { name: "About this model" });
  await expect(about.getByRole("heading", { name: "How to use" })).toBeVisible();
  await expect(about.getByRole("link")).toHaveText(/^example\.com\/…/);
  await expect(about.locator("img")).toHaveCount(0);
  await about.getByRole("button", { name: "Show more" }).click();
  await expect(about.getByRole("button", { name: "Show less" })).toBeVisible();

  const images = page.getByRole("region", { name: "Images", exact: true });
  await images.getByRole("button", { name: "Image by painter_1", exact: true }).click();
  const view = page.getByRole("dialog", { name: "CivitAI image" });
  await expect(view).toContainText("scenery, lighthouse, take 1");
  await expect(view.getByRole("region", { name: "Made with" })).toContainText("Ink Wash");
  await expect(view.getByRole("region", { name: "Made with" })).toContainText("LoRA · v1 · 0.8");
  await expect(view.getByRole("region", { name: "Settings" })).toContainText("Euler a");
  await page.keyboard.press("ArrowRight");
  await expect(view).toContainText("take 2");
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  // The next page comes in as it is scrolled to; what the filter hides doesn't.
  await images.getByRole("button", { name: "Image by painter_24" }).scrollIntoViewIfNeeded();
  await expect(images.getByRole("button", { name: "Image by painter_10", exact: true })).toHaveCount(0);
});

test("an installed checkpoint is found on CivitAI, then used from there", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/models/checkpoints/illustriousxl_v01");
  await page.getByRole("button", { name: "Find on CivitAI" }).click();
  const dialog = page.getByRole("dialog", { name: "Find on CivitAI" });
  const box = dialog.getByRole("textbox", { name: "Name or CivitAI address" });
  await box.fill("harbour");
  await dialog.getByRole("button", { name: /Harbour Light/ }).click();
  await dialog.getByRole("button", { name: "v7.0" }).click();
  const link = page.getByRole("region", { name: "CivitAI" });
  await expect(link).toContainText("v7.0");
  // By its address instead.
  await link.getByRole("button", { name: "Change" }).click();
  await box.fill("https://civitai.com/models/1/harbour-light?modelVersionId=108");
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await expect(link).toContainText("v8.0");
  await link.getByRole("link", { name: "Harbour Light" }).click();
  await expect(page.getByRole("tab", { name: "v8.0 Installed" })).toBeVisible();
  await page.getByRole("button", { name: "Use in Generate" }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("button", { name: "Checkpoint", exact: true })).toContainText("illustriousXL_v01");
  await page.goto("/models?from=civitai&base=Illustrious");
  await expect(card(page, "Harbour Light")).toContainText("Installed:v8.0");
});

test("an image's prompt, models and settings go to Generate, a model not installed yet with what it takes to download", async ({ page, request }) => {
  await turn(request, true);
  await filter(request, "general");
  await page.goto("/models/civitai/1");
  const image = page.getByRole("button", { name: "Image by painter_1", exact: true });
  await image.scrollIntoViewIfNeeded();
  await image.click();
  await page.getByRole("button", { name: "Use everything" }).click();
  await expect(page).toHaveURL(/\/generate/);
  const prompt = page.getByRole("combobox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("scenery, lighthouse, take 1");
  // The page opens at its top, whatever the last one was scrolled to.
  await expect(page.getByText("From a CivitAI image")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("switch", { name: "Use Ink Wash v1" })).toBeChecked();
  await expect(page.getByText("Not installed, 50.0 MB").first()).toBeAttached();
  await expect(page.getByRole("spinbutton", { name: "Ink Wash v1 strength value" })).toHaveValue("0.8");
  await expect(page.getByRole("button", { name: "Sampling" })).toContainText("19 steps · CFG 4");
  // Still there after a reload, until cleared.
  await page.reload();
  await expect(page.getByText("by painter_1")).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).first().click();
  await expect(page.getByText("From a CivitAI image")).toHaveCount(0);

  // The prompt alone leaves the rest as it was.
  await page.goto("/models/civitai/1");
  await page.getByRole("button", { name: "Image by painter_2", exact: true }).click();
  await page.getByRole("button", { name: "Use prompt only" }).click();
  await expect(prompt).toHaveValue("scenery, lighthouse, take 2");
  await expect(page.getByRole("switch", { name: "Use Ink Wash v1" })).toBeChecked();
});

test("a model that isn't installed is used from its page all the same", async ({ page, request }) => {
  await turn(request, true);
  await filter(request, "general");
  await page.goto("/models/civitai/3");
  await page.getByRole("button", { name: /^Use in Generate/ }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("button", { name: "Checkpoint", exact: true })).toContainText("Paper Boats v1");
  await expect(page.getByText("Not installed, 50.0 MB").first()).toBeAttached();
});
