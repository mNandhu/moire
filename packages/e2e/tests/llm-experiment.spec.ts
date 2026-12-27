import { expect, test, type Page } from "@playwright/test";
import { API, conversationImageFiles, drawnImage, FAKE_LLM, connectFakeLlm, giveImage, resetLlm } from "./helpers";
import { batches, FAKE_COMFY, prepareRunWorkflow, resetRun, RUNS } from "./runs";

const PROMPT = "street at night, fog, lanterns";
const GOAL = "Add winter details";
const timeout = { timeout: 60_000 };
const active = "/active";

test.beforeAll(async ({ request }) => { await prepareRunWorkflow(request); });
test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});
test.afterEach(async ({ request }) => {
  await resetRun(request);
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

async function draft(page: Page) {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/generate?mode=conversation");
  await page.getByLabel("Prompt", { exact: true }).fill(PROMPT);
  const open = page.getByRole("button", { name: "Experiment", exact: true });
  const message = page.getByLabel("Message", { exact: true });
  const panel = page.getByRole("dialog", { name: "Experiment" });
  const start = panel.getByRole("button", { name: /^Run up to/ });
  const card = page.getByRole("region", { name: "Experiment", exact: true });
  return { open, message, start, panel, card };
}

async function chooseSize(page: Page, size: string) {
  const trigger = page.getByRole("button", { name: /^Image size/ });
  const option = page.getByRole("option").filter({ hasText: size });
  // Conversation restores its draft on arrival. The first layout can be
  // replaced while the size picker and its server options are being loaded.
  await expect(async () => {
    if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
    await expect(option).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await option.click();
}

test("goes towards attached images in Auto until nothing comes closer, and shows it beside them", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { open, message, start, panel, card } = await draft(page);
  await message.fill("Recreate this character");
  await giveImage(page, "paste", await drawnImage(page));
  await expect(page.getByRole("button", { name: "Remove image" })).toBeVisible();
  await open.click();
  await expect(panel.getByRole("button", { name: "Match the image" })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Seed" }).click();
  await panel.getByRole("radio", { name: "Auto", exact: true }).click();
  await expect(start).toHaveText("Run up to 16 images");
  await expect(start).not.toHaveAttribute("aria-disabled", "true");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/match-panel.png`, animations: "disabled" });
  await start.click();
  await expect(message).toHaveValue("");
  await expect(page.getByRole("button", { name: "Remove image" })).toHaveCount(0);
  await expect(card.getByRole("img", { name: "Reference" })).toBeVisible(timeout);
  await expect(card.getByText("Paused. Nothing it tried last came closer.")).toBeVisible({ timeout: 90_000 });
  await expect(card.getByText("Best", { exact: true })).toBeVisible();
  await expect(card.getByRole("list", { name: "To match" }).getByRole("img", { name: "Matches" })).toHaveCount(4);
  await card.getByRole("button", { name: "Open #1 larger" }).click();
  const viewer = page.getByRole("dialog", { name: "#1, larger" });
  await expect(viewer.getByRole("img", { name: "Missing" })).toHaveCount(2);
  await viewer.getByRole("button", { name: "Compare with reference" }).click();
  await expect(viewer.getByText("Reference", { exact: true })).toBeVisible();
  if (process.env.SHOTS) await viewer.screenshot({ path: `${process.env.SHOTS}/match-viewer.png`, animations: "disabled" });
  // It began with a whole prompt of its own.
  const { steps } = await (await request.get(`${RUNS}/active`)).json();
  expect(steps[1].data).toMatchObject({ lever: "draft", label: "Prompt from the reference" });
  expect(JSON.stringify(steps[1].change)).toContain("flat_color");
  // The run keeps its reference as long as its conversation is there.
  const { thread } = await (await request.get(`${RUNS}/active`)).json();
  expect(conversationImageFiles()).toHaveLength(1);
  expect((await request.delete(`${API}/llm/conversations/${thread}`)).ok()).toBe(true);
  await expect.poll(conversationImageFiles).toEqual([]);
});

test("Settings offers and downloads the character likeness model", async ({ page }) => {
  const idle = { status: "idle", error: null, cancel_requested: false, done: null, total: null };
  let state: { downloaded: boolean; download: object } = { downloaded: false, download: idle };
  await page.route("**/api/v1/ai/likeness**", (route) => route.fulfill({ json: { model: "m", enabled: true, ...state } }));
  await page.route("**/api/v1/ai/likeness/download", (route) => {
    state = { downloaded: true, download: { ...idle, status: "done" } };
    return route.fulfill({ json: { model: "m", enabled: true, ...state } });
  });
  await page.goto("/settings?section=tagging#character-likeness");
  const part = page.locator("#settings-character-likeness");
  await expect(part.getByText(/^Not downloaded/)).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/likeness-settings.png`, animations: "disabled" });
  await part.getByRole("button", { name: "Download" }).click();
  await expect(part.getByText("Downloaded", { exact: true })).toBeVisible();
  await expect(part.getByRole("checkbox", { name: /^Compare characters in experiments/ })).toBeChecked();
});

test("approve and skip in Supervised, switch to Auto, answer a verdict, resume and use the best recipe at the cap", async ({ page, request }) => {
  test.setTimeout(150_000);
  const { open, message, start, panel, card } = await draft(page);
  const before = await batches(request);
  const read = async (path = active) => (await request.get(`${RUNS}${path}`)).json();
  const compare = async (mode: "unsure" | "same" | "new") => {
    expect((await request.post(`${FAKE_LLM}/fake/mode`, { data: { compare: mode } })).ok()).toBe(true);
  };

  await open.click();
  await start.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Say what to go for in the message box");
  await message.fill(GOAL);
  await expect(panel.getByRole("radio", { name: "Supervised" })).toBeChecked();
  const limit = panel.getByRole("button", { name: /^Time limit/ });
  await limit.click();
  await expect(limit).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(limit).toHaveAttribute("aria-expanded", "false");
  await start.focus();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(await read()).toBeNull();
  expect(await batches(request)).toBe(before);

  await open.click();
  await panel.getByRole("button", { name: "Tag weights" }).click();
  for (let i = 0; i < 4; i++) await panel.getByRole("button", { name: "Fewer Images" }).click();
  await expect(start).toHaveText("Run up to 4 images");
  await expect(start).not.toHaveAttribute("aria-disabled", "true");
  await compare("unsure");
  await start.dblclick();
  await expect(panel).toHaveCount(0);
  await expect(message).toHaveValue("");
  await expect(card.getByRole("heading", { name: GOAL })).toBeVisible();
  const approve = card.getByRole("button", { name: "Approve" });
  await expect(approve).toBeVisible(timeout);

  const first = await read();
  const path = `/${first.id}`;
  expect(first).toMatchObject({ mode: "supervised", images: { used: 1, cap: 4 }, held: { n: 1 } });
  expect(await batches(request)).toBe(before + 1);
  // Elsewhere in the app the sidebar says that it waits, and leads back.
  await page.goto("/generate");
  await expect(page.getByText("Nothing in queue")).toHaveCount(0);
  await page.goto("/overview");
  await page.getByRole("link", { name: "Experiment needs you" }).click();
  await expect(approve).toBeVisible();
  await card.getByText("Full prompt").click();
  await expect(card.getByRole("group", { name: "Prompt", exact: true })).toHaveText(first.held.positive);
  await expect(card.locator("ins")).toHaveCount(1);
  await approve.focus();
  await page.keyboard.press("Enter");
  await expect(card.getByText(/closer to your goal than/)).toBeVisible(timeout);
  const asked = await read(path);
  expect(asked.asking).toEqual({ step: 1, against: 0 });
  const batch = await (await request.get(`${API}/generate/batches/${asked.steps[1].batch_id}`)).json();
  expect(batch.inputs.positive_text).toBe(first.held.positive);

  await page.reload();
  const fresh = card.getByRole("button", { name: "Compare", exact: true });
  await expect(fresh).toBeVisible(timeout);
  await fresh.click();
  const pair = page.getByRole("dialog", { name: "Best and new, larger" });
  await pair.getByRole("button", { name: "Flip (Space)" }).click();
  await expect(pair.getByRole("button", { name: "Show New" })).toHaveAttribute("aria-pressed", "true");
  await pair.getByRole("button", { name: "Worse", exact: true }).click();

  await expect(approve).toBeVisible(timeout);
  const offered = await read(path);
  expect(offered.steps[1].reading).toMatchObject({ by: "user", verdict: "worse" });
  await card.getByRole("button", { name: "Skip" }).click();
  await expect.poll(async () => (await read(path)).held?.n ?? -1, timeout).toBeGreaterThan(offered.held.n);
  const next = await read(path);
  expect(next.held.positive).not.toBe(offered.held.positive);
  await expect(approve).toBeVisible(timeout);
  await card.getByText("Full prompt").click();
  await expect(card.getByRole("group", { name: "Prompt", exact: true })).toHaveText(next.held.positive);
  expect(next.steps.find((s: { n: number }) => s.n === offered.held.n).state).toBe("skipped");
  expect(await batches(request)).toBe(before + 2);

  await card.getByRole("button", { name: "Mode: Supervised" }).click();
  await page.getByRole("menuitem", { name: "Auto" }).click();
  await expect(card.getByRole("button", { name: "Mode: Auto" })).toBeVisible();
  await expect(approve).toBeVisible();
  expect((await read(path)).held.n).toBe(next.held.n);
  expect(await batches(request)).toBe(before + 2);
  await compare("same");
  await approve.click();
  const resume = card.getByRole("button", { name: "Resume" });
  await expect(resume).toBeVisible(timeout);
  expect(await read(path)).toMatchObject({ state: "paused", reason: "stalled", images: { used: 3, cap: 4 } });

  await compare("new");
  await resume.click();
  await expect(card.getByText("Ended, the image limit is up")).toBeVisible(timeout);
  expect(await read(path)).toMatchObject({ reason: "budget", summary: { images: 4, unsure: 1 } });
  expect(await batches(request)).toBe(before + 4);
  await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue(PROMPT);
  await card.getByRole("button", { name: "Use recipe" }).click();
  await expect(page.getByLabel("Prompt", { exact: true })).not.toHaveValue(PROMPT);
  await expect(page.getByText(/Your verdict on/)).toHaveCount(0);
});

test("pause and stop a real Auto experiment while an image is being made", async ({ page, request }) => {
  test.setTimeout(90_000);
  await request.post(`${FAKE_COMFY}/fake/run?seconds=10`);
  const { open, message, start, panel, card } = await draft(page);
  await message.fill(GOAL);
  await open.click();
  await panel.getByRole("radio", { name: "Auto", exact: true }).click();
  await expect(start).not.toHaveAttribute("aria-disabled", "true");
  await start.click();
  const making = card.getByText(/^Generating/);
  await expect(making).toBeVisible(timeout);
  await card.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(card.getByText("Stopped", { exact: true })).toBeVisible(timeout);
  expect(await (await request.get(`${RUNS}/active`)).json()).toBeNull();
});

for (const [width, height, wide, compact] of [[832, 1216, 4, 2], [1024, 1024, 3, 2], [1216, 832, 2, 1]]) {
  test(`real ${width}×${height} images fit a wide and a narrow card`, async ({ page }) => {
    test.setTimeout(90_000);
    const { open, message, start, panel, card } = await draft(page);
    await chooseSize(page, `${width}×${height}`);
    await message.fill(GOAL);
    await open.click();
    await panel.getByRole("radio", { name: "Auto", exact: true }).click();
    for (let i = 0; i < 6; i++) await panel.getByRole("button", { name: "Fewer Images" }).click();
    await expect(start).toHaveText("Run up to 2 images");
    await expect(start).not.toHaveAttribute("aria-disabled", "true");
    await start.click();
    await expect(card.getByText("Ended, the image limit is up")).toBeVisible(timeout);
    const list = card.getByRole("list", { name: "Images" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    for (const [viewport, columns] of [[1400, wide], [1000, compact], [390, compact]]) {
      await page.setViewportSize({ width: viewport, height: 1000 });
      await expect.poll(() => list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(columns);
      const tile = (await list.getByRole("button").first().boundingBox())!;
      expect(tile.width / tile.height).toBeCloseTo(width / height, 1);
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport);
    }
    // The run's name and controls stay while its images scroll under them,
    // and the card ends where the message box begins.
    await page.setViewportSize({ width: 390, height: 560 });
    const history = page.getByRole("region", { name: "Conversation history" });
    await history.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const [log, title, box] = await Promise.all([history, card.getByRole("heading", { name: GOAL }), message].map(async l => (await l.boundingBox())!));
    expect(title.y).toBeGreaterThanOrEqual(log.y);
    expect(title.y - log.y).toBeLessThan(20);
    expect(log.y + log.height).toBeLessThanOrEqual(box.y);
    // Everything in the larger view is a finger tall (44 px, less a border).
    await list.getByRole("button").first().click();
    const larger = page.getByRole("dialog", { name: /larger$/ });
    await expect(larger.getByRole("button", { name: "Continue from this" })).toBeVisible();
    for (const button of await larger.getByRole("button").all()) {
      expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThan(41);
    }
  });
}

// Optional visual review of the same states with real run responses. The fake
// ComfyUI is slowed only while capturing a live tile.
if (process.env.M5_CAPTURE && process.env.SHOTS_DIR) {
  for (const [shape, size] of [["portrait", "832×1216"], ["landscape", "1216×832"]]) {
    test(`capture M5 ${shape} states`, async ({ page, request }) => {
      test.setTimeout(180_000);
      const dir = process.env.SHOTS_DIR!;
      await page.addInitScript(() => localStorage.setItem("moire.notify.toasts", "false"));
      const { open, message, start, panel, card } = await draft(page);
      await chooseSize(page, size);
      await message.fill(GOAL);
      await open.click();
      await panel.getByRole("button", { name: "Tag weights" }).click();
      for (let i = 0; i < 5; i++) await panel.getByRole("button", { name: "Fewer Images" }).click();
      const viewports = [["desktop", 1400], ["narrow", 900], ["phone", 390]] as const;
      const capture = async (state: string, pageToo = false) => {
        for (const [layout, width] of viewports) {
          // Tall enough for the log to hold the whole card unscrolled.
          await page.setViewportSize({ width, height: 2400 });
          await card.screenshot({ path: `${dir}/run-${state}-${shape}-${layout}.png`, animations: "disabled" });
          if (pageToo) {
            await page.setViewportSize({ width, height: layout === "phone" ? 844 : 1000 });
            await card.evaluate(el => el.scrollIntoView({ block: "end" }));
            await page.screenshot({ path: `${dir}/page-${state}-${shape}-${layout}.png`, animations: "disabled" });
          }
        }
        await page.setViewportSize({ width: 1400, height: 1000 });
      };
      if (shape === "portrait") {
        await panel.screenshot({ path: `${dir}/start-desktop.png`, animations: "disabled" });
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(panel).toBeInViewport({ ratio: 0.99 });
        await panel.screenshot({ path: `${dir}/start-phone.png`, animations: "disabled" });
        await page.setViewportSize({ width: 1400, height: 1000 });
      }
      await request.post(`${FAKE_COMFY}/fake/run?seconds=20`);
      await request.post(`${FAKE_LLM}/fake/mode`, { data: { compare: "unsure" } });
      await expect(start).not.toHaveAttribute("aria-disabled", "true");
      await start.click();
      await expect(card.getByText(/^Generating/)).toBeVisible(timeout);
      await capture("running", true);
      await card.getByRole("button", { name: "Pause", exact: true }).click();
      const resume = card.getByRole("button", { name: "Resume" });
      await expect(resume).toBeVisible();
      await capture("paused");
      await request.post(`${FAKE_COMFY}/fake/run?seconds=0.3`);
      await resume.click();
      const approve = card.getByRole("button", { name: "Approve" });
      await expect(approve).toBeVisible(timeout);
      await capture("approval", true);
      await approve.click();
      const compare = card.getByRole("button", { name: "Compare", exact: true });
      await expect(compare).toBeVisible(timeout);
      await capture("verdict");
      await compare.click();
      const viewer = page.getByRole("dialog", { name: "Best and new, larger" });
      if (shape === "portrait") {
        await viewer.screenshot({ path: `${dir}/larger-desktop.png`, animations: "disabled" });
        await page.setViewportSize({ width: 390, height: 844 });
        await viewer.screenshot({ path: `${dir}/larger-phone.png`, animations: "disabled" });
        await page.setViewportSize({ width: 1400, height: 1000 });
      }
      await viewer.getByRole("button", { name: "Closer", exact: true }).click();
      await expect(approve).toBeVisible(timeout);
      await request.post(`${FAKE_LLM}/fake/mode`, { data: { compare: "new" } });
      await approve.click();
      await expect(card.getByText("Ended, the image limit is up")).toBeVisible(timeout);
      await capture("ended", true);
    });

    test(`capture M5 ${shape} long run`, async ({ page, request }) => {
      test.setTimeout(180_000);
      const dir = process.env.SHOTS_DIR!;
      await page.addInitScript(() => localStorage.setItem("moire.notify.toasts", "false"));
      const { open, message, start, panel, card } = await draft(page);
      await chooseSize(page, size);
      await message.fill(GOAL);
      await open.click();
      await panel.getByRole("radio", { name: "Auto", exact: true }).click();
      await request.post(`${FAKE_LLM}/fake/mode`, { data: { compare: "new" } });
      await expect(start).toHaveText("Run up to 8 images");
      await expect(start).not.toHaveAttribute("aria-disabled", "true");
      await start.click();
      await expect(card.getByText(/^(Ended|Paused)/)).toBeVisible({ timeout: 120_000 });
      for (const [layout, width] of [["desktop", 1400], ["phone", 390]] as const) {
        await page.setViewportSize({ width, height: 3600 });
        await card.screenshot({ path: `${dir}/run-long-${shape}-${layout}.png`, animations: "disabled" });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await card.evaluate(el => el.scrollIntoView({ block: "end" }));
      await page.screenshot({ path: `${dir}/page-long-${shape}-phone.png`, animations: "disabled" });
      await card.getByRole("button", { name: "Open #2 larger" }).click();
      const viewer = page.getByRole("dialog", { name: "#2, larger" });
      await expect(viewer.getByRole("button", { name: "Compare with another image" })).toBeVisible();
      await viewer.screenshot({ path: `${dir}/viewer-${shape}-phone.png`, animations: "disabled" });
      await page.keyboard.press("Escape");

      // Ended with more images than the fake LLM has changes for: the last
      // ones stand in for the rest.
      await card.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(card.getByText("Stopped", { exact: true })).toBeVisible(timeout);
      await page.route(/\/generate\/runs\/[^/?]+$/, async route => {
        const res = await route.fetch();
        const run = await res.json();
        if (run?.steps) {
          const last = run.steps[run.steps.length - 1];
          for (let n = last.n + 1; run.steps.length < 8; n++) run.steps.push({ ...last, n });
        }
        await route.fulfill({ response: res, json: run });
      });
      await page.reload();
      await page.setViewportSize({ width: 390, height: 3600 });
      const all = card.getByRole("button", { name: "Show all 8 images" });
      await expect(all).toBeVisible();
      await card.screenshot({ path: `${dir}/run-folded-${shape}-phone.png`, animations: "disabled" });
      await all.click();
      await card.screenshot({ path: `${dir}/run-unfolded-${shape}-phone.png`, animations: "disabled" });
    });
  }
}
