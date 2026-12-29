import { expect, test, type Locator, type Page } from "@playwright/test";

const start = (page: Page, draft: object) =>
  page.addInitScript((d) => localStorage.getItem("moire.generate.draft") ?? localStorage.setItem("moire.generate.draft", JSON.stringify(d)), draft);

test("the negative reads as tags, and an embedding written in it is one of the draft's", async ({ page }) => {
  await start(page, { prompt: "1girl", negative: "bad quality,worst quality, (embedding:easynegative:1.1)," });
  await page.goto("/generate");
  const negative = page.getByRole("region", { name: "Negative" });
  const embeddings = page.getByRole("region", { name: "Embeddings" });
  await expect(negative.getByRole("button", { name: /^Edit / })).toHaveText(["", "bad quality", "worst quality", "easynegative1.1"]);
  await expect(embeddings.getByRole("listitem")).toContainText("easynegative");

  // Hovering it says more than its name.
  await negative.getByRole("button", { name: "Edit easynegative" }).hover();
  await expect(page.getByRole("tooltip").getByRole("link", { name: "Its page" })).toBeVisible();

  await negative.getByRole("button", { name: "Remove worst quality" }).click();
  const add = page.getByLabel("Add to the negative prompt");
  await add.fill("blurry");
  await add.press("Enter");

  // Weighed in its row, written in the text; a click on a tag opens the text at it.
  await embeddings.getByRole("button", { name: "More easynegative weight" }).click();
  await negative.getByRole("button", { name: "Edit blurry" }).click();
  const text = page.getByRole("combobox", { name: "Negative prompt" });
  await expect(text).toHaveValue("bad quality,(embedding:easynegative:1.15), blurry");
  expect(await text.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe("blurry");
});

test("an embedding is added from its list, moved to the prompt and taken out", async ({ page }) => {
  await start(page, { prompt: "1girl" });
  await page.goto("/generate");
  const embeddings = page.getByRole("region", { name: "Embeddings" });
  const prompt = page.getByLabel("Prompt", { exact: true });
  await embeddings.getByRole("button", { name: "Add embedding" }).click();
  await page.getByRole("option", { name: "easynegative" }).click();
  await expect(page.getByRole("button", { name: "Edit easynegative" })).toBeVisible();
  // No weight written, none to set here.
  await expect(embeddings.getByRole("button", { name: "More easynegative weight" })).toHaveCount(0);
  await embeddings.getByRole("button", { name: "Move easynegative to the negative prompt" }).or(
    embeddings.getByRole("button", { name: "Move easynegative to the positive prompt" })).click();
  await expect(prompt).toHaveValue("1girl, embedding:easynegative");
  // Its part of the board is named for what is in it.
  const board = page.getByLabel("Prompt board");
  await expect(board.getByText("Embeddings", { exact: true })).toBeVisible();
  await embeddings.getByRole("button", { name: "Remove easynegative" }).click();
  await expect(prompt).toHaveValue("1girl");
  await prompt.fill("1girl, <lora:flat_color_xl:0.8>");
  await expect(board.getByText("LoRAs & embeddings", { exact: true })).toBeVisible();
});

test("on a wide window the settings, LoRAs and Queue stay in view beside the prompt", async ({ page }) => {
  await start(page, { prompt: "1girl, garden, smile", loras: [{ name: "flat_color_xl.safetensors", strength: 0.8, preset: null }] });
  await page.setViewportSize({ width: 1536, height: 864 });
  await page.goto("/generate");
  const sheet = page.getByRole("group", { name: "Composer" });
  const queue = sheet.getByRole("button", { name: /^(Queue|Run the test first)/ });
  await expect(queue).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole("switch", { name: "Use flat_color_xl" })).toBeInViewport({ ratio: 1 });
  await page.getByText("Prompt as sent").scrollIntoViewIfNeeded();
  await expect(queue).toBeInViewport({ ratio: 1 });
  // Too narrow for the column, the same parts are rows of the sheet.
  await page.setViewportSize({ width: 1200, height: 864 });
  await expect(sheet.getByRole("switch", { name: "Use flat_color_xl" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^(Queue|Run the test first)/ })).toHaveCount(0);
});

