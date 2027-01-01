import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API } from "./helpers";
import { prepareRunWorkflow } from "./runs";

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
    // Opening the page asks ComfyUI again what it has.
    const asked = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/comfyui/refresh"));
    await page.getByRole("link", { name: "Models", exact: true }).click();
    expect((await asked).ok()).toBeTruthy();
    await expect(tile(page, "illustriousXL_v01")).toContainText("Illustrious");
    await page.getByRole("button", { name: /^No base model/ }).click();
    await expect(tile(page, "illustriousXL_v01")).toHaveCount(0);
    await tile(page, "hazel_mix_v2").click();
    const panel = page.getByRole("region", { name: "Settings" });
    // Read first; Edit turns it into fields.
    await expect(panel.getByRole("button", { name: "Base model", exact: true })).toHaveCount(0);
    await panel.getByRole("button", { name: "Edit" }).click();
    await expect(panel.getByRole("button", { name: "Save" })).toBeDisabled();
    // The button pressed is gone: the first field has the focus.
    await expect(panel.getByRole("button", { name: "Base model", exact: true })).toBeFocused();
    await expect(panel.getByRole("spinbutton", { name: "CFG" })).toHaveAttribute("placeholder", "Workflow");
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
    // Nothing typed while it saves would be kept: the fields wait.
    let saved = () => {};
    const held = new Promise<void>((done) => { saved = done; });
    await page.route("**/comfyui/profiles", async (route) => { await held; await route.continue(); });
    await panel.getByRole("button", { name: "Save" }).click();
    await expect(steps).toBeDisabled();
    await expect(panel.getByRole("button", { name: "Base model", exact: true })).toBeDisabled();
    saved();
    await expect(panel.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Edit" })).toBeFocused();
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

test("a base model is set right on the tile; a checkpoint's prefix is a preset picked or its own text", async ({ page, request }) => {
  const shared = (await (await request.post(`${API}/generate/presets`, { data: { name: "Paper grain", kind: "positive", text: "paper grain, soft light" } })).json()) as { _id: string };
  const texts = async () => ((await (await request.get(`${API}/generate/presets`)).json()) as { name: string; text: string; model?: string | null }[]).filter((p) => p.model).map((p) => [p.name, p.text]);
  try {
    await page.goto("/models");
    await page.getByRole("button", { name: "Set base model of hazel_mix_v2" }).click();
    await page.getByRole("option", { name: /^NoobAI/ }).click();
    await expect(page).toHaveURL(/\/models$/);
    await expect(tile(page, "hazel_mix_v2")).toContainText("NoobAI");
    await expect(page.getByRole("button", { name: "Set base model of hazel_mix_v2" })).toHaveCount(0);

    await tile(page, "hazel_mix_v2").click();
    // No images of its own: what it can be used with is there instead.
    const loras = page.getByRole("region", { name: "LoRAs for NoobAI" });
    await expect(tile(page, "illustriousXL_v01")).toHaveCount(0);
    await expect(loras.getByRole("link", { name: /flat_color_xl/ })).toHaveAttribute("href", /\/models\/loras\/flat_color_xl$/);
    await expect(loras.getByRole("link", { name: /ink_wash/ })).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Settings" });
    const prefix = panel.getByRole("button", { name: "Prefix", exact: true });
    const text = panel.getByRole("textbox", { name: "Prefix text" });
    await panel.getByRole("button", { name: "Edit" }).click();
    // The last option of a long list is in reach, not cut off by the panel.
    await panel.getByRole("button", { name: "Base model", exact: true }).click();
    await page.getByRole("option").last().click({ trial: true });
    await page.keyboard.press("Escape");
    // A preset fills in its text.
    await prefix.click();
    await page.getByRole("option", { name: /^Paper grain/ }).click();
    await expect(text).toHaveValue("paper grain, soft light");
    // Typed over, it is the checkpoint's own; the preset stays as it was.
    await text.fill("ink outline");
    await expect(prefix).toContainText("hazel_mix_v2");
    await panel.getByRole("button", { name: "Save" }).click();
    await expect(panel.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(panel).toContainText("ink outline");
    expect(await texts()).toEqual([["hazel_mix_v2", "ink outline"]]);
    // Both are there to pick again.
    await panel.getByRole("button", { name: "Edit" }).click();
    await prefix.click();
    await page.getByRole("option", { name: /^Paper grain/ }).click();
    await expect(text).toHaveValue("paper grain, soft light");
    await prefix.click();
    await page.getByRole("option", { name: /^hazel_mix_v2/ }).click();
    await expect(text).toHaveValue("ink outline");
    await panel.getByRole("button", { name: "Cancel" }).click();

    // Generate starts it on that text.
    await page.getByRole("button", { name: "Use in Generate" }).click();
    await expect(page).toHaveURL(/\/generate/);
    await expect(page.getByRole("button", { name: "Prefix preset", exact: true })).toContainText("hazel_mix_v2");
  } finally {
    await put(request, "checkpoint", "hazel_mix_v2", { ...clear, prefix_text: "", bases: null });
    await request.delete(`${API}/generate/presets/${shared._id}`);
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

test("workflows are listed beside the models: one of Generate opens its page, one from the images its versions, and those their rules", async ({ page }) => {
  await page.goto("/models");
  await page.getByRole("tab", { name: "Workflows" }).click();
  await page.getByRole("region", { name: "In Generate" }).getByRole("link", { name: /^Built-in/ }).click();
  await expect(page.getByRole("heading", { name: "Built-in", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Use in Generate" })).toBeVisible();
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Workflows" }).click();
  await page.getByRole("region", { name: "From your images" }).getByRole("link").first().click();
  await expect(page).toHaveURL(/\/models\/workflows\//);
  await expect(page.getByRole("link", { name: "Set up for Generate" })).toBeVisible();
  const versions = page.getByRole("region", { name: "Versions" });
  // A part of the panel folds, for every page, and unfolds.
  await versions.getByRole("button", { name: "Versions" }).click();
  await expect(versions.getByRole("link")).toHaveCount(0);
  await page.reload();
  await versions.getByRole("button", { name: "Versions" }).click();
  await versions.getByRole("link").first().click();
  await expect(page).toHaveURL(/view=rules&sig=/);
  await expect(page.getByRole("tab", { name: /^Rules/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Rules" }).getByRole("button", { name: "Preview" })).toBeVisible();
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(versions).toBeVisible();
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Workflows" }).click();
  await expect(page.getByRole("tab", { name: "Workflows" })).toHaveAttribute("aria-selected", "true");
});

test("a workflow from the images is named on its page, and leaving unsaved rules asks first", async ({ page, request }) => {
  const id = "e2e-flow-0001"; // servers/start_backend.py FLOW_ID
  const list = (await (await request.get(`${API}/rules/signatures`)).json()) as { workflow_id: string | null; workflow_sig: string; sample_image_id: string }[];
  const { workflow_sig, sample_image_id } = list.find((r) => r.workflow_id === id)!;
  try {
    // An image's link doesn't say whose version it is: the page finds that.
    await page.goto(`/image/${encodeURIComponent(sample_image_id)}`);
    await page.getByRole("link", { name: "Edit rule" }).click();
    await expect(page).toHaveURL(new RegExp(`/models/workflows/${id}\\?view=rules&sig=${workflow_sig}`));
    await page.getByRole("button", { name: "Rename workflow" }).click();
    const field = page.getByRole("textbox", { name: "Workflow name" });
    await expect(field).toHaveValue("");
    await field.fill("Harbour flow");
    await field.press("Enter");
    await expect(page.getByRole("heading", { name: "Harbour flow", level: 1 })).toBeVisible();

    const rules = page.getByRole("region", { name: "Rules" });
    await rules.getByPlaceholder(/^Find a node/).fill("KSampler");
    await rules.getByRole("button", { name: /^Pin / }).first().click();
    await expect(rules.getByText("Unsaved changes")).toBeVisible();
    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(rules.getByText("Unsaved changes")).toBeVisible();
    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Leave" }).click();
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");

    await page.goto("/models?tab=workflows&q=harbour");
    await expect(page.getByRole("link", { name: /^Harbour flow/ })).toBeVisible();
  } finally {
    await request.put(`${API}/rules/workflows/${id}/name`, { data: { name: "" } });
  }
});

test("on a narrow screen the rules open on the editor, their versions in one control", async ({ page }) => {
  // The sandbox has one version without a workflow: given twenty more like it.
  await page.route("**/api/v1/rules/signatures", async (route) => {
    const res = await route.fetch();
    const rows = (await res.json()) as { workflow_id: string | null }[];
    const loose = rows.find((r) => !r.workflow_id);
    await route.fulfill({ response: res, json: [...rows, ...Array.from({ length: 20 }, (_, i) => ({ ...loose, workflow_sig: `copy${i}` }))] });
  });
  await page.setViewportSize({ width: 800, height: 1200 });
  await page.goto(`/models/workflows/other?view=rules&sig=copy3`);
  await expect(page.getByRole("button", { name: "Preview" })).toBeInViewport();
  await page.getByRole("button", { name: /^Version:/ }).click();
  await page.getByRole("option", { selected: false }).first().click();
  await expect(page).not.toHaveURL(/sig=copy3/);
  await expect(page.getByRole("button", { name: "Preview" })).toBeInViewport();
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
  await expect(page.getByRole("region", { name: "Embeddings" })).toContainText(embeddings[0]);
});

test("a checkpoint its images were made with and ComfyUI no longer has is under Not installed", async ({ page, request }) => {
  const { checkpoints } = (await (await request.get(`${API}/generate/comfyui/covers`)).json()) as { checkpoints: Record<string, { name: string; images: number }> };
  const installed = ((await (await request.get(`${API}/generate/comfyui/models`)).json()) as { checkpoints: string[] }).checkpoints.map((c) => c.toLowerCase());
  const [key] = Object.entries(checkpoints).find(([k, c]) => c.images > 0 && !installed.some((i) => i.includes(k)))!;
  await page.goto("/models");
  const gone = page.locator(`a[href="/models/checkpoints/${encodeURIComponent(key)}"]`);
  await expect(tile(page, "illustriousXL_v01")).toBeVisible();
  await expect(gone).toHaveCount(0);
  await page.getByRole("button", { name: /^Not installed/ }).click();
  await expect(gone).toContainText("Not installed");
  await expect(page.getByRole("button", { name: /defaults$/ })).toHaveCount(0);
  await gone.click();
  await expect(page.getByRole("region", { name: "Best images" })).toBeVisible();
});

test("a draft on a checkpoint or a style LoRA that isn't installed can't be queued until that is changed", async ({ page, request }) => {
  await prepareRunWorkflow(request);
  await page.addInitScript((draft) => localStorage.getItem("moire.generate.draft") ?? localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    prompt: "1girl, garden",
    checkpoint: "gone_mix.safetensors",
    loras: [{ name: "gone_style.safetensors", strength: 0.8, preset: null }],
  });
  await page.goto("/generate");
  await expect(page.getByRole("button", { name: "Checkpoint not installed" })).toBeDisabled();
  const checkpoint = page.getByRole("button", { name: "Checkpoint", exact: true });
  await expect(checkpoint).toContainText("gone_mix");
  await checkpoint.click();
  await page.getByRole("option", { name: /^illustriousXL_v01/ }).click();
  await expect(page.getByRole("button", { name: "LoRA not installed" })).toBeDisabled();
  await page.getByRole("switch", { name: "Use gone_style" }).click();
  await expect(page.getByRole("button", { name: "LoRA not installed" })).toHaveCount(0);
});

test("a character has a LoRA for each base model, or none, and Generate shows the checkpoint's", async ({ page, request }) => {
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "e2e_two_loras", name: "Two loras" } });
  expect([200, 409]).toContain(made.status());
  const recipe = `${API}/generate/recipes/e2e_two_loras`;
  const loras = async () => ((await (await request.get(recipe)).json()) as { loras: { stem: string | null; bases: string[]; strength: number | null }[] }).loras.map((l) => [l.bases.join(), l.stem, l.strength]);
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), { characters: ["e2e_two_loras"], prompt: "1girl", checkpoint: "illustriousXL_v01.safetensors" });
  await page.goto("/generate");
  await page.getByRole("button", { name: "Edit tags" }).click();
  const rows = page.getByRole("list", { name: "Character LoRAs" });
  // Folded away until it is wanted.
  await expect(page.getByRole("button", { name: /^Character LoRA/ })).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: /^Character LoRA/ }).click();
  // Picked for any: filed under the base model it is made for.
  await rows.getByRole("button", { name: "LoRA for Any base model", exact: true }).click();
  await page.getByRole("option", { name: /flat_color_xl/ }).click();
  await expect(rows.getByRole("button", { name: "LoRA for SDXL", exact: true })).toContainText("flat_color_xl");
  const add = async (base: RegExp) => {
    await page.getByRole("button", { name: "Add for another base model" }).click();
    await page.getByRole("option", { name: base }).click();
  };
  await add(/^Anima/);
  await rows.getByRole("button", { name: "LoRA for Anima", exact: true }).click();
  await page.getByRole("option", { name: /ink_wash/ }).click();
  const strength = rows.getByRole("spinbutton", { name: "LoRA strength for Anima" });
  await strength.fill("0.6");
  await strength.blur();
  await add(/^NoobAI/);
  await rows.getByRole("button", { name: "LoRA for NoobAI", exact: true }).click();
  await page.getByRole("option", { name: "No LoRA" }).click();
  await expect.poll(async () => (await loras()).map(([b, s]) => `${b}:${s}`).sort()).toEqual(["Anima:ink_wash", "NoobAI:null", "SDXL:flat_color_xl"]);
  await expect.poll(async () => (await loras()).find(([b]) => b === "Anima")?.[2]).toBe(0.6);
  // Back to the library's pick, which has none for it.
  await rows.getByRole("button", { name: "Reset the LoRA for NoobAI" }).click();
  await expect(rows.getByRole("listitem")).toHaveCount(2);
  await page.keyboard.press("Escape");

  const card = page.getByLabel("Positive prompt");
  await expect(card.getByRole("button", { name: "Use flat_color_xl" })).toBeVisible();
  await expect(card.getByText("ink_wash")).toHaveCount(0);
  await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
  await page.getByRole("option", { name: /^wild_anima_v1/ }).click();
  await expect(card.getByRole("button", { name: "Use ink_wash" })).toBeVisible();
  await expect(card.getByText("flat_color_xl")).toHaveCount(0);

  await page.goto("/characters/e2e_two_loras");
  const fold = page.getByRole("button", { name: /^LoRAs/ });
  await expect(fold).toContainText("2");
  await expect(page.getByRole("list", { name: "LoRAs" })).toHaveCount(0);
  await fold.click();
  await expect(page.getByRole("list", { name: "LoRAs" }).getByRole("listitem")).toHaveCount(2);
});

test("Models says when ComfyUI can't be reached", async ({ page }) => {
  await page.route(`**${API}/generate/status`, async (route) => {
    const r = await route.fetch();
    await route.fulfill({ json: { ...(await r.json()), configured: true, connected: false, error: "All connection attempts failed" } });
  });
  await page.route("**/comfyui/refresh", (route) => route.fulfill({ status: 503, json: { detail: "All connection attempts failed" } }));
  await page.goto("/models");
  await expect(page.getByText("Unreachable")).toBeVisible();
  // The list as last known stays.
  await expect(tile(page, "illustriousXL_v01")).toBeVisible();
  await page.getByRole("button", { name: "Refresh models" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't reach ComfyUI" })).toBeVisible();
  // A status still being answered would fail the test as the page closes.
  await page.unrouteAll({ behavior: "wait" });
});

test("Models' tabs fit a tablet, and its filters a finger", async ({ page }) => {
  for (const width of [768, 820, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/models");
    await expect(page.getByRole("tab", { name: "Workflows" })).toBeInViewport({ ratio: 1 });
    // Two rows at most.
    expect((await page.locator("header[data-top-band]").boundingBox())!.height).toBeLessThan(120);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const filter = page.getByRole("button", { name: /^All/ });
  await expect.poll(async () => (await filter.boundingBox())!.height).toBeGreaterThanOrEqual(40);
});

test("a model goes by the name the user gives it, everywhere, and is still found by its file's", async ({ page, request }) => {
  const heading = (name: string) => page.getByRole("heading", { name, level: 1 });
  const rename = async (to: string) => {
    await page.getByRole("button", { name: "Rename model" }).click();
    await page.getByRole("textbox", { name: "Model name" }).fill(to);
    await page.getByRole("textbox", { name: "Model name" }).press("Enter");
  };
  try {
    await page.goto("/models/checkpoints/hazel_mix_v2");
    await rename("Quiet Hazel");
    await expect(heading("Quiet Hazel")).toBeVisible();
    await expect(page.getByText("hazel_mix_v2")).toHaveCount(0);
    await page.goto("/models/loras/ink_wash");
    await rename("Brushwork");
    await expect(heading("Brushwork")).toBeVisible();

    await page.goto("/models");
    await expect(tile(page, "Quiet Hazel")).toBeVisible();
    await expect(tile(page, "hazel_mix_v2")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Search models" }).fill("hazel_mix");
    await expect(tile(page, "Quiet Hazel")).toBeVisible();

    // Generate lists it by its name, and finds it by either.
    await page.goto("/generate");
    await page.getByRole("button", { name: "Checkpoint", exact: true }).click();
    await page.getByRole("combobox").last().fill("hazel_mix");
    await page.getByRole("option", { name: /Quiet Hazel/ }).click();
    await expect(page.getByRole("button", { name: "Checkpoint", exact: true })).toContainText("Quiet Hazel");
    // What is sent stays the file.
    expect(await page.evaluate(() => Object.values(localStorage).join())).toContain("hazel_mix_v2.safetensors");

    // The original shows while renaming, and one press goes back to it.
    await page.goto("/models/loras/ink_wash");
    await page.getByRole("button", { name: "Rename model" }).click();
    await page.getByRole("button", { name: "Back to ink_wash" }).click();
    await expect(heading("ink_wash")).toBeVisible();
  } finally {
    for (const [kind, name] of [["checkpoint", "hazel_mix_v2"], ["lora", "ink_wash"]])
      await request.put(`${API}/generate/comfyui/names`, { data: { kind, name, label: null } });
  }
});
