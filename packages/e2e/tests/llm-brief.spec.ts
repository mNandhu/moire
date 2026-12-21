import { expect, test } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

// Conversation's working brief against the fake LLM server
// (servers/fake_llm_server.py): "keep the grain" adds film grain to the
// brief, and "what do we keep" answers from the brief the request carries.
// Nothing is queued.

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

test("Conversation brief: what the user said is kept through a reload, sent with the next request, and corrected by hand", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/generate?mode=conversation");
  const message = page.getByLabel("Message", { exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const brief = page.getByRole("region", { name: "Brief" });

  // A first draft, so later turns edit it.
  await message.fill("A smiling person in a garden");
  await send.click();
  const apply = page.getByRole("button", { name: "Apply changes" });
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();

  await message.fill("Keep the grain, it feels right");
  await send.click();
  await expect(page.getByText("I'll keep the grain.")).toBeVisible({ timeout: 30_000 });
  await expect(brief.getByText("film grain")).toBeVisible();
  // An entry that quotes nothing the user wrote is dropped.
  await expect(brief.getByText("crowds")).toHaveCount(0);

  await page.reload();
  await expect(brief.getByText("film grain")).toBeVisible();
  await message.fill("What do we keep?");
  await send.click();
  await expect(page.getByText("The brief keeps the film grain.")).toBeVisible({ timeout: 30_000 });

  // Removed by hand, the next request no longer carries it.
  await brief.getByRole("button", { name: "Remove film grain" }).click();
  await expect(brief.getByText("film grain")).toHaveCount(0);
  await message.fill("What do we keep now?");
  await send.click();
  await expect(page.getByText("Nothing is kept yet.")).toBeVisible({ timeout: 30_000 });
  // And the removal undoes.
  await brief.getByRole("button", { name: "Undo brief change" }).click();
  await expect(brief.getByText("film grain")).toBeVisible();
});

/** True when the two boxes share any area. */
function overlap(a: Box, b: Box) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
type Box = { x: number; y: number; width: number; height: number };

test("Phone: an output's verdict, Build from this and the brief fit a narrow screen", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 660 });
  await page.goto("/generate?mode=conversation");
  const message = page.getByLabel("Message", { exact: true });
  const recipe = page.getByRole("complementary", { name: "Generation recipe" });
  const chat = page.getByRole("button", { name: "Chat", exact: true });
  const recipeView = page.getByRole("button", { name: "Recipe", exact: true });
  await message.fill("A smiling person in a garden");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const apply = page.getByRole("button", { name: "Apply changes" });
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await recipeView.click();
  // Two, so the output offers Review this one beside Use image.
  await recipe.getByRole("spinbutton", { name: "Images", exact: true }).fill("2");
  await chat.click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  const choose = page.getByRole("group", { name: "Your verdict on #1" });
  const verdict = page.getByRole("button", { name: "Your verdict on #1" });
  await expect(choose).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("Select image #2")).toBeVisible({ timeout: 60_000 });

  // The output's controls keep their words on one line, not a letter a line.
  for (const name of ["Use image", "Review this one"]) {
    const box = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(box.height, name).toBeLessThan(40);
    expect(box.width, name).toBeGreaterThan(60);
  }
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 660 });
    // The composer's model switch neither collapses nor runs under Attach image.
    const provider = (await page.getByRole("button", { name: "Provider" }).boundingBox())!;
    const model = (await page.getByRole("button", { name: "Model" }).boundingBox())!;
    const attach = (await page.getByText("Attach image #1", { exact: true }).boundingBox())!;
    expect(overlap(provider, attach), `provider under Attach at ${width}`).toBe(false);
    expect(overlap(model, attach), `model under Attach at ${width}`).toBe(false);
    expect(model.width, `model at ${width}`).toBeGreaterThan(40);
  }
  await page.setViewportSize({ width: 360, height: 660 });

  await choose.getByRole("button", { name: "Something's off" }).click();
  // The reason opens behind a button; Enter keeps it and shows it as text.
  await page.getByRole("button", { name: "Add why, for #1" }).click();
  await page.getByLabel("Why, for #1", { exact: true }).fill("flat light");
  await page.getByLabel("Why, for #1", { exact: true }).press("Enter");
  await expect(page.getByLabel("Why, for #1", { exact: true })).toHaveCount(0);
  await expect(page.getByText("flat light", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Edit why, for #1" }).click();
  await expect(page.getByLabel("Why, for #1", { exact: true })).toHaveValue("flat light");
  await page.getByLabel("Why, for #1", { exact: true }).press("Escape");
  await expect(page.getByRole("button", { name: "Edit why, for #1" })).toBeVisible();
  // Set, the menu is at its tallest (Clear verdict too); with the history
  // at its end, every item still shows, as does each aspect.
  const history = page.getByRole("region", { name: "Conversation history" });
  await history.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await verdict.click();
  await expect(page.getByRole("menuitem", { name: "Clear verdict" })).toBeVisible();
  for (const item of await page.getByRole("menuitem").all()) await expect(item).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "About" }).click();
  for (const option of await page.getByRole("option").all()) await expect(option).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Build from this" }).click();
  await expect(page.getByText("Building from this")).toBeVisible();

  await page.getByRole("button", { name: "Use image", exact: true }).click();
  await page.getByRole("menuitem", { name: "Save visual example", exact: true }).click();
  await page.getByRole("button", { name: "Example facet" }).click();
  await page.getByRole("option", { name: "Light", exact: true }).click();
  await page.getByRole("textbox", { name: "What worked?" }).fill("Soft window light");
  await page.getByRole("button", { name: "Save example", exact: true }).click();
  const savedExample = page.getByRole("status").filter({ hasText: "This stays after deleting the thread." });
  await expect(savedExample).toBeVisible();
  await savedExample.getByRole("button", { name: "Undo" }).click();
  await expect(savedExample).toHaveCount(0);


  await recipeView.click();
  const brief = recipe.getByRole("region", { name: "Brief" });
  await expect(brief.getByText("flat light")).toBeVisible();
  // A long entry with no spaces wraps instead of widening the recipe.
  const long = "a_very_long_unbroken_entry_with_no_spaces_that_has_to_wrap_somewhere";
  await brief.getByLabel("Brief entry").fill(long);
  await brief.getByLabel("Brief entry").press("Enter");
  await expect(brief.getByText(long)).toBeVisible();
  expect(await recipe.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const remove = (await brief.getByRole("button", { name: `Remove ${long}` }).boundingBox())!;
  expect(remove.x + remove.width).toBeLessThanOrEqual(360);

  // Edited in place, the long entry stays inside the recipe, its Done in reach;
  // the edit undoes.
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 660 });
    await brief.getByRole("button", { name: "Rename keep entry" }).click();
    const editor = brief.getByLabel("Keep entry name");
    await expect(editor).toBeFocused();
    await editor.press("End");
    await editor.pressSequentially("_x");
    expect(await recipe.evaluate(el => el.scrollWidth - el.clientWidth), `recipe at ${width}`).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const done = brief.getByRole("button", { name: "Done renaming keep entry" });
    const box = (await done.boundingBox())!;
    expect(box.x + box.width, `Done at ${width}`).toBeLessThanOrEqual(width);
    await done.click();
  }
  await expect(brief.getByText(long + "_x_x")).toBeVisible();
  await brief.getByRole("button", { name: "Undo brief change" }).click();
  await expect(brief.getByText(long + "_x", { exact: true })).toBeVisible();
});
