import { expect, test, type Page } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

// Generate's Conversation against the fake LLM server
// (servers/fake_llm_server.py): a first message writes "garden, smile",
// "Make it outdoors" adds snow and lake (the first draft) or scenery (the
// others), and "Remove the smile" takes the smile out. Nothing is queued.

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

function conversation(page: Page) {
  return {
    message: page.getByLabel("Message", { exact: true }),
    send: page.getByRole("button", { name: "Send", exact: true }),
    apply: page.getByRole("button", { name: "Apply changes" }),
    prompt: page.getByLabel("Prompt", { exact: true }),
    recipe: page.getByRole("complementary", { name: "Generation recipe" }),
  };
}

/** A fresh conversation's first turn: the written draft, applied. */
async function writeFirst(page: Page) {
  const { message, send, apply, prompt } = conversation(page);
  await message.fill("A smiling person in a garden");
  await send.click();
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await expect(prompt).toHaveValue(/garden.*smile/);
}

async function drafts(page: Page, n: 1 | 3) {
  await page.getByRole("button", { name: "Drafts" }).click();
  await page.getByRole("option", { name: n === 1 ? "1 draft" : "3 drafts" }).click();
}

test("Conversation drafts: Option N, an unticked change left out, locks holding a change, a stale proposal", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/generate?mode=conversation");
  const { message, send, apply, prompt, recipe } = conversation(page);
  await writeFirst(page);

  // Three drafts: Option 1 adds snow and lake, the other two scenery.
  await drafts(page, 3);
  await message.fill("Make it outdoors");
  await send.click();
  const option1 = page.getByRole("button", { name: "Option 1" });
  await expect(option1).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Option 3" })).toBeVisible();
  const snow = page.getByRole("button", { name: "+ snow" });
  const lake = page.getByRole("button", { name: "+ lake" });
  await expect(snow).toHaveAttribute("aria-pressed", "true");
  await expect(lake).toHaveAttribute("aria-pressed", "true");
  await lake.click();
  await expect(lake).toHaveAttribute("aria-pressed", "false");
  // Another option is its own draft, every change ticked; back on the
  // first, its changes start ticked again.
  await page.getByRole("button", { name: "Option 2" }).click();
  await expect(page.getByRole("button", { name: "+ scenery" })).toHaveAttribute("aria-pressed", "true");
  await expect(snow).toHaveCount(0);
  await option1.click();
  await expect(lake).toHaveAttribute("aria-pressed", "true");
  // Unticked, a change stays out of what Apply takes.
  await lake.click();
  await apply.click();
  await expect(prompt).toHaveValue(/snow/);
  await expect(prompt).not.toHaveValue(/lake/);
  await expect(option1).toHaveCount(0);
  await expect(page.getByText("Recipe updated").last()).toBeVisible();

  // A locked Prompt holds the change: nothing to apply.
  await drafts(page, 1);
  await recipe.getByRole("button", { name: "Lock Prompt" }).click();
  await expect(recipe.getByRole("button", { name: "Unlock Prompt" })).toHaveAttribute("aria-pressed", "true");
  await message.fill("Remove the smile");
  await send.click();
  const held = page.getByRole("button", { name: "Locked · smile" });
  await expect(held).toBeDisabled({ timeout: 30_000 });
  await expect(apply).toBeDisabled();
  // Unlocked it can be applied; a lock on the one tag holds it again.
  await recipe.getByRole("button", { name: "Unlock Prompt" }).click();
  await expect(page.getByRole("button", { name: "smile", exact: true })).toBeEnabled();
  await expect(apply).toBeEnabled();
  await recipe.getByRole("button", { name: "Lock tags" }).click();
  await recipe.getByRole("button", { name: "Lock smile" }).click();
  await expect(held).toBeDisabled();
  await expect(apply).toBeDisabled();
  await recipe.getByRole("button", { name: "Unlock smile" }).click();
  await recipe.getByRole("button", { name: "Done" }).click();
  await expect(apply).toBeEnabled();

  // Another tag added under the proposal leaves it as it is; the tag it
  // removes gone, there is nothing left to apply, and that is said.
  const before = await prompt.inputValue();
  await prompt.fill(before + ", hat");
  await expect(apply).toBeEnabled();
  await prompt.fill("hat");
  await expect(apply).toBeDisabled();
  await expect(page.getByText("The recipe changed. This suggestion is out of date.")).toBeVisible();
  await prompt.fill(before + ", hat");
  await expect(apply).toBeEnabled();
  await page.getByRole("region", { name: "Conversation history" }).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Suggested", { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue(/smile.*hat|hat.*smile/);
});

