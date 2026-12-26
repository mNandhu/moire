import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API } from "./helpers";

// The fake ComfyUI has illustriousXL_v01 and flat_color_xl (named for their
// base models), ink_wash (its header says Anima), hazel_mix_v2 (nothing
// says) and wild_anima_v1. No image is made here: these look at the draft.
const put = async (request: APIRequestContext, kind: string, name: string, patch: object) =>
  expect((await request.put(`${API}/generate/comfyui/profiles`, { data: { kind, name, patch } })).ok()).toBeTruthy();
const clear = { sampler: null, scheduler: null, steps: null, cfg: null, prefix: null, negative: null };
const tile = (page: Page, name: string) => page.getByRole("link", { name: new RegExp(name) });

test("a checkpoint's base model and defaults, set on its page, are what Generate starts it on", async ({ page, request }) => {
  try {
    await page.goto("/");
    await page.getByRole("link", { name: "Models", exact: true }).click();
    await expect(tile(page, "illustriousXL_v01")).toContainText("Illustrious");
    await page.getByRole("button", { name: /^No base model/ }).click();
    await expect(tile(page, "illustriousXL_v01")).toHaveCount(0);
    await tile(page, "hazel_mix_v2").click();
    const panel = page.getByRole("region", { name: "Settings" });
    // Read first; Edit turns it into fields.
    await expect(panel.getByRole("button", { name: "Base model", exact: true })).toHaveCount(0);
    await panel.getByRole("button", { name: "Edit" }).click();
    await expect(panel.getByRole("button", { name: "Save" })).toBeDisabled();
    await panel.getByRole("button", { name: "Base model", exact: true }).click();
    await page.getByRole("option", { name: /^NoobAI/ }).click();
    await panel.getByRole("button", { name: "Sampler" }).click();
    await page.getByRole("option", { name: /ancestral|Euler a/i }).click();
    const steps = panel.getByRole("spinbutton", { name: "Steps" });
    await steps.fill("33");
    await steps.blur();
    await expect(panel.getByText("Unsaved changes")).toBeVisible();
    // Kept over a look at another page, and said in the list.
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Checkpoints" }).click();
    await expect(tile(page, "hazel_mix_v2")).toContainText("Unsaved changes");
    await tile(page, "hazel_mix_v2").click();
    await expect(steps).toHaveValue("33");
    await panel.getByRole("button", { name: "Save" }).click();
    await expect(panel.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(panel).toContainText("NoobAI");
    await expect(panel).toContainText("33");
    // Cancel puts back what was saved.
    await panel.getByRole("button", { name: "Edit" }).click();
    await steps.fill("12");
    await steps.blur();
    await panel.getByRole("button", { name: "Cancel" }).click();
    await expect(panel).toContainText("33");
    await expect(page.getByRole("heading", { name: "hazel_mix_v2", level: 1 })).toBeVisible();
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Checkpoints" }).click();

    // The base model's own, for the checkpoints with none: CFG comes from there.
    await page.getByRole("button", { name: /^NoobAI/ }).click();
    await expect(tile(page, "hazel_mix_v2")).toContainText("NoobAI");
    await page.getByRole("button", { name: "NoobAI defaults" }).click();
    const cfg = page.getByRole("dialog", { name: "NoobAI defaults" }).getByRole("spinbutton", { name: "CFG" });
    await cfg.fill("4.5");
    const kept = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/comfyui/profiles") && r.request().postData()!.includes("4.5"));
    await cfg.blur();
    await kept;
    await page.keyboard.press("Escape");

    await page.goto("/generate");
    const sampling = page.getByRole("button", { name: "Sampling" });
    await expect(sampling).not.toContainText("33");
    await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
    await page.getByRole("option", { name: /^hazel_mix_v2/ }).click();
    await expect(sampling).toContainText("33");
    await expect(sampling).toContainText("4.5");
    // And leaves with it.
    await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
    await page.getByRole("option", { name: /^illustriousXL_v01/ }).click();
    await expect(sampling).not.toContainText("33");
    await expect(sampling).not.toContainText("4.5");

    // Its page starts Generate on it too.
    await page.goto("/models/checkpoints/hazel_mix_v2");
    await page.getByRole("button", { name: "Use in Generate" }).click();
    await expect(page).toHaveURL(/\/generate/);
    await expect(page.getByRole("button", { name: "Checkpoint", exact: true })).toContainText("hazel_mix_v2");
    await expect(sampling).toContainText("33");
  } finally {
    await put(request, "checkpoint", "hazel_mix_v2", { ...clear, bases: null });
    await put(request, "base", "NoobAI", clear);
  }
});

test("a LoRA made for another base model is switched off, and comes back with a checkpoint that takes it", async ({ page }) => {
  await page.goto("/models?tab=loras");
  await expect(tile(page, "ink_wash")).toContainText("Anima");
  await expect(tile(page, "flat_color_xl")).toContainText("SDXL");

  await page.goto("/generate");
  await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
  await page.getByRole("option", { name: /^illustriousXL_v01/ }).click();
  await page.getByRole("button", { name: "Add LoRA" }).click();
  await page.getByRole("option", { name: /flat_color_xl/ }).click();
  const use = page.getByRole("switch", { name: "Use flat_color_xl" });
  await expect(use).toBeChecked();
  await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
  await page.getByRole("option", { name: /^wild_anima_v1/ }).click();
  await expect(use).not.toBeChecked();
  await expect(page.getByText("For SDXL")).toBeVisible();
  await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
  await page.getByRole("option", { name: /^illustriousXL_v01/ }).click();
  await expect(use).toBeChecked();

  // From its own page, onto a checkpoint that takes it or the one in use.
  await page.goto("/models?tab=loras");
  await tile(page, "ink_wash").click();
  await expect(page).toHaveURL(/\/models\/loras\/ink_wash$/);
  await page.getByRole("button", { name: "Use in Generate" }).click();
  await expect(page.getByRole("switch", { name: "Use ink_wash" })).toBeVisible();
  await expect(use).toBeVisible();
});

test("workflows sit beside the models: one of Generate opens its page, one from the images its versions, and those their rules", async ({ page }) => {
  await page.goto("/models");
  await page.getByRole("tab", { name: "Workflows" }).click();
  const builtin = tile(page, "^Built-in");
  await builtin.click();
  await expect(page.getByRole("heading", { name: "Built-in", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Use in Generate" })).toBeVisible();
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Workflows" }).click();
  await page.getByRole("button", { name: /^From your images/ }).click();
  await expect(builtin).toHaveCount(0);
  await page.getByRole("link", { name: /\d images?$/ }).first().click();
  await expect(page).toHaveURL(/\/models\/workflows\//);
  await expect(page.getByRole("link", { name: "Set up for Generate" })).toBeVisible();
  const versions = page.getByRole("region", { name: "Versions" });
  // A part of the panel folds, for every page, and unfolds.
  await versions.getByRole("button", { name: "Versions" }).click();
  await expect(versions.getByRole("link")).toHaveCount(0);
  await page.reload();
  await versions.getByRole("button", { name: "Versions" }).click();
  await versions.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/models\/rules\?sig=/);
  await expect(page.getByRole("heading", { name: "Workflow rules" })).toBeVisible();
  await page.getByRole("link", { name: "Workflows", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Workflows" })).toHaveAttribute("aria-selected", "true");
});

test("a checkpoint's page leads with its best images, which open in the viewer", async ({ page, request }) => {
  const models = (await (await request.get(`${API}/images/models`)).json()) as { model: string }[];
  await page.goto(`/models/checkpoints/${encodeURIComponent(models[0].model)}`);
  const best = page.getByRole("region", { name: "Best images" });
  await expect(best.getByRole("link").first()).toBeVisible();
  await best.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/image/);
  await page.keyboard.press("Escape");
  await expect(best).toBeVisible();
});

test("an embedding's page puts it in the prompt", async ({ page, request }) => {
  const { embeddings } = (await (await request.get(`${API}/generate/comfyui/models`)).json()) as { embeddings: string[] };
  await page.goto("/models?tab=embeddings");
  await tile(page, embeddings[0]).click();
  await expect(page.getByRole("heading", { name: embeddings[0], level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Use in Generate" }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("button", { name: "Embedding", exact: true })).toHaveText(embeddings[0]);
});
