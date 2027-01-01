import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, COMFY_PORT, takeParts } from "./helpers";

// docs/dev/e2e-scenarios.md, "Generate: output column and LoRA switches". Runs
// after generate-run.spec.ts (named to sort after it), which sets the output
// folder and passes the test run.

type Batch = { _id: number; requests: { state: string; outputs: { image_id: string; in_library: boolean; quarantined: boolean }[] }[] };

const COMFY = `http://127.0.0.1:${COMFY_PORT}`;

/** Until no batch is still running or paused. */
async function settled(request: APIRequestContext) {
  await expect
    .poll(async () => {
      const list: { state: string }[] = await (await request.get(`${API}/generate/batches?limit=20`)).json();
      return list.filter((b) => b.state === "running" || b.state === "paused").length;
    }, { timeout: 60_000 })
    .toBe(0);
}

/** Queues `n` images from the composer as it stands; the batch's id. */
async function queue(page: Page, n: number, prompt = "1girl, smile, garden"): Promise<number> {
  await page.getByLabel("Prompt", { exact: true }).fill(prompt);
  await page.getByRole("spinbutton", { name: "Images", exact: true }).fill(String(n));
  await expect(page.getByRole("button", { name: /^Queue/ })).toBeEnabled({ timeout: 30_000 });
  const queued = page.waitForResponse((r) => r.request().method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
  await page.getByRole("button", { name: /^Queue/ }).click();
  return ((await (await queued).json()) as { _id: number })._id;
}

const getBatch = async (request: APIRequestContext, id: number): Promise<Batch> =>
  (await request.get(`${API}/generate/batches/${id}`)).json();

async function emptyColumn(page: Page) {
  const output = page.getByRole("complementary", { name: "Output" });
  const clear = output.getByRole("button", { name: "Clear output", exact: true });
  // Earlier specs leave batches in the column; wait for them to load.
  await clear.waitFor({ timeout: 30_000 }).catch(() => {});
  if (await clear.isVisible()) await clear.click();
  await expect(output.getByRole("link", { name: "Batch page" })).toHaveCount(0);
  return output;
}

test("an image made while the tab is hidden is there on coming back", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  const output = await emptyColumn(page);
  const id = await queue(page, 1);
  // Another window over Moiré: the page is hidden while the batch runs.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(async () => (await getBatch(request, id)).requests.flatMap((q) => q.outputs).filter((o) => o.in_library).length, {
      timeout: 60_000,
    })
    .toBe(1);
  // Still hidden: the column has polled on and shows it.
  await expect(output.locator('a[href^="/image/"]')).toHaveCount(1, { timeout: 15_000 });
});

