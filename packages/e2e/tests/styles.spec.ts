import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, imageByPath, viewerUrl } from "./helpers";

// docs/dev/e2e-scenarios.md, "Styles".

const start = (page: Page, draft: object) =>
  page.addInitScript((d) => localStorage.getItem("moire.generate.draft") ?? localStorage.setItem("moire.generate.draft", JSON.stringify(d)), draft);
const styles = async (request: APIRequestContext) => (await request.get(`${API}/generate/styles`)).json();

test.afterEach(async ({ request }) => {
  for (const s of await styles(request)) await request.delete(`${API}/generate/styles/${s._id}`);
});

test("a style saved from the draft is put on, drifted from, reset, updated and taken off", async ({ page, request }) => {
  const made = await request.post(`${API}/generate/styles`, { data: {
    name: "Hazel", checkpoint: "hazel_mix_v2", loras: [{ name: "lost_lora", strength: 0.4 }], words: "soft light", negative: "blurry", sampling: { steps: 33 },
  } });
  expect(made.ok()).toBe(true);
  await start(page, { prompt: "1girl, garden", negative: "lowres", checkpoint: "illustriousXL_v01.safetensors", sampling: { steps: 31 },
    loras: [{ name: "styles/flat_color_xl.safetensors", strength: 0.8, preset: null }] });
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto("/generate");
  const sheet = page.getByRole("group", { name: "Composer" });
  const row = (name: string) => sheet.getByRole("button", { name: `Style: ${name}`, exact: true });
  const panel = page.getByRole("dialog", { name: "Styles" });
  // "euler a 31 · 6", its steps set in its panel.
  const sampling = page.getByRole("button", { name: "Sampling", exact: true });
  const setSteps = async (n: string) => {
    await sampling.click();
    await page.getByRole("spinbutton", { name: "Steps" }).fill(n);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  };

  await row("None").click();
  await panel.getByRole("button", { name: "Save current as style" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as style" });
  await dialog.getByLabel("Style name").fill("Flat");
  // The prompt's words are there to light, its subject's not.
  await expect(dialog.getByRole("button", { name: "1girl" })).toHaveAttribute("aria-pressed", "false");
  await dialog.getByRole("button", { name: "garden" }).click();
  await dialog.getByLabel("Add a style word").fill("(flat shading:1.2)");
  await dialog.getByLabel("Add a style word").press("Enter");
  await expect(dialog.getByRole("button", { name: "flat shading 1.2" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(row("Flat")).toBeVisible();
  // Saved as the draft is: nothing of it is changed.
  await expect(sheet.getByText(/ changed$/)).toHaveCount(0);
  expect((await styles(request)).find((s: { name: string }) => s.name === "Flat")).toMatchObject({
    checkpoint: "illustriousXL_v01.safetensors", words: "garden, (flat shading:1.2)", negative: "lowres", loras: [{ name: "styles/flat_color_xl.safetensors", strength: 0.8 }],
  });

  // Another in its place, one of its models not there; the prompt stays.
  await row("Flat").click();
  await expect(panel.getByRole("button", { name: "Hazel" })).toContainText("1 not installed");
  await panel.getByRole("button", { name: "Hazel" }).click();
  await expect(row("Hazel")).toBeVisible();
  await expect(sampling).toContainText("33");
  await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue("1girl, garden");
  await expect(sheet.getByRole("button", { name: "Prefix preset" })).toContainText("Hazel");
  await page.getByText("Using Hazel").locator("..").getByRole("button", { name: "Undo" }).click();
  await expect(row("Flat")).toBeVisible();
  await expect(sampling).toContainText("31");

  // Drifted: back to it, or the style along.
  await setSteps("35");
  await sheet.getByRole("button", { name: "More styles/flat_color_xl strength" }).or(sheet.getByRole("button", { name: "More flat_color_xl strength" })).click();
  await expect(sheet.getByText("LoRAs and Sampling changed")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("changed.png") });
  await sheet.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(sampling).toContainText("31");
  await setSteps("36");
  await sheet.getByRole("button", { name: "Update", exact: true }).click();
  await expect(sheet.getByText("Sampling changed")).toHaveCount(0);
  await expect.poll(async () => (await styles(request)).find((s: { name: string }) => s.name === "Flat").sampling.steps).toBe(36);

  // Renamed with something changed, which stays changed.
  await setSteps("41");
  await sheet.getByRole("button", { name: "Edit style" }).click();
  const edit = page.getByRole("dialog", { name: "Edit style" });
  await edit.getByLabel("Style name").fill("Flat 2");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(row("Flat 2")).toBeVisible();
  await expect(sheet.getByText("Sampling changed")).toBeVisible();
  await expect(sampling).toContainText("41");
  // Deleted and brought back, the draft is still in it.
  await sheet.getByRole("button", { name: "Edit style" }).click();
  await edit.getByRole("button", { name: "Delete" }).click();
  await expect(row("None")).toBeVisible();
  await page.getByText("Deleted Flat 2").locator("..").getByRole("button", { name: "Undo" }).click();
  await expect(row("Flat 2")).toBeVisible();

  // Kept over a reload; off, its LoRA and words go with it.
  await page.reload();
  await expect(row("Flat 2")).toBeVisible();
  await sheet.getByRole("button", { name: "Reset", exact: true }).click();
  await row("Flat 2").click();
  await page.screenshot({ path: test.info().outputPath("picker.png") });
  await panel.getByRole("button", { name: "No style" }).click();
  await expect(row("None")).toBeVisible();
  await expect(sheet.getByRole("switch", { name: /^Use .*flat_color_xl/ })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Prefix preset" })).not.toContainText("Flat");
});

test("an image's style is saved from its prompt, used in Generate, and listed with the models", async ({ page, request }) => {
  const image = (await imageByPath(request, "weighted/weighted.png"))._id;
  await page.goto(viewerUrl(image));
  await page.getByRole("button", { name: "Save as style" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as style" });
  const scarf = dialog.getByRole("button", { name: "red scarf 1.3" });
  await expect(scarf).toHaveAttribute("aria-pressed", "false");
  await scarf.click();
  await dialog.getByRole("checkbox", { name: "Negative" }).uncheck({ force: true });
  await expect(dialog.getByText(/20 steps/)).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath("save.png") });
  await dialog.getByLabel("Style name").fill("Scarf");
  await save.click();
  await page.getByText("Saved Scarf").locator("..").getByRole("button", { name: "Use in Generate" }).click();
  await expect(page).toHaveURL(/\/generate$/);
  await expect(page.getByRole("button", { name: "Style: Scarf" })).toBeVisible();
  const [saved] = await styles(request);
  expect(saved).toMatchObject({ checkpoint: "e2e_model", words: "(red_scarf:1.3)", negative: null, cover: image, sampling: { sampler: "euler_ancestral", steps: 20, clip_skip: -2 } });

  // Its tile on the Models page opens it: renamed, then deleted and brought back.
  await page.goto("/models?tab=styles");
  await page.getByRole("link", { name: /^Scarf/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit style" });
  await edit.getByLabel("Style name").fill("Red scarf");
  await expect(edit.getByRole("button", { name: "Use in Generate" })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath("edit.png") });
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/tab=styles$/);
  const tile = page.getByRole("link", { name: /^Red scarf/ });
  await tile.click();
  await edit.getByRole("button", { name: "Delete" }).click();
  await expect(tile).toHaveCount(0);
  await expect(page.getByText("No styles yet")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(tile).toBeVisible();

  // A phone: the dialog whole, the row in the sheet.
  await page.setViewportSize({ width: 390, height: 844 });
  await tile.click();
  await page.screenshot({ path: test.info().outputPath("edit-phone.png") });
  await edit.getByRole("button", { name: "Use in Generate" }).click();
  await expect(page.getByRole("button", { name: "Style: Red scarf" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("phone.png") });
});
