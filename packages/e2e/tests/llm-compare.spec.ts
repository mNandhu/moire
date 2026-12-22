import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

// Conversation's compare card against the fake LLM server
// (servers/fake_llm_server.py) and the fake ComfyUI: a first draft is
// generated, built from, the smile removed and generated again, a trial of
// one change. Needs Generate set up (generate-run.spec.ts first).

const setHistory = (request: APIRequestContext, on: boolean) =>
  request.put(`${API}/llm/memory/settings`, { data: { trial_history: on } });

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await setHistory(request, false);
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

test("Compare: a trial beside its baseline, judged in the card and the larger view, flipped, restored, and its evidence deleted with the thread", async ({ page, request }) => {
  test.setTimeout(240_000);
  await setHistory(request, true);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/generate?mode=conversation");
  const message = page.getByLabel("Message", { exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const apply = page.getByRole("button", { name: "Apply changes" });
  const prompt = page.getByLabel("Prompt", { exact: true });

  await message.fill("A smiling person in a garden");
  await send.click();
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  // One image a batch: each output its own turn.
  await page.getByRole("complementary", { name: "Generation recipe" }).getByRole("spinbutton", { name: "Images", exact: true }).fill("1");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.getByRole("group", { name: "Your verdict on #1" })).toBeVisible({ timeout: 60_000 });

  // Built from #1, the smile taken out and generated again: a trial.
  await page.getByRole("button", { name: "Continue from this" }).click();
  await expect(page.getByText("Continuing from this")).toBeVisible();
  await message.fill("Remove the smile");
  await send.click();
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await expect(prompt).not.toHaveValue(/smile/);
  const trial = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === `${API}/llm/trials`);
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  expect((await trial).ok()).toBeTruthy();
  await expect(page.getByRole("group", { name: "Your verdict on #2" })).toBeVisible({ timeout: 60_000 });

  // Compare on #2: only #1 to put beside it, so straight to the card, the
  // baseline on the left.
  await page.getByRole("button", { name: "Compare", exact: true }).last().click();
  const card = page.getByRole("region", { name: "Compare #1 and #2" });
  await expect(card).toBeVisible();
  const changed = card.getByRole("group", { name: "What changed" });
  await expect(changed.getByText("\u2212smile")).toBeVisible();
  await expect(changed.getByText("same seed")).toBeVisible();
  await expect(card.getByRole("group", { name: "Effect of \u2212smile" })).toBeVisible();

  // Preference and effect apart, each one send.
  const outcome = () => page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === `${API}/llm/trials/outcomes`);
  let sent = outcome();
  await card.getByRole("button", { name: "Prefer #2" }).click();
  expect((await sent).ok()).toBeTruthy();
  sent = outcome();
  await card.getByRole("button", { name: "Better" }).click();
  expect((await sent).ok()).toBeTruthy();
  await expect(card.getByRole("button", { name: "Prefer #2" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "Better" })).toHaveAttribute("aria-pressed", "true");
  // Kept on the server (trial history on): the trial's count, and the trials behind it.
  await card.getByRole("button", { name: /helped 1 of 1/ }).click();
  const behind = page.getByRole("dialog", { name: "Trials behind this" });
  await expect(behind.getByText("#1 → #2")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(behind).toHaveCount(0);

  // Picked again, each goes; with both gone nothing is sent, and the count
  // of a trial no longer judged here goes with them.
  sent = outcome();
  await card.getByRole("button", { name: "Better" }).click();
  expect((await sent).ok()).toBeTruthy();
  let cleared = 0;
  const count = (r: { url(): string }) => { if (r.url().endsWith("/llm/trials/outcomes")) cleared++; };
  page.on("request", count);
  await card.getByRole("button", { name: "Prefer #2" }).click();
  await expect(card.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /helped 1 of 1/ })).toHaveCount(0);
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { pressed: true })).toHaveCount(0);
  page.off("request", count);
  expect(cleared).toBe(0);
  sent = outcome();
  await card.getByRole("button", { name: "Better" }).click();
  expect((await sent).ok()).toBeTruthy();

  // The larger view: By aspect, then flipped with Space at the same zoom.
  await card.getByRole("button", { name: "Open #2 larger" }).click();
  const view = page.getByRole("dialog", { name: "Compare #1 and #2" });
  await expect(view).toBeVisible();
  await view.getByRole("button", { name: "By aspect", exact: true }).click();
  sent = outcome();
  await view.getByRole("button", { name: "Light: #2" }).click();
  expect((await sent).ok()).toBeTruthy();
  sent = outcome();
  await view.getByRole("button", { name: "Framing: #1" }).click();
  expect((await sent).ok()).toBeTruthy();
  await expect(view.getByRole("button", { name: "By aspect", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(view.getByRole("button", { name: "Better" })).toHaveAttribute("aria-pressed", "true");
  // Another aspect, from a menu that Escape closes alone.
  const more = view.getByRole("dialog", { name: "Add an aspect" });
  await view.getByRole("button", { name: "Aspect", exact: true }).click();
  await expect(more).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toHaveCount(0);
  await view.getByRole("button", { name: "Aspect", exact: true }).click();
  await view.getByRole("button", { name: "Add texture" }).click();
  await expect(view.getByRole("group", { name: "Texture", exact: true })).toBeVisible();
  await view.getByRole("button", { name: "Flip (Space)" }).click();
  await expect(view.getByRole("button", { name: "Show #2" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(view.getByRole("button", { name: "Show #1" })).toHaveAttribute("aria-pressed", "true");
  // A control focused from the keyboard keeps its own Space.
  await view.getByRole("button", { name: "Show #2" }).focus();
  await page.keyboard.press("Space");
  await expect(view.getByRole("button", { name: "Show #2" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(view.getByRole("button", { name: "Show #2" })).toHaveAttribute("aria-pressed", "true");
  // A click on the image flips too, zoomed in as well, and Space after it.
  await view.getByRole("button", { name: "Zoom in" }).click();
  await expect(view.getByRole("button", { name: "Fit, now 2×" })).toBeVisible();
  await view.locator("img").last().click({ force: true });
  await expect(view.getByRole("button", { name: "Show #1" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(view.getByRole("button", { name: "Show #2" })).toHaveAttribute("aria-pressed", "true");
  await view.getByRole("button", { name: "Fit, now 2×" }).click();
  await expect(view.getByRole("button", { name: "Fit, now 1×" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(card.getByRole("button", { name: "By aspect", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "Edit by aspect" })).toContainText("Light #2");

  // Kept through a reload.
  await page.reload();
  await expect(card.getByRole("button", { name: "Better" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "By aspect", exact: true })).toHaveAttribute("aria-pressed", "true");

  // Back to the baseline's own recipe: the smile again.
  await card.getByRole("button", { name: "Back to #1's recipe" }).click();
  await expect(page.getByText("Back to #1's recipe.")).toBeVisible();
  await expect(prompt).toHaveValue(/smile/);

  // A third output: now there are two to choose from, the baseline first.
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.getByRole("group", { name: "Your verdict on #3" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Compare", exact: true }).last().click();
  const choose = page.getByRole("dialog", { name: "Compare #3 with" });
  await expect(choose.getByRole("button")).toHaveCount(2);
  await expect(choose.getByRole("button").first()).toHaveAccessibleName("Compare with #1");
  await page.keyboard.press("Escape");
  await expect(choose).toHaveCount(0);

  // Phone: the larger view flips, a tap or the switch, the rows in a sheet below.
  await page.setViewportSize({ width: 390, height: 780 });
  await card.getByRole("button", { name: "Open #1 larger" }).click();
  await expect(view.getByRole("button", { name: "Side by side" })).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Show #1" })).toHaveAttribute("aria-pressed", "true");
  await view.locator("img").last().click({ force: true });
  await expect(view.getByRole("button", { name: "Show #2" })).toHaveAttribute("aria-pressed", "true");
  await expect(view.getByRole("group", { name: "Which you prefer" })).toBeInViewport({ ratio: 1 });
  // By aspect opens the rows and folds them again, the split kept.
  const byAspect = view.getByRole("button", { name: "By aspect", exact: true });
  await expect(byAspect).toHaveAttribute("aria-expanded", "false");
  await byAspect.click();
  await expect(view.getByRole("button", { name: "Light: #2" })).toHaveAttribute("aria-pressed", "true");
  await byAspect.click();
  await expect(view.getByRole("button", { name: "Light: #2" })).toHaveCount(0);
  await expect(byAspect).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await view.getByRole("button", { name: "Show #1" }).click();
  await expect(view.getByRole("button", { name: "Show #1" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await card.scrollIntoViewIfNeeded();
  // Wide enough for the header's own Delete, narrow enough not to fold it into the list.
  await page.setViewportSize({ width: 900, height: 900 });

  // Deleting the thread deletes what the server kept of it.
  const key = await page.evaluate(() => JSON.parse(localStorage.getItem("moire.generate.conversations.v1") ?? "[]")[0]?.key as string);
  expect((await (await request.get(`${API}/llm/trials?thread=${key}`)).json()).trials.length).toBeGreaterThan(0);
  const gone = page.waitForResponse(r => r.request().method() === "DELETE" && new URL(r.url()).pathname === `${API}/llm/trials`);
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await gone).ok()).toBeTruthy();
  expect((await (await request.get(`${API}/llm/trials?thread=${key}`)).json()).trials).toEqual([]);
});

test("Settings: Remember comparisons is off by default, and turns on and off", async ({ page, request }) => {
  await page.goto("/settings?section=llm#llm-memory");
  const keep = page.getByRole("switch", { name: "Remember comparisons" });
  await expect(keep).toHaveAttribute("aria-checked", "false");
  await keep.click();
  await expect(keep).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => (await (await request.get(`${API}/llm/memory`)).json()).settings.trial_history).toBe(true);
  await keep.click();
  await expect(keep).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await (await request.get(`${API}/llm/memory`)).json()).settings.trial_history).toBe(false);
});