test("Conversation: a message over an open proposal refines it, a question leaves it not applied", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate?mode=conversation");
  const { message, send, apply } = conversation(page);
  await writeFirst(page);
  await message.fill("Make it outdoors");
  await send.click();
  await expect(page.getByRole("button", { name: "+ snow" })).toBeVisible({ timeout: 30_000 });
  await page.getByText("Edit diagnostics", { exact: true }).last().click();
  await expect(page.getByText(/Validated · .*snow/).last()).toBeVisible();
  // Not gated on Apply or Dismiss: the message refines the open one.
  await message.fill("Frost instead");
  await send.click();
  await expect(page.getByRole("button", { name: "+ frost" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "+ snow" })).toHaveCount(0);
  await expect(page.getByText(/· refined/)).toBeVisible();
  // A question about something else leaves the open one not applied.
  await message.fill("How can we improve this?");
  await send.click();
  await expect(page.getByText("Softer light would help the face read better.")).toBeVisible({ timeout: 30_000 });
  await expect(apply).toHaveCount(0);
  await expect(page.getByText(/· not applied/)).toBeVisible();
});

test("Conversation threads: new, renamed, switched with their own draft and locks, deleted", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate?mode=conversation");
  const { prompt, recipe } = conversation(page);
  await writeFirst(page);
  // Named from its written draft, then renamed.
  await expect(page.getByRole("button", { name: "Garden scene", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Rename conversation" }).click();
  await page.getByLabel("Conversation name").fill("Garden walk");
  await page.getByLabel("Conversation name").press("Enter");
  const garden = page.getByRole("button", { name: "Garden walk", exact: true });
  await expect(garden).toBeVisible();
  await recipe.getByRole("button", { name: "Lock Prompt" }).click();
  const kept = await prompt.inputValue();

  // A new conversation starts empty, unlocked, with nothing said.
  await page.getByRole("button", { name: "New conversation" }).first().click();
  await expect(prompt).toHaveValue("");
  await expect(recipe.getByRole("button", { name: "Lock Prompt" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("Recipe updated")).toHaveCount(0);
  await expect(page.getByText("Describe the image you want to make.")).toBeVisible();
  await prompt.fill("scenery, lake");
  await page.getByRole("button", { name: "Rename conversation" }).click();
  await page.getByLabel("Conversation name").fill("Lake view");
  await page.getByLabel("Conversation name").press("Enter");
  const lakeView = page.getByRole("button", { name: "Lake view", exact: true });
  await expect(lakeView).toBeVisible();

  // Each keeps its own draft, locks and turns.
  await garden.click();
  await expect(prompt).toHaveValue(kept);
  await expect(recipe.getByRole("button", { name: "Unlock Prompt" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Recipe updated")).toBeVisible();
  await lakeView.click();
  await expect(prompt).toHaveValue("scenery, lake");
  await expect(recipe.getByRole("button", { name: "Lock Prompt" })).toHaveAttribute("aria-pressed", "false");

  // Deleted, the next one opens; still so after a reload.
  await page.getByRole("button", { name: "Options for Lake view" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(lakeView).toHaveCount(0);
  await expect(prompt).toHaveValue(kept);
  await expect(page.getByText("Recipe updated")).toBeVisible();
  await page.reload();
  await expect(garden).toBeVisible();
  await expect(lakeView).toHaveCount(0);
  await expect(prompt).toHaveValue(kept);
});

test("Conversation's quick row, an empty negative said on its tile, no part called missing before a tag", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/generate?mode=conversation");
  const { recipe } = conversation(page);
  const quick = recipe.getByRole("group", { name: "Quick settings" });
  const steps = quick.getByLabel("Steps", { exact: true });
  const before = Number(await steps.inputValue());
  await quick.getByRole("button", { name: "More Steps" }).click();
  await expect(steps).toHaveValue(String(before + 1));
  // Off the workflow's own: a dot that puts it back.
  await quick.getByRole("button", { name: "Reset Steps" }).click();
  await expect(steps).toHaveValue(String(before));
  await expect(quick.getByRole("button", { name: "Reset Steps" })).toHaveCount(0);
  // The image count is set here, and Queue says it.
  const images = Number(await quick.getByLabel("Images", { exact: true }).inputValue());
  await quick.getByRole("button", { name: "More Images" }).click();
  await expect(page.getByRole("button", { name: "Queue" })).toHaveText(`Queue ×${images + 1}`);
  // The seed's control drops down from its cell.
  await quick.getByRole("button", { name: "Seed", exact: true }).click();
  await quick.getByRole("button", { name: "Fixed" }).click();
  await expect(quick.getByRole("button", { name: "Seed", exact: true })).toHaveText(/\d{3}/);
  await expect(recipe.getByRole("button", { name: /^Negative/ })).toContainText("Not set");
  await expect(recipe.getByText("Missing", { exact: true })).toHaveCount(0);
  await writeFirst(page);
  await expect(recipe.getByText("Missing", { exact: true }).first()).toBeVisible();
});

test("Phone Conversation scrolls settings away and keeps the draft across views", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 568 });
  await page.goto("/generate?mode=conversation");
  const { recipe, message } = conversation(page);
  await message.fill("Try another pose");
  await page.getByRole("button", { name: "Recipe", exact: true }).click();
  await expect(message).toBeHidden();
  const quick = recipe.getByRole("group", { name: "Quick settings" });
  await expect(quick).toBeVisible();
  await recipe.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => quick.evaluate(el =>
    el.getBoundingClientRect().top - el.closest("aside")!.getBoundingClientRect().top
  )).toBeLessThan(-20);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(message).toHaveValue("Try another pose");
});

test("Phone recipe fits a narrow viewport with a long conversation name", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/generate?mode=conversation");
  await page.getByRole("button", { name: "Conversation menu" }).click();
  await page.getByText("Rename conversation", { exact: true }).click();
  const name = page.getByLabel("Conversation name");
  await name.fill("A long conversation about a garden in the mountains");
  await name.press("Enter");
  const toggle = page.getByRole("button", { name: "Recipe", exact: true });
  await toggle.click();
  const { recipe } = conversation(page);
  await expect(recipe).toBeVisible();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(await recipe.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("Phone swipes between Chat and Recipe", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto("/generate?mode=conversation");
  const { message, recipe } = conversation(page);
  await expect(message).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const swipe = async (x: number, dx: number, dy = 0) => {
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: 360 }] });
    for (let i = 1; i <= 5; i++) {
      await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * i / 5, y: 360 + dy * i / 5 }] });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe(280, -80, 140);
  await expect(message).toBeVisible();
  await swipe(280, -180);
  await expect(recipe).toBeVisible();
  await swipe(80, 180);
  await expect(message).toBeVisible();
});