test("with room for four columns the tags by part are one board under the prompt and the settings", async ({ page }) => {
  await start(page, { prompt: "1girl, smile, outdoors, zzz_not_a_tag" });
  await page.setViewportSize({ width: 1680, height: 864 });
  await page.goto("/generate");
  const sheet = page.getByRole("group", { name: "Composer" });
  const button = /^(Queue|Run the test first)/;
  const queue = sheet.getByRole("button", { name: button });
  const inHeader = page.getByRole("banner").getByRole("button", { name: button });
  const board = page.getByLabel("Prompt board");
  const prompt = page.getByLabel("Prompt", { exact: true });
  const box = async (l: Locator) => (await l.boundingBox())!;
  await expect(board.getByText(/^Not a known tag/)).toBeVisible();
  const [negative, text, run, tags, output] = await Promise.all([
    page.getByRole("region", { name: "Negative" }), prompt, queue, board, page.getByRole("complementary", { name: "Output" }),
  ].map(box));
  expect(negative.x + negative.width).toBeLessThanOrEqual(text.x);
  expect(text.x + text.width).toBeLessThanOrEqual(run.x);
  expect(run.x + run.width).toBeLessThanOrEqual(output.x);
  // Under both, from the prompt's edge to the settings'.
  expect(tags.y).toBeGreaterThanOrEqual(run.y + run.height);
  expect(tags.x).toBeLessThanOrEqual(text.x);
  expect(tags.x + tags.width).toBeGreaterThanOrEqual(run.x + run.width - 2);

  // Queue scrolled away with the settings, the header has it.
  await expect(inHeader).toHaveCount(0);
  await page.setViewportSize({ width: 1680, height: 500 });
  await page.getByText("Prompt as sent").scrollIntoViewIfNeeded();
  await expect(queue).not.toBeInViewport();
  await expect(inHeader).toBeInViewport({ ratio: 1 });
  await prompt.scrollIntoViewIfNeeded();
  await queue.scrollIntoViewIfNeeded();
  await expect(inHeader).toHaveCount(0);

  // Too narrow for four: the settings end the first column.
  await page.setViewportSize({ width: 1500, height: 864 });
  await expect.poll(async () => (await box(queue)).x < (await box(prompt)).x).toBe(true);
});

test("the column before the prompt folds to a strip saying what is set, and stays folded", async ({ page }) => {
  await start(page, { prompt: "1girl", negative: "blurry, lowres", loras: [{ name: "flat_color_xl.safetensors", strength: 0.8, preset: null }] });
  await page.setViewportSize({ width: 1500, height: 864 });
  await page.goto("/generate");
  const sheet = page.getByRole("group", { name: "Composer" });
  const fold = sheet.getByRole("button", { name: "Models, character and negative" });
  const negative = page.getByRole("region", { name: "Negative" });
  const queue = sheet.getByRole("button", { name: /^(Queue|Run the test first)/ });
  await expect(negative).toBeVisible();
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toBeFocused();
  await expect(negative).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Negative: 2" })).toBeVisible();
  // The settings, at its foot before, have a column of their own.
  await expect(queue).toBeInViewport({ ratio: 1 });
  expect((await queue.boundingBox())!.x).toBeGreaterThan((await page.getByLabel("Prompt", { exact: true }).boundingBox())!.x);

  await page.reload();
  await expect(negative).toHaveCount(0);
  await sheet.getByRole("button", { name: "LoRAs: 1" }).click();
  await expect(sheet.getByRole("switch", { name: "Use flat_color_xl" })).toBeVisible();
  await expect(fold).toBeFocused();
});

test("the names offered while renaming a tag aren't cut off by the dialog", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/tags?tag=prompt%3Asolo");
  await page.getByRole("button", { name: "Rename or merge" }).click();
  const field = page.getByRole("dialog").getByRole("combobox");
  await field.pressSequentially("s");
  const last = page.getByRole("dialog").getByRole("option").last();
  await expect(last).toBeInViewport({ ratio: 1 });
  // On top where it is drawn: the row itself is what a click there hits.
  expect(await last.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  })).toBe(true);
});

test("the negative stays open while it is emptied in the column", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await start(page, { prompt: "1girl", negative: "blurry" });
  await page.goto("/generate");
  await page.getByRole("button", { name: "Edit the negative as text" }).click();
  const text = page.getByRole("combobox", { name: "Negative prompt" });
  await text.fill("");
  await expect(text).toBeFocused();
  await page.keyboard.type("lowres");
  await expect(text).toHaveValue("lowres");
});

test("the left and output columns are dragged to a width, kept over a reload, and put back by a double click", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/generate");
  const output = page.getByRole("complementary", { name: "Output" });
  const left = page.getByRole("separator", { name: "Left column width" });
  const right = page.getByRole("separator", { name: "Output column width" });
  const outputWidth = async () => Math.round((await output.boundingBox())!.width);
  const leftWidth = async () => Math.round((await left.boundingBox())!.x - (await page.getByRole("group", { name: "Composer" }).boundingBox())!.x);
  const drag = async (bar: typeof left, by: number) => {
    const box = (await bar.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 400);
    await page.mouse.down();
    await page.mouse.move(x + by, 400, { steps: 4 });
    await page.mouse.up();
  };
  await expect(right).toBeVisible();
  const before = { left: await leftWidth(), output: await outputWidth() };
  await drag(right, 100);
  await expect.poll(outputWidth).toBe(before.output - 100);
  // Its own width is a share of the sheet, which has just grown.
  const share = await leftWidth();
  await drag(left, 80);
  await expect.poll(leftWidth).toBe(share + 80);
  await left.focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(leftWidth).toBe(share + 64);

  await page.reload();
  await expect.poll(leftWidth).toBe(share + 64);
  expect(await outputWidth()).toBe(before.output - 100);
  // Never past the room the prompt and the settings need.
  await drag(left, 2000);
  expect((await page.getByLabel("Prompt", { exact: true }).boundingBox())!.width).toBeGreaterThan(250);

  for (const bar of [left, right]) {
    const box = (await bar.boundingBox())!;
    await page.mouse.dblclick(box.x + box.width / 2, 400);
  }
  await expect.poll(leftWidth).toBe(before.left);
  await expect.poll(outputWidth).toBe(before.output);
});