test("Fixed keeps the last image's seed, and the image view copies it", async ({ page, request, context }) => {
  await settled(request);
  await page.goto("/generate");
  await page.getByRole("button", { name: "Random", exact: true }).click();
  const id = await queue(page, 1);
  await settled(request);
  const made = (await (await request.get(`${API}/generate/batches/${id}`)).json()).requests[0];
  // Kept across a reload; shown beside Fixed before it is picked.
  await page.reload();
  await page.getByRole("button", { name: `Fixed ${made.seed}` }).click();
  await expect(page.getByRole("spinbutton", { name: "Seed", exact: true })).toHaveValue(String(made.seed));
  await page.getByRole("button", { name: "Random", exact: true }).click();

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect.poll(async () => (await request.get(`${API}/images/${encodeURIComponent(made.outputs[0].image_id)}`)).status()).toBe(200);
  await page.goto(`/image/${encodeURIComponent(made.outputs[0].image_id)}`);
  const seed = page.getByRole("button", { name: `Seed ${made.seed}` });
  const tip = page.getByRole("tooltip");
  // The panel still fills in as the page opens, moving the chip off the pointer.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await seed.hover();
    await expect(tip).toHaveText("Click to copy", { timeout: 1000 });
  }).toPass();
  await seed.click();
  // A neighbour's tip, brushed as the panel moved, may still be closing.
  await expect(tip.filter({ hasText: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(String(made.seed));
});

test("Use image takes any parts of an earlier image into the draft, with Undo", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  await emptyColumn(page);
  const prompt = page.getByLabel("Prompt", { exact: true });
  const seed = page.getByRole("spinbutton", { name: "Seed", exact: true });
  const id = await queue(page, 1, "1girl, garden, hat");
  await settled(request);
  const made = (await (await request.get(`${API}/generate/batches/${id}`)).json()).requests[0];
  const mine = "1girl, beach";
  await prompt.fill(mine);
  await page.getByRole("button", { name: "Random", exact: true }).click();

  const panel = page.getByRole("dialog", { name: "Use image" });
  const use = async (...parts: string[]) => {
    await page.getByRole("complementary", { name: "Output" }).getByRole("button", { name: "Use image" }).click();
    await takeParts(page, ...parts);
  };
  await use("Prompt");
  await expect(prompt).toHaveValue("1girl, garden, hat");
  await expect(seed).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue(mine);

  // What was changed since isn't lost to it.
  await use("Prompt");
  await expect(prompt).toHaveValue("1girl, garden, hat");
  await page.getByRole("button", { name: "More Images" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("The draft has changed since.")).toBeVisible();
  await expect(prompt).toHaveValue("1girl, garden, hat");
  await prompt.fill(mine);

  // The parts taken last are on the next time.
  await page.getByRole("complementary", { name: "Output" }).getByRole("button", { name: "Use image" }).click();
  await expect(panel.getByRole("button", { name: "Prompt" })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: "Seed" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Size", exact: true }).click();
  await page.getByRole("option").last().click();
  const size = page.getByRole("button", { name: "Size", exact: true });
  const picked = await size.textContent();
  await use("Seed");
  await expect(size).toHaveText(picked!);
  await expect(seed).toHaveValue(String(made.seed));
  await expect(prompt).toHaveValue(mine);
  await page.getByRole("button", { name: "Random", exact: true }).click();
  await use("Prompt", "Seed", "Size");
  await expect(prompt).toHaveValue("1girl, garden, hat");
  await expect(seed).toHaveValue(String(made.seed));
  await page.getByRole("button", { name: "Random", exact: true }).click();
});

test("a prompt taken from an image keeps its count tags, though the characters go", async ({ page, request }) => {
  await settled(request);
  const tag = "e2e_count_girl";
  expect([200, 409]).toContain((await request.post(`${API}/tags/characters`, { data: { tag, name: "Count girl" } })).status());
  expect((await request.put(`${API}/generate/recipes/${tag}`, { data: { gender: "girl" } })).ok()).toBeTruthy();
  await page.goto("/generate");
  await emptyColumn(page);
  const prompt = page.getByLabel("Prompt", { exact: true });
  const written = "1girl, solo, garden, scarf";
  await queue(page, 1, written);
  await settled(request);
  await expect(page.getByRole("complementary", { name: "Output" }).getByRole("button", { name: "Use image" })).toBeVisible();
  // Another draft, with a character: theirs are the same count tags.
  await page.evaluate(([t]) => {
    const key = "moire.generate.draft";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), characters: [t], prompt: "1girl, solo, beach" }));
  }, [tag]);
  await page.reload();
  await expect(prompt).toHaveValue("1girl, solo, beach");
  await expect(page.getByText("Count girl").first()).toBeVisible();
  await page.getByRole("complementary", { name: "Output" }).getByRole("button", { name: "Use image" }).click();
  await takeParts(page, "Prompt", "Characters");
  await expect(prompt).toHaveValue(written);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue("1girl, solo, beach");
});

test("a tag's panel names the workflow Moiré made its images with, and its chip shows them", async ({ page, request }) => {
  // Earlier tests queued this prompt.
  const [{ _id: batch }]: { _id: number }[] = await (await request.get(`${API}/generate/batches?limit=1`)).json();
  const { _id: id, name }: { _id: string; name: string } = (await (await request.get(`${API}/generate/batches/${batch}`)).json()).generator;
  const made: string[] = (await (await request.get(`${API}/images/ids?q=garden&generator=${encodeURIComponent(id)}`)).json()).ids;
  expect(made.length).toBeGreaterThan(0);
  await page.goto("/tags?tag=garden");
  await page.getByRole("complementary", { name: "Tag garden" }).getByRole("link", { name }).click();
  await expect(page).toHaveURL(new RegExp(`generator=${encodeURIComponent(id)}`));
  await expect(page.getByText(`Workflow: ${name}`)).toBeVisible();
  await expect(page.locator("[data-tile-index]").first()).toBeVisible();
});

