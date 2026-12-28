import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, COMFY_PORT } from "./helpers";

// CivitAI is the fake one (servers/fake_civitai.py): Harbour Light (seven
// versions) and Night Tram (nothing safe to show) for Illustrious, Paper
// Boats for Anima, the Ink Wash LoRA, and Illustrious XL, which goes by the
// name of an installed file.
const FAKE = `http://127.0.0.1:${COMFY_PORT}/civitai/fake/asked`;
const turn = async (request: APIRequestContext, enabled: boolean) =>
  expect((await request.put(`${API}/civitai`, { data: { enabled } })).ok()).toBeTruthy();
const filter = async (request: APIRequestContext, max_level: string | null) =>
  expect((await request.post(`${API}/sensitivity`, { data: { max_level } })).ok()).toBeTruthy();
const card = (page: Page, name: string) => page.getByRole("link", { name: new RegExp(name) });

const search = (page: Page) => page.getByRole("combobox", { name: "Search CivitAI" });
const searchFor = async (page: Page, words: string) => {
  await search(page).fill(words);
  await search(page).press("Enter");
};
const filters = (page: Page) => page.getByRole("complementary", { name: "Filters" });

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
  await page.goto("/models?from=civitai&base=Illustrious&sort=downloads");
  await expect(card(page, "Harbour Light")).toContainText("1.7M");
  await expect(card(page, "Harbour Light")).toContainText("lamp_maker");
  await expect(card(page, "Harbour Light")).toContainText("50.0 MB");
  await expect(card(page, "Paper Boats")).toHaveCount(0);
  await expect(card(page, "Night Tram")).toHaveCount(0);
  // CivitAI has no workflows.
  await expect(page.getByRole("tab", { name: "Workflows" })).toHaveCount(0);
  // Several base models at once.
  const base = filters(page).getByRole("region", { name: "Base model" });
  if (!(await base.getByRole("button", { name: "Anima", exact: true }).isVisible())) {
    await base.getByRole("button", { name: "Other base models" }).click();
    await page.getByRole("option", { name: "Anima", exact: true }).click();
  } else await base.getByRole("button", { name: "Anima", exact: true }).click();
  await expect(card(page, "Paper Boats")).toBeVisible();
  await expect(card(page, "Harbour Light")).toBeVisible();
  await base.getByRole("button", { name: "Illustrious", exact: true }).click();
  await expect(card(page, "Harbour Light")).toHaveCount(0);
  await page.getByRole("tab", { name: "LoRAs" }).click();
  await expect(card(page, "Ink Wash").first()).toBeVisible();
  await page.getByRole("tab", { name: "Checkpoints" }).click();
  // Back on the rows, where they are picked at the search's end.
  await page.getByRole("button", { name: "Base model: Anima" }).click();
  await page.getByRole("button", { name: "Any base model", exact: true }).click();
  await searchFor(page, "boats");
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
  const box = search(page);
  // The list's scroller; `to` scrolls it.
  const top = (to?: number) => card(page, "Paper Boats").evaluate((el, to) => {
    let p = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement!;
    if (to !== undefined) p.scrollTop = to;
    return p.scrollTop;
  }, to);
  const searched = async () => ((await (await request.get(FAKE)).json()) as string[]).filter((q) => q.includes("query=a")).length;
  // The list's own answer: the completions ask for the same words before it.
  const listed = page.waitForResponse((r) => /\/civitai\/models\?.*\bq=a\b/.test(r.url()));
  await box.fill("a");
  await box.press("Enter");
  await listed;
  await expect(page).toHaveURL(/q=a/);
  await expect(card(page, "Paper Boats")).toBeVisible();
  for (const leave of [() => page.goBack(), () => page.getByRole("link", { name: "Back to Models" }).click()]) {
    const was = await top(99_999);
    expect(was).toBeGreaterThan(50);
    await card(page, "Paper Boats").click();
    await expect(page.getByRole("heading", { name: "Paper Boats", level: 2 })).toBeVisible();
    const before = await searched();
    await leave();
    await expect(card(page, "Paper Boats")).toBeVisible();
    await expect(search(page)).toHaveValue("a");
    await expect.poll(async () => Math.abs((await top()) - was)).toBeLessThan(3);
    // Nothing is asked again.
    expect(await searched()).toBe(before);
  }
  // The rows it was typed over are where they were left: at the top.
  await expect(card(page, "Paper Boats")).toBeVisible();
  expect(await top(99_999)).toBeGreaterThan(50);
  await page.goBack();
  await expect(page.getByRole("region", { name: "Popular this week" })).toBeVisible();
  await page.waitForTimeout(600);
  expect(await card(page, "Paper Boats").first().evaluate((el) => {
    let p = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(p).overflowY) || p.scrollHeight <= p.clientHeight) p = p.parentElement!;
    return p.scrollTop;
  })).toBe(0);
  // Opened anew, it starts over.
  await page.goto("/models?from=civitai");
  await expect(search(page)).toHaveValue("");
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

  // Its own images open too, with what they were made with, and go on into
  // those people made.
  const row = page.getByRole("region", { name: "Images of this version" });
  await expect(row.getByRole("button", { name: /^Open image/ })).toHaveCount(20);
  await row.getByRole("button", { name: "Open image 1", exact: true }).click();
  const large = page.getByRole("dialog", { name: "CivitAI image" });
  await expect(large).toContainText("the maker's own, 102");
  await expect(large.getByRole("button", { name: "Previous image" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(large).toContainText("scenery, lighthouse, take 1");
  await page.keyboard.press("Escape");
  // Scrolled along, more come in.
  await row.hover();
  await row.getByRole("button", { name: "Next image" }).click();
  await row.getByRole("button", { name: "Open image 20", exact: true }).scrollIntoViewIfNeeded();
  await expect(row.getByRole("button", { name: /^Open image/ })).toHaveCount(24);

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
  // Its file goes by the name of one of CivitAI's: a guess, until confirmed.
  await page.getByRole("button", { name: "Find on CivitAI" }).click();
  const link = page.getByRole("region", { name: "CivitAI" });
  await expect(link).toContainText("Guessed");
  await expect(link).toContainText("v0.1");
  // Its page is CivitAI's too from here on: its name, figures, versions and
  // images, over what was made with it here.
  await expect(page.getByRole("heading", { name: "Illustrious XL", level: 2 })).toBeVisible();
  await expect(link).toContainText("illustriousXL_v01");
  await expect(page.getByRole("tab", { name: "v0.1 Installed" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Images of this version" }).getByRole("button", { name: "Open image 1", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Yours", exact: true })).toBeVisible();
  await link.getByRole("button", { name: "Confirm" }).click();
  await expect(link).not.toContainText("Guessed");
  await expect(link).toContainText("v0.1");
  // Another one, by hand: looked for in the catalogue, the file kept in mind.
  await link.getByRole("link", { name: "Change" }).click();
  const linking = page.getByRole("region", { name: "Linking" });
  await expect(linking).toContainText("illustriousXL_v01");
  await expect(search(page)).toHaveValue("illustrious XL");
  await linking.getByRole("link", { name: "Cancel" }).click();
  await expect(link).toContainText("v0.1");
  await link.getByRole("link", { name: "Change" }).click();
  await searchFor(page, "harbour");
  await card(page, "Harbour Light").click();
  await expect(linking).toContainText("illustriousXL_v01");
  await page.getByRole("tab", { name: "v7.0" }).click();
  await page.getByRole("button", { name: "Link this version" }).click();
  await expect(page).toHaveURL(/\/models\/checkpoints\/illustriousxl_v01$/i);
  await expect(link).toContainText("v7.0");
  // By its address instead, or its download's.
  await link.getByRole("link", { name: "Change" }).click();
  await search(page).fill("https://civitai.com/models/1/harbour-light?modelVersionId=108");
  await expect(page.getByRole("tab", { name: "v8.0" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Link this version" }).click();
  await expect(link).toContainText("v8.0");
  await link.getByRole("link", { name: "Change" }).click();
  await search(page).fill("https://civitai.com/api/download/models/107");
  await expect(page.getByRole("tab", { name: "v7.0" })).toHaveAttribute("aria-selected", "true");
  await expect(linking).toContainText("illustriousXL_v01");
  await page.goBack();
  await search(page).fill("https://civitai.com/models/1?modelVersionId=108");
  await expect(page.getByRole("button", { name: "Linked", exact: true })).toBeDisabled();
  await linking.getByRole("link", { name: "Cancel" }).click();
  await expect(link).toContainText("v8.0");
  // Another of its versions from the tabs, one that isn't installed, and back.
  await page.getByRole("tab", { name: "v7.0" }).click();
  await expect(page).toHaveURL(/\/models\/civitai\/1\?version=107/);
  await expect(page.getByRole("button", { name: /^Download/ }).first()).toBeVisible();
  await page.getByRole("tab", { name: "v8.0 Installed" }).click();
  await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeVisible();
  await expect(link).toContainText("v8.0");
  await expect(page.getByRole("link", { name: "Back to Models" })).toHaveAttribute("href", "/models");
  await page.getByRole("button", { name: "Use in Generate" }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("button", { name: "Checkpoint", exact: true })).toContainText("illustriousXL_v01");
  await page.goto("/models?from=civitai&base=Illustrious&sort=downloads");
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

test("the catalogue opens on rows, each leading to all of its kind, and Back returns to them", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/models?from=civitai&tab=loras&base=Anima");
  const styles = page.getByRole("region", { name: "Styles", exact: true });
  await expect(card(page, "Ink Wash").first()).toBeVisible();
  await expect(styles.getByRole("link", { name: /Ink Wash/ })).toBeVisible();
  // One with nothing in it isn't there.
  await expect(page.getByRole("region", { name: "New", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Poses", exact: true })).toHaveCount(0);
  await styles.getByRole("button", { name: "See all: Styles" }).click();
  await expect(page).toHaveURL(/tag=style/);
  await expect(filters(page).getByRole("button", { name: "Styles" })).toHaveAttribute("aria-pressed", "true");
  await expect(card(page, "Ink Wash")).toHaveCount(1);
  await filters(page).getByRole("button", { name: "Clothing" }).click();
  await expect(page.getByText("No match")).toBeVisible();
  await page.getByRole("button", { name: "Period" }).click();
  await page.getByRole("option", { name: "This week" }).click();
  await expect(page).toHaveURL(/period=week/);
  await page.goBack();
  await expect(styles).toBeVisible();
  // So does Browse, from a search.
  await searchFor(page, "ink");
  await expect(page.getByRole("button", { name: "Sort" })).toContainText("Best match");
  await expect(search(page)).toBeFocused();
  await page.getByRole("button", { name: "Browse", exact: true }).click();
  await expect(search(page)).toHaveValue("");
  await expect(styles).toBeVisible();
});

test("a search is completed with words and models as it is typed", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/models?from=civitai&base=all");
  await search(page).pressSequentially("harb");
  const list = page.getByRole("listbox", { name: "Suggestions" });
  // What was typed comes first; typing alone leaves the rows where they are.
  await expect(list.getByRole("option")).toHaveCount(3);
  await expect(list.getByRole("option").first()).toHaveText("Search for harb");
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("option").nth(1)).toHaveText("harbour view");
  await expect(filters(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/q=/);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(filters(page)).toBeVisible();
  await expect(search(page)).toHaveValue("harbour view");
  await expect(list).toHaveCount(0);
  await search(page).fill("harbour l");
  await list.getByRole("option", { name: /Harbour Light/ }).click();
  await expect(page.getByRole("heading", { name: "Harbour Light", level: 2 })).toBeVisible();
});

test("Enter on an empty search lists everything, with filters to narrow it", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/models?from=civitai&base=all");
  await search(page).click();
  await expect(page.getByRole("option", { name: "All checkpoints" })).toBeVisible();
  await search(page).press("Enter");
  await expect(filters(page)).toBeVisible();
  await expect(card(page, "Harbour Light")).toBeVisible();
  // Closed, the base models are at the search's end.
  await page.getByRole("button", { name: /^Filters/ }).click();
  await expect(filters(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Base model: Any base model" })).toBeVisible();
  await page.getByRole("button", { name: /^Filters/ }).click();
  await filters(page).getByRole("button", { name: "Merged" }).click();
  await expect(page.getByText("No match")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(card(page, "Harbour Light")).toBeVisible();
  const by = filters(page).getByRole("textbox", { name: "Creator" });
  await by.fill("nobody");
  await by.press("Enter");
  await expect(page.getByText("No match")).toBeVisible();
  await page.goBack();
  await expect(filters(page)).toHaveCount(0);
  // A maker's name leads to all of theirs.
  await page.goto("/models/civitai/1");
  await page.getByRole("link", { name: "lamp_maker" }).click();
  await expect(filters(page).getByRole("textbox", { name: "Creator" })).toHaveValue("lamp_maker");
  await expect(card(page, "Paper Boats")).toBeVisible();
});

test("a model clicked while the search is still settling opens, however slow its page is to load", async ({ page }) => {
  await page.route(/\/assets\/ModelPage-.*\.js/, async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  await page.goto("/models");
  await expect(card(page, "illustriousXL_v01")).toBeVisible();
  await page.getByRole("textbox", { name: "Search models" }).first().fill("illus");
  await card(page, "illustriousXL_v01").click();
  await expect(page.getByRole("heading", { name: "illustriousXL_v01", level: 2 })).toBeVisible();
});

test("a LoRA comes with its trigger words, each left out of a batch on a click", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/models/civitai/4");
  await page.getByRole("button", { name: /^Use in Generate/ }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("combobox", { name: "Ink Wash v1 preset" }).or(page.getByRole("button", { name: "Ink Wash v1 preset" }))).toContainText("Trigger words");
  const word = page.getByRole("button", { name: "wet paper", exact: true });
  await expect(word).toHaveAttribute("aria-pressed", "true");
  await word.click();
  await expect(word).toHaveAttribute("aria-pressed", "false");
  // Kept with the draft.
  await page.reload();
  await expect(word).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "ink_wash", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("guessing models by their file names is off until turned on", async ({ page, request }) => {
  await turn(request, true);
  await page.goto("/settings?section=comfyui#civitai");
  const guess = page.getByRole("switch", { name: "Guess models by their file names" });
  await expect(guess).not.toBeChecked();
  await guess.click();
  await expect(guess).toBeChecked();
  await guess.click();
  await expect(guess).not.toBeChecked();
});
