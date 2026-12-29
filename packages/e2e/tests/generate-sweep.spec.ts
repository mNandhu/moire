import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, resetConversations, resetLlm, viewerUrl } from "./helpers";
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
  const select = card.getByRole("button", { name: "Select", exact: true });
  await expect(select).toBeVisible({ timeout: 60_000 });
  await expect(card.getByText("2 of 5")).toBeVisible();
  await shot(page, "calibration-ask-desktop");
  await select.click();
  const picker = page.getByRole("dialog", { name: "Choose a CFG" });
  await expect(picker.getByRole("radio")).toHaveCount(2);
  await expect(picker).toContainText("current");
  await expect(picker.getByRole("button", { name: "Next: steps" })).toHaveAttribute("aria-disabled", "true");

  // A closer look joins them in the open panel.
  await picker.getByRole("radio", { name: /^7\.5/ }).click();
  await picker.getByRole("button", { name: /^Also try [\d.]+$/ }).click();
  await expect(picker.getByRole("radio")).toHaveCount(3, { timeout: 60_000 });
  await expect(picker.getByRole("radio", { name: /^7\.5/ })).toBeChecked();
  await picker.getByRole("button", { name: "Use 7.5, then try steps" }).click();
  await expect(picker).toHaveCount(0);
  await expect(select).toBeVisible({ timeout: 60_000 });
  await select.click();
  const steps2 = page.getByRole("dialog", { name: "Choose steps" });
  await expect(steps2.getByRole("radio")).toHaveCount(2);
  await steps2.getByRole("radio", { name: /^12/ }).click();
  await steps2.getByRole("button", { name: "Use 12 and finish" }).click();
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

