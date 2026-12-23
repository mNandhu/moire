import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, FAKE_COMFY_RUN, COMFY_PORT, resetConversations, resetLlm } from "./helpers";

// Calibration for real: the server's own sweep on the fake ComfyUI, with no
// LLM set up. Needs Generate set up (generate-run.spec.ts first).

const FAKE_COMFY = `http://127.0.0.1:${COMFY_PORT}`;
const RUNS = `${API}/generate/runs`;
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
const batches = async (request: APIRequestContext) => {
  const r = await (await request.get(`${API}/generate/batches?limit=200`)).json();
  return ((r.items ?? r.batches ?? r) as unknown[]).length;
};

test.beforeEach(async ({ page, request }) => {
  await resetLlm(request);
  await resetConversations(request);
  await request.delete(`${RUNS}/findings`);
  await page.setViewportSize({ width: 1400, height: 1000 });
});
test.afterEach(async ({ request }) => {
  const active = await (await request.get(`${RUNS}/active`)).json();
  if (active) await request.post(`${RUNS}/${active.id}/stop`);
  await request.post(`${FAKE_COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
});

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
  await expect(panel.getByText("Up to 5")).toBeVisible();
  expect(await batches(request)).toBe(before);

  // A double click is one run.
  await panel.getByRole("button", { name: "Start calibration" }).dblclick();
  await expect(panel).toHaveCount(0);
  const card = page.getByRole("complementary", { name: "Output" }).getByRole("region", { name: "Calibration", exact: true });
  const which = card.getByRole("radiogroup", { name: "Which CFG?" });
  await expect(which.getByRole("radio")).toHaveCount(2, { timeout: 60_000 });
  await expect(which).toContainText("now");
  await expect(card.getByText("2 of 5")).toBeVisible();
  const next = card.getByRole("button", { name: "Next: steps" });
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await shot(page, "calibration-pick-side-desktop");

  // By keys: the arrows pick.
  await which.getByRole("radio").first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(which.getByRole("radio", { name: /^7\.5/ })).toBeChecked();
  await card.getByRole("button", { name: "Closer to 7.5" }).click();
  await expect(which.getByRole("radio")).toHaveCount(3, { timeout: 60_000 });
  await which.getByRole("radio", { name: /^7\.5/ }).click();
  await next.click();
  const steps2 = card.getByRole("radiogroup", { name: "Which steps?" });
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

test("in a conversation: the card in its log, one run at a time, on reload and a phone, and stopped with its conversation", async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto("/generate?mode=conversation");
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  let about = await profile(page);
  await about.getByRole("button", { name: "Calibrate" }).click();
  const panel = page.getByRole("dialog", { name: `Calibrate ${USED}` });
  await expect(panel.getByRole("button", { name: "CFG 7.5" })).toBeVisible();
  await panel.getByRole("button", { name: "Start calibration" }).click();
  const card = page.getByRole("region", { name: "Conversation history" }).getByRole("region", { name: "Calibration", exact: true });
  const which = card.getByRole("radiogroup", { name: "Which CFG?" });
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
  await expect(panel.getByRole("button", { name: "Start calibration" })).toHaveAttribute("aria-disabled", "true");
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
  await page.getByRole("dialog", { name: `Calibrate ${USED}` }).getByRole("button", { name: "Start calibration" }).click();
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
