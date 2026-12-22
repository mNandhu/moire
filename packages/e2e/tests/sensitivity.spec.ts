import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, imageByPath, viewerUrl, viewOpened } from "./helpers";

// The filter is one setting for the whole server: every test here puts it
// back, so the specs after this one see every image.
async function filterOff(request: APIRequestContext) {
  const res = await request.post(`${API}/sensitivity`, { data: { max_level: null } });
  expect(res.ok()).toBeTruthy();
}

async function blurOn(request: APIRequestContext) {
  const res = await request.post(`${API}/sensitivity/prompt-blur`, { data: { on: true } });
  expect(res.ok()).toBeTruthy();
}

async function rate(request: APIRequestContext, id: string, rating: string) {
  const res = await request.post(`${API}/images/${encodeURIComponent(id)}/rating`, { data: { rating } });
  expect(res.ok()).toBeTruthy();
}

test.afterEach(async ({ request }) => {
  await filterOff(request);
  await blurOn(request);
});

test("the header shield hides images above the level, and says so on a direct link", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  await rate(request, _id, "explicit");
  try {
    await page.goto("/");
    const shield = page.getByRole("button", { name: "Sensitivity filter" });
    await shield.click();
    await page.getByRole("option", { name: /^Up to questionable/ }).click();

    // The fixtures' prompts name nothing listed: they wait for AI tagging.
    await expect(page.getByRole("status").filter({ hasText: "hidden until AI-tagged" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Tag them" })).toBeVisible();

    await page.goto(viewerUrl(_id));
    await expect(page.getByText("Hidden by the sensitivity filter")).toBeVisible();

    // Back to everything: the image opens again.
    await page.goto("/");
    await page.getByRole("button", { name: "Sensitivity filter" }).click();
    await page.getByRole("option", { name: /^Show everything/ }).click();
    await page.goto(viewerUrl(_id));
    await expect(page.getByText("Hidden by the sensitivity filter")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change rating" })).toBeVisible();
  } finally {
    await rate(request, _id, "-");
  }
});

test("the filter panel's Level buttons and a typed level: show only images of those levels", async ({ page, request }) => {
  const sensitive = (await imageByPath(request, "frieren/frieren_31.png"))._id;
  const questionable = (await imageByPath(request, "frieren/frieren_57.png"))._id;
  await rate(request, sensitive, "sensitive");
  await rate(request, questionable, "questionable");
  const tiles = page.locator("[data-tile-index]");
  const q = () => new URL(page.url()).searchParams.get("q");
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Show filters" }).click();
    const levels = page.getByRole("dialog", { name: "Filters" }).getByRole("group", { name: "Level filter" });
    await levels.getByRole("button", { name: /^Sensitive/ }).click();
    await expect.poll(q).toBe("level:sensitive");
    await expect(tiles).toHaveCount(1);
    await levels.getByRole("button", { name: /^Questionable/ }).click();
    await expect.poll(q).toBe("level:sensitive or level:questionable");
    await expect(tiles).toHaveCount(2);
    await expect(levels.getByRole("button", { name: /^Questionable/ })).toHaveAttribute("aria-pressed", "true");
    await levels.getByRole("button", { name: /^Sensitive/ }).click();
    await expect.poll(q).toBe("level:questionable");
    await expect(tiles).toHaveCount(1);

    // Typed, with NOT.
    await page.goto(`/?q=${encodeURIComponent("(level:sensitive or level:questionable) -level:sensitive")}`);
    await expect(tiles).toHaveCount(1);
    // A name that is no level is refused, and said why.
    await page.goto(`/?q=${encodeURIComponent("level:spicy")}`);
    await expect(page.locator("p", { hasText: /A level is general, sensitive/ })).toBeVisible();
  } finally {
    await rate(request, sensitive, "-");
    await rate(request, questionable, "-");
  }
});

test("the shield opens again straight after a change, while the lists still refetch", async ({ page, request }) => {
  await page.goto("/");
  const shield = page.getByRole("button", { name: "Sensitivity filter" });
  await expect(shield).toBeVisible();
  await expect(page.locator("[data-tile-id]").first()).toBeVisible();
  // A big library's refetch takes seconds: hold the feed's back until the end.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/v1/images?**", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  const saved = () =>
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/sensitivity");
  try {
    await shield.click();
    let save = saved();
    await page.getByRole("option", { name: /^Up to questionable/ }).click();
    expect((await save).ok()).toBeTruthy();
    // Saved, and the feed still held: nothing from above the level stays on
    // screen meanwhile, and the shield takes a second change.
    await expect(page.locator("[data-tile-id]")).toHaveCount(0);
    await expect(shield).toBeEnabled({ timeout: 2000 });
    await shield.click();
    save = saved();
    await page.getByRole("option", { name: /^Show everything/ }).click();
    expect((await save).ok()).toBeTruthy();
    const now = await (await request.get(`${API}/sensitivity`)).json();
    expect(now.max_level).toBeNull();
  } finally {
    release();
    await page.unroute("**/api/v1/images?**");
  }
});

test("Tag them shows the job's progress in the banner, and the activity list cancels it", async ({ page, request }) => {
  test.setTimeout(120_000);
  const res = await request.post(`${API}/sensitivity`, { data: { max_level: "questionable" } });
  expect(res.ok()).toBeTruthy();
  await page.goto("/");
  const banner = page.getByRole("status").filter({ hasText: "hidden until AI-tagged" });
  await banner.getByRole("button", { name: "Tag them" }).click();

  // While it runs the banner follows it: no second Tag them, a Cancel instead.
  // The first job loads the tagger, which can hold the activity poll for
  // several seconds (CUDA start-up).
  await expect(banner.getByRole("button", { name: "Cancel" })).toBeVisible({ timeout: 30_000 });
  await expect(banner.getByRole("button", { name: "Tag them" })).toHaveCount(0);

  // The sidebar's background work list stops it too.
  await page.getByRole("button", { name: /^AI tagging/ }).click();
  await page.getByRole("button", { name: "Cancel AI tagging" }).click();
  await expect(banner.getByRole("button", { name: "Tag them" })).toBeVisible({ timeout: 30_000 });
});

test("Settings sets this library's level for a tag, and drops it", async ({ page }) => {
  await page.goto("/settings?section=sensitivity");
  await expect(page.getByRole("heading", { name: "Tag levels" })).toBeVisible();
  await page.getByRole("textbox", { name: "Tag" }).fill("e2e level word");
  await page.getByRole("button", { name: "Level", exact: true }).click();
  await page.getByRole("option", { name: "questionable" }).click();
  await page.getByRole("button", { name: "Add" }).click();

  const level = page.getByRole("button", { name: "Level of e2e level word" });
  await expect(level).toContainText("questionable");
  await level.click();
  await page.getByRole("option", { name: "explicit" }).click();
  await expect(level).toContainText("explicit");

  await page.getByRole("button", { name: "Remove e2e level word" }).click();
  await expect(level).toHaveCount(0);
});

test("a tag's level raised above the filter takes its images off the screen at once, while the lists refetch", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  const tag = "e2e_raised_word";
  const level = (l: string | null) => request.post(`${API}/sensitivity/tags`, { data: { tag, level: l } });
  const edit = (change: object) => request.post(`${API}/tags/bulk`, { data: { image_ids: [_id], add: [], remove: [], ...change } });
  const go = (url: string) => page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, url);
  const tile = page.locator(`[data-tile-id="${_id}"]`);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  try {
    // A tag by hand vouches for the image, so it shows.
    expect((await edit({ add: [tag] })).ok()).toBeTruthy();
    expect((await level("sensitive")).ok()).toBeTruthy();
    expect((await request.post(`${API}/sensitivity`, { data: { max_level: "sensitive" } })).ok()).toBeTruthy();
    await page.goto(`/?q=${tag}`);
    await expect(tile).toBeVisible();

    // In one session, so the gallery's list stays cached.
    await go("/settings?section=sensitivity");
    await page.route("**/api/v1/images?**", async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await page.getByRole("button", { name: "Level of e2e raised word" }).click();
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/sensitivity/tags"));
    await page.getByRole("option", { name: "explicit" }).click();
    expect((await saved).ok()).toBeTruthy();
    const asked = page.waitForRequest("**/api/v1/images?**");
    await go(`/?q=${tag}`);
    await asked;
    await expect(tile).toHaveCount(0);
    release();
    await expect(page.locator("[data-tile-id]")).toHaveCount(0);
  } finally {
    release();
    await page.unroute("**/api/v1/images?**");
    await level(null);
    await edit({ remove: [tag] });
  }
});

test("the negative prompt starts folded, and a word above the level shows blurred until clicked", async ({ page, request }) => {
  // The weighted fixture's negative prompt is "lowres": given a level here,
  // a neutral stand-in for a word the filter hides.
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  const level = (l: string | null) => request.post(`${API}/sensitivity/tags`, { data: { tag: "lowres", level: l } });
  try {
    // Prompt words alone can't vouch for an image: rated by hand it shows.
    await rate(request, _id, "general");
    expect((await level("sensitive")).ok()).toBeTruthy();
    // Opened from the gallery, so its document stays cached on the way back.
    // Searched for, so earlier specs' outputs (newer) don't push it out of view.
    const tile = page.locator(`[data-tile-id="${_id}"]`);
    await page.goto("/?q=red_scarf");
    await tile.click();
    await page.getByRole("tab", { name: /^Generation/ }).click();
    const panel = page.getByRole("tabpanel");
    const prompt = panel.getByRole("button", { name: "Prompt", exact: true });
    const negative = panel.getByRole("button", { name: "Negative prompt", exact: true });
    await expect(prompt).toHaveAttribute("aria-expanded", "true");
    await expect(negative).toHaveAttribute("aria-expanded", "false");
    await expect(panel.getByText("red_scarf", { exact: false })).toBeVisible();
    await expect(panel).not.toContainText("lowres");

    // Filter off: unfolded, the word reads plainly.
    await negative.click();
    await expect(panel.getByText("lowres")).toBeVisible();

    // Filter on from the gallery's header, in the same session: the cached
    // document from before must not show the word while the fresh one loads.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sensitivity filter" }).click();
    await page.getByRole("option", { name: /^General only/ }).click();
    // Hold the fresh document back: only a cached one could be on screen.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const isDoc = (url: URL) => decodeURIComponent(url.pathname) === `${API}/images/${_id}`;
    await page.route(isDoc, async (route) => {
      await held;
      await route.continue();
    });
    await tile.click();
    await viewOpened(page);
    await expect(page.getByText("lowres")).toHaveCount(0);
    release();
    await page.getByRole("tab", { name: /^Generation/ }).click();
    await expect(negative).toHaveAttribute("aria-expanded", "true");
    const blurred = panel.getByRole("button", { name: "Show a word the sensitivity filter hides" });
    await expect(blurred).toHaveCount(1);
    // Not in the page at all until revealed: Find or a selection can't read it.
    await expect(panel).not.toContainText("lowres");
    await blurred.click();
    await expect(blurred).toHaveCount(0);
    await expect(panel.getByText("lowres")).toBeVisible();

    // Folding the prompt keeps its Copy.
    await prompt.click();
    await expect(panel.getByText("red_scarf", { exact: false })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Copy prompt", exact: true })).toBeVisible();
  } finally {
    await level(null);
    await rate(request, _id, "-");
  }
});

test("Settings turns the blur on prompt words off, and the viewer shows them plainly", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  const level = (l: string | null) => request.post(`${API}/sensitivity/tags`, { data: { tag: "lowres", level: l } });
  try {
    await rate(request, _id, "general");
    expect((await level("sensitive")).ok()).toBeTruthy();
    expect((await request.post(`${API}/sensitivity`, { data: { max_level: "general" } })).ok()).toBeTruthy();

    // The viewer first, so its blurred document is cached when the setting
    // changes: the switch must refetch it.
    await page.goto(viewerUrl(_id));
    await page.getByRole("tab", { name: /^Generation/ }).click();
    const panel = page.getByRole("tabpanel");
    const negative = panel.getByRole("button", { name: "Negative prompt", exact: true });
    if ((await negative.getAttribute("aria-expanded")) !== "true") await negative.click();
    const blurred = panel.getByRole("button", { name: "Show a word the sensitivity filter hides" });
    await expect(blurred).toHaveCount(1);

    // Settings in the same session (no reload, so the query cache stays).
    await page.evaluate(() => {
      history.pushState({}, "", "/settings?section=sensitivity");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    const blur = page.getByRole("switch", { name: "Blur hidden words in prompts" });
    await expect(blur).toHaveAttribute("aria-checked", "true");
    await blur.click();
    await expect(blur).toHaveAttribute("aria-checked", "false");

    await page.goBack();
    await page.getByRole("tab", { name: /^Generation/ }).click();
    if ((await negative.getAttribute("aria-expanded")) !== "true") await negative.click();
    await expect(panel.getByText("lowres")).toBeVisible();
    await expect(blurred).toHaveCount(0);
  } finally {
    await level(null);
    await rate(request, _id, "-");
  }
});
