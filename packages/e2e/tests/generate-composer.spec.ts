import { expect, test, type Page } from "@playwright/test";

const start = (page: Page, draft: object) =>
  page.addInitScript((d) => localStorage.getItem("moire.generate.draft") ?? localStorage.setItem("moire.generate.draft", JSON.stringify(d)), draft);

test("the negative reads as tags, and an embedding written in it is one of the draft's", async ({ page }) => {
  await start(page, { prompt: "1girl", negative: "bad quality,worst quality, embedding:easynegative," });
  await page.goto("/generate");
  const negative = page.getByRole("region", { name: "Negative" });
  const embeddings = page.getByRole("region", { name: "Embeddings" });
  await expect(negative.getByRole("button", { name: /^Edit / })).toHaveText(["", "bad quality", "worst quality", "easynegative"]);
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
  await expect(text).toHaveValue("bad quality,(embedding:easynegative:1.05), blurry");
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
  await embeddings.getByRole("button", { name: "Move easynegative to the negative prompt" }).or(
    embeddings.getByRole("button", { name: "Move easynegative to the positive prompt" })).click();
  await expect(prompt).toHaveValue("1girl, embedding:easynegative");
  await embeddings.getByRole("button", { name: "Remove easynegative" }).click();
  await expect(prompt).toHaveValue("1girl");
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