test("not from what a private batch made, though no conversation here knows it: Queue again, Edit and queue, Remix", async ({ page, request }) => {
  type Queued = { _id: number; inputs: { private?: boolean } };
  const sent = (path: RegExp) => page.waitForResponse(r => r.request().method() === "POST" && path.test(r.url())).then(r => r.json() as Promise<Queued>);
  await page.goto("/generate");
  await page.evaluate(() => localStorage.setItem("moire.generate.draftPrivate", "true"));
  await page.reload();
  await page.getByLabel("Prompt", { exact: true }).fill("harbour at dawn, boats, mist");
  let queued = sent(/\/generate\/batches$/);
  await page.getByRole("button", { name: /^Queue \d+ image/ }).click();
  const batch = await queued;
  expect(batch.inputs.private).toBe(true);
  // As on another device, or once its conversation is deleted.
  const forget = async () => {
    await page.goto("/generations");
    await page.evaluate(() => localStorage.clear());
  };
  await forget();
  await page.goto(`/generations/${batch._id}`);
  queued = sent(/\/requeue$/);
  await page.getByRole("button", { name: "Queue again" }).click();
  const again = await queued;
  expect(again.inputs.private).toBe(true);
  await expect(page).toHaveURL(new RegExp(`/generations/${again._id}$`));
  await page.getByRole("button", { name: "Edit and queue" }).click();
  await refused(page);

  await forget();
  const image = async () => {
    const b = await (await request.get(`${API}/generate/batches/${batch._id}`)).json();
    return b.requests.flatMap((r: { outputs: { image_id: string; in_library: boolean }[] }) => r.outputs).find((o: { in_library: boolean }) => o.in_library)?.image_id ?? "";
  };
  await expect.poll(image, { timeout: 60_000 }).not.toBe("");
  await page.goto(viewerUrl(await image()));
  // "Remix" alone until the image's own workflow is known.
  await page.getByRole("button", { name: "Remix with" }).click();
  await page.getByRole("option").first().click();
  await expect(page.getByText("Remixing an image")).toBeVisible();
  await refused(page);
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
  const select = card.getByRole("button", { name: "Select", exact: true });
  await expect(select).toBeVisible({ timeout: 90_000 });

  // All of them at once, larger than on the card, and zoomed as one.
  const small = (await card.getByRole("button", { name: "Open CFG 3 larger" }).boundingBox())!;
  await select.click();
  const picker = page.getByRole("dialog", { name: "Choose a CFG" });
  const radios = picker.getByRole("radio");
  await expect(radios).toHaveCount(5);
  await expect(radios).toHaveText([/^3\D*[\d.]+ s$/, /^4\.5/, /^6current/, /^7\.5/, /^9/]);
  await shot(page, "calibration-pick-desktop");
  const images = picker.locator("img");
  await expect(images).toHaveCount(5);
  expect((await images.first().boundingBox())!.width).toBeGreaterThan(small.width * 1.4);
  for (const img of await images.all()) await expect(img).toBeInViewport({ ratio: 0.99 });
  const zoom = picker.getByRole("slider", { name: "Zoom" });
  await zoom.fill("2");
  const scrolls = () => images.evaluateAll(all => all.map(img => {
    let el: Element = img;
    while (getComputedStyle(el).overflowX !== "auto") el = el.parentElement!;
    return [Math.round(el.scrollLeft), Math.round(el.scrollTop)].join();
  }));
  const from = await scrolls();
  const box = (await radios.nth(1).boundingBox())!;
  await page.mouse.move(box.x + 100, box.y - 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y - 100, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => new Set(await scrolls()).size).toBe(1);
  expect((await scrolls())[0]).not.toBe(from[0]);
  // That was a drag, not a pick.
  await expect(picker.getByRole("radio", { checked: true })).toHaveCount(0);
  await shot(page, "calibration-pick-zoomed-desktop");
  // A pinch on a trackpad is the wheel with Ctrl: the slider follows.
  await page.keyboard.down("Control");
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -25);
  await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(3);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 25);
  await page.keyboard.up("Control");
  await expect(zoom).toHaveValue("1");
  await images.nth(1).click();
  await expect(radios.nth(1)).toBeChecked();

  // Hidden, in an order of their own, here and on the card.
  await picker.getByRole("button", { name: "Hide values" }).click();
  await expect(radios).toHaveText(["A", "B", "C", "D", "E"]);
  await expect(picker.getByRole("radio", { checked: true })).toHaveCount(1);
  await shot(page, "calibration-pick-hidden-desktop");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Open image A larger" })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Open CFG/ })).toHaveCount(0);

  // Phone: one at a time, swiped or by the row; or two across. Nothing sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(select).toBeVisible();
  await shot(page, "calibration-ask-phone");
  await select.click();
  await expect(picker.getByRole("button", { name: "One at a time" })).toHaveAttribute("aria-pressed", "true");
  await expect(radios.nth(0)).toBeChecked();
  await expect(picker.getByRole("button", { name: "Use A, then try steps" })).toBeInViewport({ ratio: 1 });
  await shot(page, "calibration-pick-hidden-phone");
  await page.keyboard.press("ArrowRight");
  await expect(radios.nth(1)).toBeChecked();
  await picker.getByRole("button", { name: "Hide values" }).click();
  await expect(radios).toHaveText([/^3\D*[\d.]+ s$/, /^4\.5/, /^6current/, /^7\.5/, /^9/]);
  await radios.nth(4).click();
  await expect(picker.getByRole("button", { name: "Use 9, then try steps" })).toBeVisible();
  await shot(page, "calibration-pick-phone");
  await picker.getByRole("button", { name: "Side by side" }).click();
  const columns = await picker.getByRole("radiogroup").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  expect(columns).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shot(page, "calibration-pick-all-phone");
  await picker.getByRole("button", { name: "Close" }).click();
  await expect(select).toBeFocused();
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
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await expect(page.getByText("Its calibration stops. Its messages, comparisons and added pictures are deleted on every device. Generated images are kept.")).toBeVisible();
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
  // In one column the card scrolls away under the page's header, not over it.
  await page.setViewportSize({ width: 820, height: 500 });
  await expect(async () => {
    await card.evaluate(el => {
      let page = el.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement!;
      page.scrollTop += el.getBoundingClientRect().top + 60;
    });
    expect(await card.evaluate(el => Math.round(el.getBoundingClientRect().top))).toBe(-60);
  }).toPass({ timeout: 10_000 });
  await expect(card.getByRole("heading").first()).not.toBeInViewport();
  await expect(page.getByRole("heading", { name: "Generate", exact: true })).toBeInViewport();
  await shot(page, "calibration-one-column");
  await page.setViewportSize({ width: 1400, height: 1000 });
  await card.getByRole("button", { name: "Stop" }).click();
  await expect(card.getByText("Stopped")).toBeVisible({ timeout: 30_000 });
  await card.getByRole("button", { name: "Select", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose a CFG" });
  await picker.getByRole("radio").first().click();
  await picker.getByRole("button", { name: /^Save / }).click();
  await expect(card.getByRole("button", { name: "Use", exact: true })).toBeVisible();
});
