import { expect, test, type Locator, type Page } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

// Generate's Conversation against the fake LLM server
// (servers/fake_llm_server.py): a first message writes "garden, smile",
// "Make it outdoors" adds snow and lake (the first draft) or scenery (the
// others), and "Remove the smile" takes the smile out; "The fog is barely
// there" turns fog up a step. Nothing is queued.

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

/** The same on a phone, where the recipe is on its own side. */
async function writeFirstOnPhone(page: Page) {
  const { message, send, apply } = conversation(page);
  await message.fill("A smiling person in a garden");
  await send.click();
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await expect(page.getByText("Recipe updated")).toBeVisible();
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

test("Conversation: a message over an open proposal refines it, a question leaves it open", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate?mode=conversation");
  const { message, send, apply, prompt } = conversation(page);
  await writeFirst(page);
  await message.fill("Make it outdoors");
  await send.click();
  await expect(page.getByRole("button", { name: "+ snow" })).toBeVisible({ timeout: 30_000 });
  // Its checks are a debugging aid: behind a button.
  await page.getByRole("button", { name: "Edit diagnostics" }).last().click();
  await expect(page.getByText(/Validated · .*snow/).last()).toBeVisible();
  // Not gated on Apply or Dismiss: the message refines the open one.
  await message.fill("Frost instead");
  await send.click();
  await expect(page.getByRole("button", { name: "+ frost" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "+ snow" })).toHaveCount(0);
  await expect(page.getByText(/· refined/)).toBeVisible();
  // A question leaves the open one there, to apply after its answer.
  await message.fill("How can we improve this?");
  await send.click();
  await expect(page.getByText("Softer light would help the face read better.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/· not applied/)).toHaveCount(0);
  // The question reads after what it was asked over.
  const top = async (l: Locator) => (await l.boundingBox())!.y;
  expect(await top(page.getByRole("button", { name: "+ frost" }))).toBeLessThan(await top(page.getByRole("region", { name: "Conversation history" }).getByText("How can we improve this?", { exact: true })));
  await apply.click();
  await expect(prompt).toHaveValue(/frost/);
});

test("Conversation: a tag that comes out too weak is weighed in place, refined over the open change and put back", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate?mode=conversation");
  const { message, send, apply, prompt, recipe } = conversation(page);
  await writeFirst(page);
  await prompt.fill("garden, (smile, fog:1.2), hat");
  await message.fill("The fog is barely there");
  await send.click();
  await expect(page.getByRole("button", { name: "fog 1.2 → 1.3", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  await expect(page.getByText("I'll turn the fog up.")).toBeVisible();
  // Asked again over the open change: one change, a step further.
  await message.fill("The fog is barely there still");
  await send.click();
  await expect(page.getByRole("button", { name: "fog 1.2 → 1.4", exact: true })).toBeVisible({ timeout: 30_000 });
  await apply.click();
  await expect(prompt).toHaveValue("garden, (smile, (fog:1.4):1.2), hat");
  // In the applied turn it reads the same.
  await page.getByText("1 updated").last().click();
  await expect(page.getByText("fog 1.2 → 1.4", { exact: true })).toBeVisible();
  // A locked tag stays, and the reply says why.
  await recipe.getByRole("button", { name: "Lock tags" }).click();
  await recipe.getByRole("button", { name: "Lock hat" }).click();
  await message.fill("The hat is barely there");
  await send.click();
  await expect(page.getByText("I left the weight of hat: it is locked.")).toBeVisible({ timeout: 30_000 });
  await expect(apply).toHaveCount(0);
  await message.fill("Put the fog back to normal");
  await send.click();
  await expect(page.getByRole("button", { name: "fog 1.4 → 1.0", exact: true })).toBeVisible({ timeout: 30_000 });
  await apply.click();
  await expect(prompt).toHaveValue("garden, (smile, (fog:1):1.2), hat");
});

test("Conversation: a message over the first draft, nothing applied yet, refines it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate?mode=conversation");
  const { message, send, apply, prompt } = conversation(page);
  await message.fill("A smiling person in a garden");
  await send.click();
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await message.fill("Make it outdoors");
  const asked = page.waitForRequest(r => r.url().endsWith("/llm/edit"));
  await send.click();
  const body = (await asked).postDataJSON();
  // Sent as the prompt it would make, and as data.
  expect(body.current).toMatch(/garden.*smile/);
  expect(body.open_suggestion).toMatchObject({ off: [], draft: { current: "" }, on: ["garden", "smile"].map(after => ({ field: "Prompt", before: "", after })) });
  await expect(page.getByText(/· refined/)).toBeVisible({ timeout: 30_000 });
  await apply.click();
  // What the model didn't repeat is still there.
  await expect(prompt).toHaveValue(/garden.*smile.*snow/);
});

/** What in a settings group spills: a control or its text past its own
 * cell, or two controls over each other. Cut-off names are meant. */
function misfits(group: Locator) {
  return group.evaluate((el) => {
    const right = (e: Element) => {
      const text = document.createRange();
      text.selectNodeContents(e);
      return Math.max(e.getBoundingClientRect().right, text.getBoundingClientRect().right);
    };
    const name = (e: Element) => e.getAttribute("aria-label") || e.textContent || e.tagName;
    const seen = (what: string) => [...el.querySelectorAll(what)].filter(e => e.getBoundingClientRect().width > 2);
    const controls = seen("button, input, label");
    const found = seen("button, input, label, span").flatMap((e) => {
      const grid = e.closest(".grid, .run-settings-grid, .run-settings-column");
      const cell = grid && [...grid.children].find(c => c.contains(e));
      const cut = e.closest(".truncate") || e.querySelector(".truncate");
      const edge = cut ? e.getBoundingClientRect().right : right(e);
      return cell && edge > cell.getBoundingClientRect().right + 1 ? [`${name(e)} past its cell`] : [];
    });
    controls.forEach((a, i) => controls.slice(i + 1).forEach((b) => {
      if (a.contains(b) || b.contains(a)) return;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 2)
        found.push(`${name(a)} over ${name(b)}`);
    }));
    // A cell can grow with what is in it, so the group's own edge counts too.
    controls.forEach((e) => {
      if (e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1) found.push(`${name(e)} past the group`);
    });
    if (el.getBoundingClientRect().right > innerWidth) found.push("group past the window");
    return found;
  });
}

test("Generate's settings fit beside an open or folded sidebar on a small laptop", async ({ page }) => {
  test.setTimeout(90_000);
  for (const [mode, name] of [["manual", "Run settings"], ["conversation", "Quick settings"]]) {
    for (const folded of [false, true]) {
      await page.goto("/overview");
      await page.evaluate(f => {
        localStorage.setItem("sidebar:collapsed", f ? "1" : "0");
        // An image made before: its long seed shows beside Fixed.
        localStorage.setItem("moire.generate.lastSeed", JSON.stringify({ batch: 0, seed: 976712345678901 }));
      }, folded);
      await page.goto(`/generate?mode=${mode}`);
      const group = page.getByRole("group", { name, exact: true });
      // The last cell to come, once the workflow is read.
      await expect(group.getByText("Per request", { exact: true })).toBeVisible();
      for (const width of [1024, 1100, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(() => misfits(group), { message: `${mode} at ${width}, sidebar ${folded ? "folded" : "open"}` }).toEqual([]);
      }
      if (mode !== "manual") continue;
      // A fixed seed can be read, not just fit.
      await group.getByRole("button", { name: /^Fixed/ }).click();
      for (const width of [1024, 1300, 1440, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(async () => (await group.getByRole("spinbutton", { name: "Seed", exact: true }).boundingBox())?.width, { message: `seed at ${width}` }).toBeGreaterThan(50);
        expect(await misfits(group)).toEqual([]);
      }
      await group.getByRole("button", { name: "Random", exact: true }).click();
    }
  }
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
  await page.getByRole("dialog", { name: "Seed" }).getByRole("button", { name: "Fixed" }).click();
  await page.keyboard.press("Escape");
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
  await page.getByRole("button", { name: /^Conversations: / }).click();
  await page.getByRole("button", { name: "Options for New conversation" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const name = page.getByLabel("Conversation name");
  await name.fill("A long conversation about a garden in the mountains");
  await name.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Conversations" })).toHaveCount(0);
  const toggle = page.getByRole("button", { name: "Recipe", exact: true });
  await toggle.click();
  const { recipe } = conversation(page);
  await expect(recipe).toBeVisible();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(await recipe.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("Phone conversation list: opens from the header, full or compact, to start, switch, rename and delete", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/generate?mode=conversation");
  await writeFirstOnPhone(page);
  const opener = page.getByRole("button", { name: /^Conversations: / });
  const list = page.getByRole("dialog", { name: "Conversations" });
  const row = (name: string) => list.getByRole("button", { name, exact: true });
  await opener.click();
  await expect(row("Garden scene")).toHaveAttribute("aria-current", "true");
  // A finger's size, and nothing wider than the screen.
  expect((await row("Garden scene").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await list.getByRole("button", { name: "New conversation" }).first().click();
  await expect(list).toHaveCount(0);
  await expect(page.getByText("Describe the image you want to make.")).toBeVisible();

  // Tapping a name opens that conversation, and nothing else.
  await opener.click();
  await row("Garden scene").click();
  await expect(list).toHaveCount(0);
  await expect(page.getByText("A smiling person in a garden")).toBeVisible();

  // The compact header, reading older messages, has it too.
  const history = page.getByRole("region", { name: "Conversation history" });
  await page.getByLabel("Message", { exact: true }).evaluate(el => el.blur());
  await history.evaluate(el => { (el.firstElementChild as HTMLElement).style.minHeight = "1800px"; });
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await history.evaluate(el => { el.scrollTop = 0; });
  await expect(page.getByLabel("Show generation controls")).toBeVisible();
  await opener.click();
  await list.getByRole("button", { name: "Options for Garden scene" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await list.getByLabel("Conversation name").fill("Garden walk");
  await list.getByLabel("Conversation name").press("Enter");
  await expect(row("Garden walk")).toBeVisible();
  await list.getByRole("button", { name: "Options for Garden walk" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: /Delete/ }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row("Garden walk")).toHaveCount(0);
  await list.getByRole("button", { name: "Close conversations" }).click();
  await expect(page.getByText("A smiling person in a garden")).toHaveCount(0);
});

test("Phone conversation list keeps the keyboard, and the compact header has a button for it", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/generate?mode=conversation");
  await writeFirstOnPhone(page);
  const opener = page.getByRole("button", { name: "Conversations: Garden scene" });
  const list = page.getByRole("dialog", { name: "Conversations" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(list).toBeVisible();
  // Round the sheet and on: never into the chat behind.
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let n = 0; n < 7; n++) {
      await page.keyboard.press(key);
      expect(await list.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
  }
  const more = list.getByRole("button", { name: "Options for Garden scene" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await list.getByLabel("Conversation name").fill("Garden walk");
  await page.keyboard.press("Enter");
  // On its button, which that Enter didn't press.
  await expect(list.getByRole("button", { name: "Options for Garden walk" })).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  // Reading older messages: a finger's button, no cut-off name.
  const history = page.getByRole("region", { name: "Conversation history" });
  await history.evaluate(el => { (el.firstElementChild as HTMLElement).style.minHeight = "1800px"; });
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await history.evaluate(el => { el.scrollTop = 0; });
  await expect(page.getByLabel("Show generation controls")).toBeVisible();
  const compact = page.getByRole("button", { name: "Conversations: Garden walk" });
  await expect(compact).toHaveText("");
  expect(await compact.boundingBox()).toMatchObject({ width: 40, height: 40 });
  // All of the workflow's name, once the controls are back.
  await page.getByLabel("Show generation controls").click();
  const workflow = page.getByRole("button", { name: "Workflow" }).locator(".truncate");
  await expect(workflow).toBeVisible();
  expect(await workflow.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("Phone mode switch is the same control in the same place in both modes", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto("/generate");
  const manual = page.getByRole("button", { name: "Manual", exact: true });
  const chat = page.getByRole("button", { name: "Conversation", exact: true });
  await expect(manual).toHaveAttribute("aria-pressed", "true");
  const before = (await chat.boundingBox())!;
  await chat.click();
  await expect(page.getByRole("button", { name: "Recipe", exact: true })).toBeVisible();
  await expect(chat).toHaveAttribute("aria-pressed", "true");
  const after = (await chat.boundingBox())!;
  expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(4);
  await manual.click();
  await expect(page.getByRole("heading", { name: "Generate" })).toBeVisible();
  await expect(manual).toHaveAttribute("aria-pressed", "true");
});

test("Conversation list beside the chat folds away and comes back, remembered", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/generate?mode=conversation");
  await writeFirst(page);
  const list = page.getByRole("complementary", { name: "Conversation list" });
  const chat = page.getByRole("region", { name: "Conversation history" });
  const before = (await chat.boundingBox())!.width;
  await page.getByRole("button", { name: "Hide conversations" }).click();
  await expect(list).toBeHidden();
  await expect.poll(async () => (await chat.boundingBox())!.width).toBeGreaterThan(before);
  await page.reload();
  await expect(page.getByRole("button", { name: "Show conversations" })).toHaveAttribute("aria-expanded", "false");
  await expect(list).toBeHidden();
  // Starting one stays in reach.
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByText("Describe the image you want to make.")).toBeVisible();
  await page.getByRole("button", { name: "Show conversations" }).click();
  await list.getByRole("button", { name: "Garden scene", exact: true }).click();
  await expect(page.getByText("A smiling person in a garden")).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide conversations" })).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: test.info().outputPath("open.png") });
});

test("Conversation list gives way to the chat beside an open sidebar and recipe, and comes back with room", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/generate?mode=conversation");
  const { recipe } = conversation(page);
  const list = page.getByRole("complementary", { name: "Conversation list" });
  const chat = page.getByRole("region", { name: "Conversation history" });
  const picker = page.getByRole("button", { name: "Conversations", exact: true });
  const add = page.getByRole("button", { name: "New conversation", exact: true });
  await writeFirst(page);
  await add.click();
  await expect(page.getByText("Describe the image you want to make.")).toBeVisible();
  const room = async () => (await chat.boundingBox())!.width;
  await expect(recipe).toBeVisible();
  await expect(list).toBeHidden();
  expect(await room()).toBeGreaterThanOrEqual(360);
  // Starting and deleting one are in the header instead, the list a drawer.
  await expect(page.getByRole("button", { name: "Delete conversation" })).toBeVisible();
  await picker.click();
  const drawer = page.getByRole("dialog", { name: "Conversations" });
  await page.screenshot({ path: test.info().outputPath("drawer.png") });
  await drawer.getByRole("button", { name: "Garden scene", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText("A smiling person in a garden")).toBeVisible();

  // With the recipe away there is room for it, and on a wider screen for both.
  await page.getByRole("button", { name: "Hide recipe" }).click();
  await expect(list).toBeVisible();
  await expect(picker).toBeHidden();
  expect(await room()).toBeGreaterThanOrEqual(360);
  await page.getByRole("button", { name: "Show recipe" }).click();
  await expect(list).toBeHidden();
  for (const width of [1240, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(list).toBeVisible();
    await expect(picker).toBeHidden();
    expect(await room()).toBeGreaterThanOrEqual(360);
  }
  // Folded away by hand, nothing offers it where it has no room.
  await page.getByRole("button", { name: "Hide conversations" }).click();
  await expect(page.getByRole("button", { name: "Show conversations" })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.getByRole("button", { name: "Show conversations" })).toBeHidden();
  await expect(add).toBeVisible();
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

test("On a tablet Conversation shows one pane beside an open sidebar, two beside a folded one", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.goto("/generate?mode=conversation");
  const { message, send, recipe } = conversation(page);
  const view = page.getByRole("group", { name: "View" });
  await expect(view).toBeVisible();
  await expect(recipe).toBeHidden();
  await writeFirstOnPhone(page);
  // The sidebar is there already: no menu button for it.
  await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Queue" })).toBeInViewport({ ratio: 1 });
  await view.getByRole("button", { name: "Recipe" }).click();
  await expect(recipe).toBeVisible();
  await view.getByRole("button", { name: "Chat" }).click();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(view).toHaveCount(0);
  await expect(recipe).toBeVisible();
  await expect(message).toBeVisible();
  await expect(send).toBeInViewport({ ratio: 1 });
});

test("Conversation keeps the keyboard's place: the box after an answer, the change after Apply", async ({ page }) => {
  await page.goto("/generate?mode=conversation");
  const { message, apply } = conversation(page);
  await message.fill("A smiling person in a garden");
  await message.press("Enter");
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await expect(message).toBeFocused();
  await apply.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Recipe updated/ })).toBeFocused();
});

test("Parts about a person are missing only from a prompt with someone in it", async ({ page }) => {
  await page.goto("/generate");
  const board = page.getByLabel("Prompt board");
  const missing = (part: string) => board.locator("div").filter({ hasText: new RegExp(`^${part}Missing$`) });
  await page.getByLabel("Prompt", { exact: true }).fill("street");
  await expect(missing("Lighting").first()).toBeVisible();
  await expect(missing("Hair")).toHaveCount(0);
  await page.getByLabel("Prompt", { exact: true }).fill("street, 1girl");
  await expect(missing("Hair").first()).toBeVisible();
});