test("Clear rejected takes rejected images out of the column only", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  const output = await emptyColumn(page);
  const id = await queue(page, 2);
  let ids: string[] = [];
  await expect
    .poll(async () => {
      ids = (await getBatch(request, id)).requests.flatMap((q) => q.outputs).filter((o) => o.in_library).map((o) => o.image_id);
      return ids.length;
    }, { timeout: 60_000 })
    .toBe(2);
  const strip = output.getByRole("tablist", { name: "Images in this batch" });
  await expect(strip.getByRole("tab")).toHaveCount(2, { timeout: 15_000 });
  const pill = output.getByRole("button", { name: "Clear 1 rejected" });
  await expect(pill).toHaveCount(0);

  // Reject the one on show (X on the tile); Ctrl+Z takes it back, Ctrl+Shift+Z rejects it again.
  const tile = output.locator('[aria-keyshortcuts="K X P C 1 2 3 4 5"]');
  await tile.focus();
  await tile.press("x");
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(pill).toHaveCount(0, { timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await pill.click({ timeout: 15_000 });
  // One image left: no strip to pick from.
  await expect(strip).toHaveCount(0);
  await expect(pill).toHaveCount(0);
  // Kept everywhere else: the batch still has both, one of them rejected.
  const left = (await getBatch(request, id)).requests.flatMap((q) => q.outputs);
  expect(left).toHaveLength(2);
  const gone = left.find((o) => o.quarantined)!.image_id;
  await page.reload();
  await expect(output.getByRole("link", { name: "Batch page" })).toHaveCount(1);
  await expect(output.getByRole("tablist", { name: "Images in this batch" })).toHaveCount(0);

  // Restored, it shows again.
  await request.post(`${API}/images/${encodeURIComponent(gone)}/quarantine`, { data: { quarantined: false } });
  await page.reload();
  await expect(output.getByRole("tablist", { name: "Images in this batch" }).getByRole("tab")).toHaveCount(2, { timeout: 15_000 });
});

test("Ctrl+Z brings back a cleared column, and a cleared one stays empty after a reload", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  const output = page.getByRole("complementary", { name: "Output" });
  const batches = output.getByRole("link", { name: "Batch page" });
  await expect(batches.first()).toBeVisible({ timeout: 30_000 });
  const before = await batches.count();
  await output.getByRole("button", { name: "Clear output", exact: true }).click();
  await expect(batches).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(batches).toHaveCount(before);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(batches).toHaveCount(0);
  // The column has read its batches again, and none come back.
  const listed = page.waitForResponse((r) => new URL(r.url()).pathname === `${API}/generate/batches` && r.request().method() === "GET");
  await page.reload();
  await listed;
  await expect(batches).toHaveCount(0);
});

test("Clear failed removes failed requests from their batch", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  const output = await emptyColumn(page);
  await request.post(`${COMFY}/fake/fail?count=1`);
  const id = await queue(page, 1);
  await expect(output.getByText("fake failure")).toBeVisible({ timeout: 60_000 });

  await output.getByRole("button", { name: "Clear 1 failed" }).click();
  // Nothing else in it: the batch is gone.
  await expect(output.getByRole("link", { name: "Batch page" })).toHaveCount(0);
  expect((await request.get(`${API}/generate/batches/${id}`)).status()).toBe(404);
  await request.post(`${COMFY}/fake/fail?count=0`);
});

test("a switched-off LoRA stays in the composer but isn't sent", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  await page.getByRole("button", { name: "Add LoRA" }).click();
  await page.getByRole("option", { name: /flat_color_xl/ }).click();
  const use = page.getByRole("switch", { name: "Use flat_color_xl" });
  await expect(use).toBeChecked();
  await use.click();
  await expect(use).not.toBeChecked();

  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
  await queue(page, 1);
  expect((await sent).postDataJSON().loras).toEqual([]);
  // Still there after a reload, still off.
  await page.reload();
  await expect(page.getByRole("switch", { name: "Use flat_color_xl" })).not.toBeChecked();
  const remove = page.getByRole("button", { name: "Remove flat_color_xl" });
  await remove.focus();
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await settled(request);
});

test("clip skip is the model's own until one is picked, then sent and kept", async ({ page, request }) => {
  await settled(request);
  await page.goto("/generate");
  const sampling = page.getByRole("button", { name: "Sampling", exact: true });
  const skip = page.getByRole("button", { name: "Clip skip", exact: true });
  await sampling.click();
  await expect(skip).toContainText("Model's own");
  await skip.click();
  await page.getByRole("option", { name: "-2", exact: true }).click();
  await expect(skip).toContainText("-2");
  await sampling.click();

  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
  const id = await queue(page, 1);
  expect((await sent).postDataJSON().sampling.clip_skip).toBe(-2);
  expect((await (await request.get(`${API}/generate/batches/${id}`)).json()).inputs.sampling.clip_skip).toBe(-2);

  await page.reload();
  await sampling.click();
  await expect(skip).toContainText("-2");
  await page.getByRole("button", { name: "Workflow's settings" }).click();
  await expect(skip).toContainText("Model's own");
  await settled(request);
});