test("Phone composer stays in view and compacts when reading earlier messages", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 640 });
  await page.goto("/generate?mode=conversation");
  const { message } = conversation(page);
  const history = page.getByRole("region", { name: "Conversation history" });
  const form = message.locator("xpath=ancestor::form");
  await expect(form).toBeInViewport({ ratio: 1 });
  await message.evaluate(el => el.blur());
  // Give the history enough content to scroll without generating a long thread.
  await history.evaluate(el => { (el.firstElementChild as HTMLElement).style.minHeight = "1800px"; });
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const full = await form.evaluate(el => el.clientHeight);
  await history.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(() => form.evaluate(el => el.clientHeight)).toBeLessThan(full);
  const selector = page.getByRole("group", { name: "View" });
  await expect(page.getByLabel("Show generation controls")).toBeVisible();
  expect(await selector.evaluate(el => Math.abs(el.getBoundingClientRect().left + el.clientWidth / 2 - innerWidth / 2))).toBeLessThan(2);
  await page.getByLabel("Show generation controls").click();
  await expect(page.getByLabel("New conversation", { exact: true })).toBeVisible();
  await expect(form).toBeInViewport({ ratio: 1 });
  await message.focus();
  await expect.poll(() => form.evaluate(el => el.clientHeight)).toBe(full);
  await message.blur();
  await page.getByRole("button", { name: "Scroll to bottom" }).click();
  await expect.poll(() => form.evaluate(el => el.clientHeight)).toBe(full);
  expect(await form.evaluate(el => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return false;
    }
    return true;
  })).toBe(true);
});
