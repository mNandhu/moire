import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { resetConversations, resetLlm } from "./helpers";
import { batches, FAKE_COMFY, prepareRunWorkflow, resetRun, RUNS } from "./runs";

// Calibration for real: the server's own sweep on the fake ComfyUI, with no
// LLM set up.

const USED = "illustriousXL_v01";
const shot = (page: Page, name: string) => process.env.SHOTS_DIR
  ? page.waitForTimeout(400).then(() => page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` })) : undefined;

/** The checkpoint's profile, from its list. */
async function profile(page: Page) {
  await page.getByRole("button", { name: /^Checkpoint/ }).first().click();
  const about = page.getByRole("group", { name: `About ${USED}` });
  await expect(about.getByRole("button", { name: "Calibrate" })).toBeVisible();
  return about;
}

test.beforeAll(async ({ request }) => { await prepareRunWorkflow(request); });

test.beforeEach(async ({ page, request }) => {
  await resetLlm(request);
  await resetConversations(request);
  await request.delete(`${RUNS}/findings`);
  await page.setViewportSize({ width: 1400, height: 1000 });
});
test.afterEach(async ({ request }) => { await resetRun(request); });

test("beside the batches: offered once, narrowed, run, picked, looked at closer, and its finding used and removed", async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto("/generate");
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  const before = await batches(request);

  // The offer, turned down: Calibrate stays, and nothing was queued.
  let about = await profile(page);
  await expect(about.getByText("Not calibrated yet")).toBeVisible();
  await about.getByRole("button", { name: "Dismiss" }).click();
  await expect(about.getByText("Not calibrated yet")).toHaveCount(0);
  await expect(page.getByLabel("Search options")).toBeFocused();
  // By keys, from the search box into the profile.
  await page.keyboard.press("Tab");
  await expect(about.getByRole("button", { name: "Calibrate" })).toBeFocused();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: `Calibrate ${USED}` });
  await expect(panel.getByRole("button", { name: "CFG 7.5" })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "calibration-panel-desktop");

  // Fewer values, one of the user's own, and none at all is no calibration.
  for (const v of ["CFG 3", "CFG 4.5", "CFG 9"]) await panel.getByRole("button", { name: v, exact: true }).click();
  const steps = panel.getByRole("group", { name: "Steps" });
  await expect(steps.getByRole("button", { pressed: true })).not.toHaveCount(0);
  while (await steps.getByRole("button", { pressed: true }).count()) await steps.getByRole("button", { pressed: true }).first().click();
  await steps.getByRole("button", { name: "Add a steps value" }).click();
  await page.keyboard.type("900");
  await expect(steps.getByRole("textbox")).toHaveAttribute("aria-invalid", "true");
  await steps.getByRole("textbox").fill("12");
  await page.keyboard.press("Enter");
  await expect(steps.getByRole("button", { name: "Steps 12" })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: "Run up to 5 images" })).toBeVisible();
  expect(await batches(request)).toBe(before);

  // A double click is one run.
  await panel.getByRole("button", { name: /^Run up to/ }).dblclick();
  await expect(panel).toHaveCount(0);
  const card = page.getByRole("complementary", { name: "Output" }).getByRole("region", { name: "Calibration", exact: true });
  const which = card.getByRole("radiogroup", { name: "Choose a CFG" });
  await expect(which.getByRole("radio")).toHaveCount(2, { timeout: 60_000 });
  await expect(which).toContainText("now");
  await expect(card.getByText("2 of 5")).toBeVisible();
  const next = card.getByRole("button", { name: "Choose steps" });
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await shot(page, "calibration-pick-side-desktop");

  // By keys: the arrows pick.
  await which.getByRole("button", { name: "Choose CFG 7.5" }).click();
  await expect(which.getByRole("radio", { name: /^7\.5/ })).toBeChecked();
  await card.getByRole("button", { name: "Closer to 7.5" }).click();
  await expect(which.getByRole("radio")).toHaveCount(3, { timeout: 60_000 });
  await which.getByRole("radio", { name: /^7\.5/ }).click();
  await next.click();
  const steps2 = card.getByRole("radiogroup", { name: "Choose steps" });
  await expect(steps2.getByRole("radio")).toHaveCount(2, { timeout: 60_000 });
  await steps2.getByRole("radio", { name: /^12/ }).click();
  await card.getByRole("button", { name: "Finish" }).click();
  await expect(card.getByText("CFG 7.5, Steps 12")).toBeVisible();
  await expect(card.getByText("Finished")).toBeVisible();

  // Still there after a reload, until taken away.
  await page.reload();
  await expect(card.getByText("CFG 7.5, Steps 12")).toBeVisible();
  about = await profile(page);
  await expect(about.getByText("one prompt, one seed").first()).toBeVisible();
  await shot(page, "calibration-finding-desktop");
  await about.getByRole("button", { name: "Use CFG 7.5" }).click();
  await expect(page.getByRole("button", { name: "Sampling" })).toContainText("7.5");
  about = await profile(page);
  const found = about.getByRole("listitem").filter({ hasText: "one prompt, one seed" });
  await expect(found).toHaveCount(2);
  await about.getByRole("button", { name: "Remove" }).first().click();
  await expect(found).toHaveCount(1);
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card).toHaveCount(0);
});

/** Calibrate opens, says why not, and can't be started. */
async function refused(page: Page) {
  await (await profile(page)).getByRole("button", { name: "Calibrate" }).click();
  const panel = page.getByRole("dialog", { name: `Calibrate ${USED}` });
  await expect(panel.getByRole("alert")).toHaveText("Not from a private turn or recipe");
  await expect(panel.getByRole("button", { name: "Run", exact: true })).toHaveAttribute("aria-disabled", "true");
  await panel.getByRole("button", { name: "Cancel" }).click();
}

test("not from a private turn: in its conversation, in Manual with the same draft, or after a reload", async ({ page, request }) => {
  const plans: string[] = [];
  page.on("request", r => { if (/\/generate\/runs(\/plan)?$/.test(r.url()) && r.method() === "POST") plans.push(r.url()); });
  await page.goto("/generate?mode=conversation");
  await page.getByRole("button", { name: "Memory options" }).click();
  await page.getByRole("menuitem", { name: "Use private turn" }).click();
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  await refused(page);
  // Off again: the recipe was written under it all the same.
  await page.getByRole("button", { name: "Memory options (private turn)" }).click();
  await page.getByRole("menuitem", { name: "Turn off private turn" }).click();
  await refused(page);
  await page.getByRole("button", { name: "Manual", exact: true }).click();
  await expect(page).not.toHaveURL(/mode=conversation/);
  await refused(page);
  await page.reload();
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist, gulls");
  await refused(page);
  expect(plans).toEqual([]);
  expect(await (await request.get(`${RUNS}/active`)).json()).toBeNull();
});

test("not from a private draft taken into a conversation with nothing private in it, there and back", async ({ page }) => {
  const plans: string[] = [];
  page.on("request", r => { if (/\/generate\/runs(\/plan)?$/.test(r.url()) && r.method() === "POST") plans.push(r.url()); });
  // As Remix leaves it for an image another conversation made privately.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("marked")) return;
    sessionStorage.setItem("marked", "1");
    localStorage.setItem("moire.generate.draftPrivate", "true");
  });
  await page.goto("/generate");
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  await refused(page);
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(/mode=conversation/);
  await refused(page);
  await page.getByRole("button", { name: "Manual", exact: true }).click();
  await expect(page).not.toHaveURL(/mode=conversation/);
  await refused(page);
  expect(plans).toEqual([]);
});

test("in a conversation: the card in its log, one run at a time, on reload and a phone, and stopped with its conversation", async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto("/generate?mode=conversation");
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  let about = await profile(page);
  await about.getByRole("button", { name: "Calibrate" }).click();
  const panel = page.getByRole("dialog", { name: `Calibrate ${USED}` });
  await expect(panel.getByRole("button", { name: "CFG 7.5" })).toBeVisible();
  await panel.getByRole("button", { name: /^Run up to/ }).click();
  const card = page.getByRole("region", { name: "Conversation history" }).getByRole("region", { name: "Calibration", exact: true });
  const which = card.getByRole("radiogroup", { name: "Choose a CFG" });
  await expect(which.getByRole("radio")).toHaveCount(5, { timeout: 90_000 });
  await shot(page, "calibration-pick-desktop");

  // Its images are the conversation's: numbered, and opened larger.
  await card.getByRole("button", { name: "Open CFG 3 larger" }).click();
  const larger = page.getByRole("dialog", { name: /larger$/ });
  await expect(larger.getByText("CFG 3")).toBeVisible();
  await expect(larger.getByRole("button", { name: "Continue from this" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(larger.getByText("CFG 4.5")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("button", { name: "Open CFG 3 larger" })).toBeFocused();

  // Phone: two across, nothing sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(which.getByRole("radio")).toHaveCount(5);
  const columns = await which.getByRole("list").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  expect(columns).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shot(page, "calibration-pick-phone");
  await page.setViewportSize({ width: 1400, height: 1000 });

  // Another can't start meanwhile; the panel says where it is.
  await page.goto("/generate");
  about = await profile(page);
  await about.getByRole("button", { name: "Calibrate" }).click();
  await expect(panel.getByText("A calibration is going in a conversation.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Run up to/ })).toHaveAttribute("aria-disabled", "true");
  await panel.getByRole("link", { name: "Show it" }).click();
  await expect(card).toBeVisible();
  await expect(page).not.toHaveURL(/run=/);

  // Deleting says that it stops, and stops it.
  await page.setViewportSize({ width: 900, height: 900 });
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await expect(page.getByText("Its calibration stops. Generated images and batches will be kept.")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(async () => (await request.get(`${RUNS}/active`)).json()).toBeNull();
});

test("Pause, Resume and Stop, with what was made still to pick from", async ({ page, request }) => {
  test.setTimeout(120_000);
  await request.post(`${FAKE_COMFY}/fake/run?seconds=2`);
  await page.goto("/generate");
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dusk, boats");
  await (await profile(page)).getByRole("button", { name: "Calibrate" }).click();
  await page.getByRole("dialog", { name: `Calibrate ${USED}` }).getByRole("button", { name: /^Run up to/ }).click();
  const card = page.getByRole("region", { name: "Calibration", exact: true });
  await expect(card.getByRole("button", { name: /^Open CFG/ })).toHaveCount(1, { timeout: 30_000 });
  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  // Focus isn't lost with the button that had it.
  await expect.poll(() => card.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await card.getByRole("button", { name: "Resume" }).click();
  await expect(card.getByRole("button", { name: /^Open CFG/ })).toHaveCount(3, { timeout: 30_000 });
  await card.getByRole("button", { name: "Stop" }).click();
  await expect(card.getByText("Stopped")).toBeVisible({ timeout: 30_000 });
  await card.getByRole("radio").first().click();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByRole("button", { name: "Use", exact: true })).toBeVisible();
});