test("a character's LoRA switched off is sent without it", async ({ page, request }) => {
  await settled(request);
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "e2e_lora_girl", name: "Lora girl" } });
  expect([200, 409]).toContain(made.status());
  expect((await request.put(`${API}/generate/recipes/e2e_lora_girl`, { data: { loras: { "": { lora: "flat_color_xl" } } } })).ok()).toBeTruthy();
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["e2e_lora_girl"],
    prompt: "1girl",
  });
  await page.goto("/generate");
  const use = page.getByRole("button", { name: "Use flat_color_xl" });
  await expect(use).toHaveAttribute("aria-pressed", "true");
  await use.click();
  await expect(use).toHaveAttribute("aria-pressed", "false");

  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/batches$/.test(new URL(r.url()).pathname));
  await queue(page, 1, "1girl");
  const body = (await sent).postDataJSON();
  expect(body.characters[0].tag).toBe("e2e_lora_girl");
  expect(body.characters[0].lora).toBeNull();
  await settled(request);
});

test("on a phone every layer stays inside its card, and a character's LoRA strength steps in place", async ({ page, request }) => {
  await settled(request);
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "e2e_lora_girl", name: "Lora girl" } });
  expect([200, 409]).toContain(made.status());
  const recipe = `${API}/generate/recipes/e2e_lora_girl`;
  expect((await request.put(recipe, { data: { loras: { "": { lora: "flat_color_xl", strength: 0.7 } } } })).ok()).toBeTruthy();
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["e2e_lora_girl"],
    prompt: "1girl, 1girl, garden",
    loras: [{ name: "flat_color_xl.safetensors", strength: 0.8, preset: null }],
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/generate");
  const layers = page.getByRole("group", { name: "Composer" });
  const strength = layers.getByRole("spinbutton", { name: "flat_color_xl strength", exact: true });
  await expect(strength).toHaveValue("0.7");
  // Picked as a style too, it goes once: at the character's strength, said in place of its own.
  await expect(layers.getByRole("spinbutton", { name: "flat_color_xl strength value" })).toHaveCount(0);
  await expect(layers.getByText("Sent once, at Lora girl's 0.7")).toBeVisible();
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 780 });
    // The workflow is on the line over the checkpoint it loads, its name whole.
    const settings = page.getByRole("group", { name: "Run settings" });
    const workflow = settings.getByRole("button", { name: "Workflow", exact: true });
    const [over, checkpoint] = await Promise.all([workflow, settings.getByRole("button", { name: "Checkpoint", exact: true })].map(async (b) => (await b.boundingBox())!));
    expect(checkpoint.y - over.y - over.height).toBeGreaterThanOrEqual(0);
    expect(checkpoint.y - over.y - over.height).toBeLessThanOrEqual(12);
    expect(await workflow.locator(".truncate").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect(async () => {
      const right = await layers.evaluate((el) => Math.max(...[...el.querySelectorAll("button, input, textarea")].map((c) => c.getBoundingClientRect().right)));
      expect(right).toBeLessThanOrEqual(width - 16);
    }).toPass({ timeout: 5_000 });
  }

  const more = layers.getByRole("button", { name: "More flat_color_xl strength", exact: true });
  await more.click();
  await more.click();
  await expect(strength).toHaveValue("0.8");
  await expect.poll(async () => (await (await request.get(recipe)).json()).lora.strength).toBe(0.8);
  await page.reload();
  await expect(strength).toHaveValue("0.8");
});

test("typing a Danbooru alias suggests its tag", async ({ page }) => {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill("");
  // `smiling` is Danbooru's alias of `smile`, a tag the library has.
  await prompt.pressSequentially("smiling");
  // The row says what was typed led to it: `smiling -> smile`.
  const first = page.getByRole("listbox").getByRole("option").first();
  await expect(first).toContainText("smiling");
  await expect(first).toContainText("is an alias of");
  await expect(first).toContainText("smile");
  await prompt.press("Tab");
  await expect(prompt).toHaveValue(/^smile/);
});
