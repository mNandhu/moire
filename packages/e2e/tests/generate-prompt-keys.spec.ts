import { expect, test } from "@playwright/test";

test("Ctrl+Up and Ctrl+Down weigh the tag under the caret", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("1girl, red hair, smile");
  // The caret inside "red hair".
  await prompt.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(10, 10));

  await prompt.press("ControlOrMeta+ArrowUp");
  await expect(prompt).toHaveValue("1girl, (red hair:1.05), smile");
  await prompt.press("ControlOrMeta+ArrowUp");
  await expect(prompt).toHaveValue("1girl, (red hair:1.1), smile");

  // Back to 1 drops the brackets; below 1 brings them back.
  await prompt.press("ControlOrMeta+ArrowDown");
  await prompt.press("ControlOrMeta+ArrowDown");
  await expect(prompt).toHaveValue("1girl, red hair, smile");
  await prompt.press("ControlOrMeta+ArrowDown");
  await expect(prompt).toHaveValue("1girl, (red hair:0.95), smile");
});

test("with the caret on a group's own weight, the group is weighed", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("(masterpiece, best quality,:1.1), smile");
  // The caret in the group's ":1.1".
  await prompt.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(29, 29));

  await prompt.press("ControlOrMeta+ArrowUp");
  await expect(prompt).toHaveValue("(masterpiece, best quality,:1.15), smile");
  await prompt.press("ControlOrMeta+ArrowDown");
  await prompt.press("ControlOrMeta+ArrowDown");
  await expect(prompt).toHaveValue("(masterpiece, best quality,:1.05), smile");
});

test("Ctrl+Up weighs in a preset's text too", async ({ page }) => {
  await page.goto("/generate");
  await page.getByLabel("Prefix preset", { exact: true }).click();
  await page.getByRole("option", { name: "New preset" }).click();
  const text = page.getByLabel("Preset text");
  await text.fill("(masterpiece, best quality:1.1), smile");
  await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(36, 36));

  await text.press("ControlOrMeta+ArrowUp");
  await expect(text).toHaveValue("(masterpiece, best quality:1.1), (smile:1.05)");
});

test("a face added in Tags by part keeps its underscore", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("1girl");
  const add = page.getByLabel("Add to Expression");
  await add.fill("@_@");
  await add.press("Enter");
  await expect(prompt).toHaveValue("1girl, @_@");
});

test("a tag edited in Tags by part keeps its weight and its place", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("1girl, (red hair:1.2), smile");
  const board = page.getByLabel("Prompt board");
  const edit = board.getByRole("button", { name: "Edit red hair" });
  const field = board.getByRole("combobox", { name: "Edit red hair" });

  await edit.click();
  await field.fill("green hair");
  await field.press("Escape"); // the suggestions, when there are any
  if (await field.isVisible()) await field.press("Escape");
  await expect(edit).toBeVisible();
  await expect(prompt).toHaveValue("1girl, (red hair:1.2), smile");

  await edit.click();
  await field.fill("green hair");
  await field.press("Enter");
  await expect(prompt).toHaveValue("1girl, (green hair:1.2), smile");
  await expect(board.getByRole("button", { name: "Edit green hair" })).toBeVisible();
});
