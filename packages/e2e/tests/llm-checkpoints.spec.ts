import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

// Checkpoints: the list with its profiles, the comparison kept with an
// answer, and trials of one conversation used in another. The fake ComfyUI
// lists three. The sandbox has no tagger word list, so no tag of a prompt is
// counted there: the squares and rates come from an answer given here.
// Needs Generate set up (generate-run.spec.ts first).

const USED = "illustriousXL_v01", OTHER = "hazel_mix_v2";

const setHistory = (request: APIRequestContext, on: boolean) =>
  request.put(`${API}/llm/memory/settings`, { data: { trial_history: on } });
const quick = (page: Page) => page.getByRole("button", { name: /^Checkpoint/ }).first();
const row = (page: Page, name: string) => page.getByRole("option", { name: new RegExp(`^${name}`) });
const about = (page: Page, name: string) => page.getByRole("group", { name: `About ${name}` });

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await setHistory(request, false);
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

async function ask(page: Page, text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

const counted = (key: string, name: string, file: string, current: boolean, rates: (number | null)[], more: object = {}) => ({
  key, name, files: [file], current, images: 412, scores: { count: 87, mean: 4.1, stars: [] }, trials: { helped: 0, hurt: 0, total: 0 },
  tags: rates.map((rate, i) => ({
    tag: ["fog", "rain", "lantern"][i], rate, n: rate == null ? 1 : 60, seen: 1, unsure: false,
    state: rate == null ? "unknown" : rate > 0.7 ? "usually" : rate < 0.4 ? "rarely" : "sometimes",
  })), ...more,
});

test("the checkpoint list: a profile beside the rows by pointer and keys, under them on a phone, and a plain list when the counts fail", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  let asked = 0, fail = false;
  await page.route(`**${API}/llm/advice`, route => {
    asked++;
    return fail ? route.fulfill({ status: 500, json: { detail: "no" } }) : route.fulfill({ json: { tags: ["fog", "rain", "lantern"], checkpoints: [
      counted(USED.toLowerCase(), USED, `${USED}.safetensors`, true, [0.12, 0.9, null]),
      counted(OTHER, OTHER, `SDXL/${OTHER}.safetensors`, false, [0.88, 0.5, 0.9], { images: 3, scores: { count: 0, mean: null, stars: [] } }),
    ] } });
  });
  await page.goto("/generate?mode=conversation");
  await expect(quick(page)).toBeVisible();
  expect(asked).toBe(0);
  await quick(page).click();
  await expect(row(page, USED)).toHaveAccessibleName(`${USED}, Illustrious, in use, draws 1 of 3 tags usually, 1 rarely (fog), 1 too few images to tell, Score 4.1, 412 images`);
  await expect(about(page, USED)).toContainText("1 image, too few");
  await expect(about(page, USED)).toContainText("87 scored");

  // Typing filters, the arrows move, and the panel follows; focus stays in the box.
  const search = page.getByLabel("Search options");
  await expect(search).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(about(page, OTHER)).toContainText("88%");
  await expect(about(page, OTHER)).not.toContainText("scored");
  await page.keyboard.type("illus");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(about(page, USED)).toBeVisible();
  await search.fill("");

  // By pointer: rows, then across to the panel, which stays as it was.
  await row(page, OTHER).hover();
  await expect(about(page, OTHER)).toBeVisible();
  await about(page, OTHER).hover();
  await page.waitForTimeout(400);
  await expect(about(page, OTHER)).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  expect(asked).toBe(1);

  // Phone: under the row, and a tap on the row still chooses.
  await page.setViewportSize({ width: 390, height: 780 });
  const recipe = page.getByRole("button", { name: "Recipe", exact: true });
  await recipe.click();
  await quick(page).click();
  await page.getByRole("button", { name: `About ${OTHER}` }).click();
  await expect(page.getByText("This prompt", { exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await row(page, OTHER).click();
  await expect(quick(page)).toContainText(OTHER);

  // Without the counts it is the list it was.
  fail = true;
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.reload();
  await quick(page).click();
  await expect(page.getByRole("option")).toHaveCount(3);
  await page.getByRole("option", { name: USED }).click();
  await expect(quick(page)).toContainText(USED);
});

test("Manual's run bar opens the same list, counted by the app", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/generate?mode=manual");
  await quick(page).click();
  await expect(row(page, USED)).toHaveAccessibleName(/in use, .*\d+ images?$/);
  await expect(row(page, OTHER)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("checkpoints compared in an answer: kept through a reload and on another device, and used from there", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/generate?mode=conversation");
  const apply = page.getByRole("button", { name: "Apply changes" });
  await ask(page, "A smiling person in a garden");
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  const sent = page.waitForRequest(r => r.url().endsWith(`${API}/llm/edit`));
  await ask(page, `How can we improve this, is ${OTHER} a better checkpoint?`);
  const body = (await sent).postDataJSON();
  // The conversation's own key, as the server lists it.
  await expect.poll(async () => ((await (await request.get(`${API}/llm/conversations`)).json()) as { key: string }[]).map(c => c.key)).toEqual([body.thread]);
  expect(body.workflow).toBeTruthy();

  const table = (p: Page) => p.getByRole("table", { name: `${USED} and ${OTHER} on this prompt` });
  await expect(table(page)).toBeVisible({ timeout: 30_000 });
  await expect(table(page)).toContainText("in use");
  await page.reload();
  await expect(table(page)).toBeVisible();

  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const second = await context.newPage();
  await second.goto("/generate?mode=conversation");
  await second.getByRole("button", { name: /Garden scene/ }).first().click();
  await expect(table(second)).toBeVisible({ timeout: 30_000 });
  await context.close();

  // Only the recipe changes: nothing is queued.
  let queued = 0;
  page.on("request", r => { if (r.method() === "POST" && /\/generate\/(batches|queue|run)/.test(r.url())) queued++; });
  const use = page.getByRole("button", { name: `Use ${OTHER}` });
  await use.click();
  await expect(use).toBeDisabled();
  await expect(quick(page)).toContainText(OTHER);
  expect(queued).toBe(0);
});

test("a trial of one conversation used in another: shown with the answer, left out of the next turn, and gone with its conversation", async ({ page, request }) => {
  test.setTimeout(240_000);
  await setHistory(request, true);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/generate?mode=conversation");
  const apply = page.getByRole("button", { name: "Apply changes" });
  const generate = page.getByRole("button", { name: "Generate", exact: true });
  await ask(page, "A smiling person in a garden");
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await page.getByRole("complementary", { name: "Generation recipe" }).getByRole("spinbutton", { name: "Images", exact: true }).fill("1");
  await generate.click();
  await expect(page.getByRole("group", { name: "Your verdict on #1" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Continue from this" }).click();
  await ask(page, "Remove the smile");
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await generate.click();
  await expect(page.getByRole("group", { name: "Your verdict on #2" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Compare", exact: true }).last().click();
  const judged = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(`${API}/llm/trials/outcomes`));
  await page.getByRole("region", { name: "Compare #1 and #2" }).getByRole("button", { name: "Better" }).click();
  expect((await judged).ok()).toBeTruthy();
  const { thread: first } = (await judged).request().postDataJSON();
  expect(first).toBeTruthy();

  // Another conversation, about the same tag.
  await page.getByRole("button", { name: "New conversation" }).first().click();
  await ask(page, "A person with a smile in a garden");
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await page.getByText("Used memories (1)").click();
  await expect(page.getByText("\u2212smile")).toBeVisible();
  await expect(page.getByRole("button", { name: "Forget" })).toHaveCount(0);
  await page.getByRole("button", { name: "Ignore for next turn" }).click();
  const next = page.waitForRequest(r => /\/llm\/(write|edit)$/.test(r.url()));
  await ask(page, "Keep the smile");
  expect((await next).postDataJSON().ignore_memories).toEqual([expect.stringMatching(/^obs_/)]);

  // The trial goes with its conversation, and the answer that used it says so.
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: 30_000 });
  expect((await request.delete(`${API}/llm/conversations/${first}`)).ok()).toBeTruthy();
  await page.reload();
  await page.getByText("Used memories (1)").first().click();
  await expect(page.getByText("These memories are no longer saved.")).toBeVisible();
});
