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

test("/ finds a tag in Tags by part, folded or not, and Enter edits it there", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("1girl, red hair, smile, (blue eyes:1.2), long hair");
  const board = page.getByLabel("Prompt board");
  const fold = board.getByRole("button", { name: /^Tags by part/ });
  await expect(board.getByRole("button", { name: "Edit long hair" })).toBeVisible();
  await fold.click();
  // In the prompt it is typed.
  await prompt.press("End");
  await prompt.press("/");
  await expect(prompt).toHaveValue(/\/$/);
  await prompt.press("Backspace");
  await prompt.blur();

  await page.keyboard.press("/");
  const find = board.getByRole("textbox", { name: "Find a tag" });
  await expect(find).toBeFocused();
  await page.keyboard.type("hair");
  await expect(board.getByText("1 of 2")).toBeVisible();
  // The field floats above the run bar pinned over the sheet's foot, and the
  // found tag is clear of it.
  await expect(async () => {
    const at = (await board.locator("[data-tag-current]").boundingBox())!;
    const field = (await board.getByRole("search").boundingBox())!;
    const bar = (await page.getByRole("group", { name: "Run settings" }).boundingBox())!;
    expect(at.y + at.height).toBeLessThan(field.y);
    expect(field.y + field.height).toBeLessThan(bar.y);
  }).toPass();
  // Let go of, the board is folded as it was.
  await page.keyboard.press("Escape");
  await expect(fold).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("/");
  await page.keyboard.type("eyes");
  await page.keyboard.press("Enter");
  const edit = board.getByRole("combobox", { name: "Edit blue eyes" });
  await expect(edit).toBeFocused();
  await edit.fill("green eyes");
  await edit.press("Enter");
  await expect(prompt).toHaveValue("1girl, red hair, smile, (green eyes:1.2), long hair");
});

test("the tag finder leaves Ctrl+Enter and the board's fold alone", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("1girl, red hair, smile, long hair");
  const board = page.getByLabel("Prompt board");
  const fold = board.getByRole("button", { name: /^Tags by part/ });
  const find = board.getByRole("textbox", { name: "Find a tag" });
  await expect(board.getByRole("button", { name: "Edit long hair" })).toBeVisible();
  await prompt.blur();

  // Queue is the page's: here only the finder's part in it, so nothing is queued.
  await page.route("**/generate/batches", (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()));
  await page.keyboard.press("/");
  await page.keyboard.type("hair");
  await page.keyboard.press("Control+Enter");
  await expect(find).toHaveValue("hair");
  await expect(board.getByRole("combobox")).toHaveCount(0);

  // A tag edited and left as it was is still found.
  await board.getByRole("button", { name: "Edit red hair" }).click();
  await board.getByRole("combobox", { name: "Edit red hair" }).press("Escape");
  await expect(board.locator("[data-tag-current]")).toHaveText(/red hair/);
  await find.click();
  await find.press("Enter");
  await expect(board.getByRole("combobox", { name: "Edit red hair" })).toBeFocused();
  await page.keyboard.press("Escape");

  // The heading folds it, with something typed or nothing.
  for (const typed of ["hair", ""]) {
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await board.getByRole("button", { name: "Find a tag" }).click();
    await find.fill(typed);
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(find).toHaveCount(0);
    await fold.click();
  }
  // Folded, and opened for the finder alone.
  await fold.click();
  await board.getByRole("button", { name: "Find a tag" }).click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
});
