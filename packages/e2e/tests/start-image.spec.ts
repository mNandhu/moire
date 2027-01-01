import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, imageByPath, viewerUrl } from "./helpers";
import { FAKE_COMFY, prepareRunWorkflow } from "./runs";

// docs/dev/e2e-scenarios.md, "Generate: from an image". On the fake ComfyUI.

type Batch = {
  _id: number;
  inputs: { width: number; height: number; positive_text: string; start?: { of: string; denoise: number } | null };
  requests: { seed: number; outputs: { image_id: string; in_library: boolean }[] }[];
};

/** An image Moiré queued, at a prompt of its own. */
async function made(request: APIRequestContext, base: string, checkpoint?: string): Promise<string> {
  const first: Batch = await (
    await request.post(`${API}/generate/batches`, { data: { base, checkpoint, width: 832, height: 1216, count: 1, seed: { mode: "fixed", value: 77 } } })
  ).json();
  const kept = async () => {
    const b: Batch = await (await request.get(`${API}/generate/batches/${first._id}`)).json();
    return b.requests.flatMap((r) => r.outputs).filter((o) => o.in_library).map((o) => o.image_id);
  };
  await expect.poll(async () => (await kept()).length, { timeout: 60_000 }).toBe(1);
  return (await kept())[0];
}

const queuedBy = (page: Page, path: string) =>
  page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(path) && r.ok());
const generation = async (page: Page, image: string) => {
  await page.goto(viewerUrl(image));
  await page.getByRole("tab", { name: /^Generation/ }).click();
};
/** The image was never rated, so sending it is asked about. */
const agree = (page: Page) =>
  page.getByRole("dialog", { name: "Send this image to ComfyUI?" }).getByRole("button", { name: "Send", exact: true }).click();

test.describe.configure({ timeout: 90_000 });
test.beforeEach(async ({ request }) => {
  await prepareRunWorkflow(request);
  // Hires is sized from the file.
  await request.post(`${FAKE_COMFY}/fake/shrink?by=1`);
});
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_COMFY}/fake/shrink?by=8`);
});

const stage = (page: Page) => page.getByRole("group", { name: "Starting image" });
const queue = (page: Page) => page.getByRole("button", { name: /^(Queue|Generate)/ }).first();
const batchCount = async (request: APIRequestContext) =>
  ((await (await request.get(`${API}/generate/batches?limit=200`)).json()) as unknown[]).length;

test("Hires opens Generate on the image, larger, on its own seed, and queues nothing until asked", async ({ page, request }) => {
  const image = await made(request, "a quiet pier", "illustriousXL_v01.safetensors");
  const before = await batchCount(request);
  await generation(page, image);
  await page.getByRole("button", { name: "Hires", exact: true }).click();
  await expect(page).toHaveURL(/\/generate/);

  // The image leads the composer, with the size it is drawn at.
  await expect(stage(page).getByRole("link", { name: "Open the starting image" })).toBeVisible();
  await expect(stage(page).getByRole("radio", { name: "1.5x" })).toBeChecked();
  await expect(stage(page)).toContainText("1248×1824");
  await expect(stage(page).getByRole("slider", { name: "Denoise", exact: true })).toHaveValue("0.35");
  await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue("a quiet pier");
  await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("77");
  expect(await batchCount(request)).toBe(before);

  await stage(page).getByRole("radio", { name: "1.25x" }).click();
  await expect(stage(page)).toContainText("1040×1520");
  // Saying no to sending it queues nothing.
  await queue(page).click();
  await page.getByRole("dialog", { name: "Send this image to ComfyUI?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await batchCount(request)).toBe(before);

  const queued = queuedBy(page, "/generate/batches");
  await queue(page).click();
  await agree(page);
  const larger: Batch = await (await queued).json();
  expect(larger.inputs).toMatchObject({ width: 1040, height: 1520, positive_text: "a quiet pier", start: { of: image, denoise: 0.35 } });
  expect(larger.requests.map((r) => r.seed)).toEqual([77]);

  // What came of it takes its place beside the original.
  const fresh = page.getByRole("link", { name: "Open the new image" });
  await expect(fresh).toBeVisible({ timeout: 30_000 });
  // So there is no output column beside it, nor a notification over it.
  await expect(page.getByRole("complementary", { name: "Output" })).toHaveCount(0);
  await expect(page.getByText("Generation complete")).toHaveCount(0);

  // Another try joins it; the first is a click away.
  const first = await fresh.getAttribute("href");
  await stage(page).getByRole("slider", { name: "Denoise", exact: true }).fill("0.6");
  await queue(page).click();
  await agree(page);
  const tries = page.getByRole("group", { name: "Made from this image" }).getByRole("button");
  await expect(tries).toHaveCount(2, { timeout: 30_000 });
  await expect(tries.first()).toHaveAccessibleName(/^Denoise 0\.6,/);
  await expect(fresh).not.toHaveAttribute("href", first!);
  await tries.last().click();
  await expect(fresh).toHaveAttribute("href", first!);

  // Seen large, it lies over the page: a try picked is still there after.
  await fresh.click();
  await expect(page.getByRole("tab", { name: /^Generation/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fresh).toHaveAttribute("href", first!);

  // It takes the original's place, at its own size, to go on from; undo brings that back.
  await stage(page).getByRole("button", { name: "Use as original" }).click();
  const source = stage(page).getByRole("link", { name: "Open the starting image" });
  await expect(source).toHaveAttribute("href", first!);
  await expect(stage(page).getByRole("radio", { name: "1x", exact: true })).toBeChecked();
  await expect(stage(page)).toContainText("1040×1520");
  await expect(fresh).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(source).toHaveAttribute("href", viewerUrl(image));
  await expect(tries).toHaveCount(2);

  // Its page starts with the one it was made from.
  await page.goto(`/generations/${larger._id}`);
  await expect(page.getByRole("group", { name: "Original" }).locator(`a[href="${viewerUrl(image)}"]`)).toBeVisible();

  // So does its own image, which opens the original and compares with it.
  await page.goto(first!);
  await page.getByRole("tab", { name: /^Generation/ }).click();
  const original = page.getByRole("group", { name: "Original" });
  await expect(original).toContainText("1.25x · Denoise 0.35");
  await original.getByRole("link", { name: "Compare" }).click();
  await expect(page).toHaveURL(/\/compare/);
  await page.goBack();
  await original.getByRole("link", { name: "Open the original" }).click();
  await expect(page).toHaveURL(viewerUrl(image));
  await expect(page.getByRole("button", { name: "Hires", exact: true })).toBeVisible();
  await expect(original).toHaveCount(0);
});

test("Hires keeps a LoRA ComfyUI doesn't have, marked, for the user to take off", async ({ page, request }) => {
  const image = await made(request, "a quiet reef", "illustriousXL_v01.safetensors");
  await page.route(`**/generate/remix/**full=1**`, async (route) => {
    const res = await route.fetch();
    const doc = await res.json();
    await route.fulfill({ response: res, json: { ...doc, batch: null, loras: [{ name: "long_gone", strength: 0.8, installed: false }] } });
  });
  await generation(page, image);
  await page.getByRole("button", { name: "Hires", exact: true }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByText("long_gone").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "LoRA not installed" })).toBeDisabled();
});

test("Hires of an image that says nothing of how it was made: Generate says so, and runs on what is picked", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  await page.route(`**${API}/images/${encodeURIComponent(_id)}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), gen: null } });
  });
  // As the server answers for a file without generation data.
  await page.route(`**/generate/remix/**full=1**`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), base: null, checkpoint: null, model: null, loras: [], seed: null, prompt_from: "ai_tags" } });
  });
  await generation(page, _id);
  await expect(page.getByText("No generation data in this file.")).toBeVisible();
  await page.getByRole("button", { name: "Hires", exact: true }).click();
  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByText(/Nothing says which model made this image/)).toBeVisible();
  await expect(stage(page).getByRole("radio", { name: "1.5x" })).toBeChecked();
});

test("Image to image: from the image view to Generate, its strength set, another picked and taken off", async ({ page, request }) => {
  const image = await made(request, "a quiet cove");
  await generation(page, image);
  await page.getByRole("button", { name: "Image to image" }).click();
  await expect(page).toHaveURL(/\/generate/);
  const start = stage(page);
  await expect(start.getByRole("radio", { name: "1x", exact: true })).toBeChecked();
  await start.getByRole("slider", { name: "Denoise", exact: true }).fill("0.7");

  await start.getByRole("button", { name: /^About Denoise/ }).hover();
  await expect(page.getByRole("tooltip")).toContainText("noised before it is sampled");
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const queued = queuedBy(page, "/generate/batches");
  await queue(page).click();
  await agree(page);
  expect((await (await queued).json()).inputs).toMatchObject({ width: 832, height: 1216, positive_text: "a quiet cove", start: { of: image, denoise: 0.7 } });

  await start.getByRole("button", { name: "Change the starting image" }).click();
  const choose = page.getByRole("dialog", { name: "Choose a starting image" });
  await choose.getByRole("button", { name: /^Start from / }).first().click();
  await expect(choose).toHaveCount(0);
  await expect(start.getByRole("slider", { name: "Denoise", exact: true })).toHaveValue("0.7");
  await start.getByRole("button", { name: "Remove the starting image" }).click();
  // Its place stays, for another; text to image is a mode away.
  await expect(start.getByRole("button", { name: "Start from an image" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose a starting image" })).toBeDisabled();
  await page.getByRole("button", { name: "Manual", exact: true }).click();
  await expect(start).toHaveCount(0);
  const output = page.getByRole("complementary", { name: "Output" });
  await expect(output).toBeVisible();

  // What floats at the foot of an image opened over the page has no Queue bar under it.
  const bar = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--run-bar"));
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(bar).toMatch(/^[1-9]\d*px$/);
  await output.locator(`a[href="${viewerUrl(image)}"]`).first().click();
  await expect(page.getByRole("tab", { name: /^Generation/ })).toBeVisible();
  await expect.poll(bar).toBe("");
});

test.describe("with a workflow made to start from an image", () => {
  let id: string;
  test.beforeEach(async ({ request }) => {
    const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
    const created = await request.post(`${API}/generate/generators`, {
      data: {
        name: "Second pass",
        source: {
          filename: "second-pass.json",
          graph: {
            "1": node("LoadImage", { image: "a.png" }),
            "2": node("CheckpointLoaderSimple", { ckpt_name: "illustriousXL_v01.safetensors" }),
            "3": node("CLIPTextEncode", { text: "1girl", clip: ["2", 1] }),
            "4": node("CLIPTextEncode", { text: "lowres", clip: ["2", 1] }),
            "5": node("VAEEncode", { pixels: ["1", 0], vae: ["2", 2] }),
            "6": node("KSampler", { model: ["2", 0], positive: ["3", 0], negative: ["4", 0], latent_image: ["5", 0], seed: 1, steps: 20, cfg: 5, sampler_name: "euler", scheduler: "normal", denoise: 0.4 }),
            "7": node("VAEDecode", { samples: ["6", 0], vae: ["2", 2] }),
            "9": node("SaveImage", { images: ["7", 0], filename_prefix: "second" }),
          },
        },
        slots: { positive: ["3", "text"], negative: ["4", "text"], seeds: [["6", "seed"]], checkpoint: ["2", "ckpt_name"], image: ["1", "image"], denoise: ["6", "denoise"] },
        defaults: { base: "1girl", negative: "lowres" },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    id = (await created.json())._id;
    const tested = await request.post(`${API}/generate/generators/${id}/test`, { data: {} });
    expect(tested.ok(), await tested.text()).toBe(true);
    await expect.poll(async () => (await (await request.get(`${API}/generate/generators/${id}`)).json()).ready, { timeout: 60_000 }).toBe(true);
  });
  test.afterEach(async ({ request }) => {
    await request.delete(`${API}/generate/generators/${id}`);
  });

  test("Generate switches between text and an image, each on its own workflow and size, the prompt with both", async ({ page }) => {
    await page.goto("/generate");
    const workflow = page.getByRole("button", { name: "Workflow", exact: true });
    const mode = (name: string) => page.getByRole("button", { name, exact: true });
    await page.getByLabel("Prompt", { exact: true }).fill("a quiet harbour");
    await expect(workflow).toContainText("Built-in");
    await expect(mode("Manual")).toHaveAttribute("aria-pressed", "true");
    // Text offers no workflow that needs an image.
    await workflow.click();
    await expect(page.getByRole("option", { name: /Built-in/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /Second pass/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await mode("Image to image").click();
    await expect(page).toHaveURL(/mode=image/);
    await expect(workflow).toContainText("Second pass");
    await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue("a quiet harbour");
    await expect(page.getByRole("complementary", { name: "Output" })).toHaveCount(0);
    await workflow.click();
    await expect(page.getByRole("option", { name: /Built-in/ })).toBeVisible();
    await expect(page.getByRole("option").filter({ hasText: /Second pass|Built-in/ }).first()).toContainText("Second pass");
    await page.keyboard.press("Escape");

    // Undone, text's draft is in Manual again.
    await page.keyboard.press("Control+z");
    await expect(mode("Manual")).toHaveAttribute("aria-pressed", "true");
    await expect(workflow).toContainText("Built-in");
    await expect(page).not.toHaveURL(/mode=/);
    await mode("Image to image").click();
    await expect(workflow).toContainText("Second pass");
    await page.reload();
    await expect(mode("Image to image")).toHaveAttribute("aria-pressed", "true");

    // The input is picked right there.
    await stage(page).getByRole("button", { name: "Start from an image" }).click();
    await page.getByRole("dialog", { name: "Choose a starting image" }).getByRole("button", { name: /^Start from / }).first().click();
    const source = stage(page).getByRole("link", { name: "Open the starting image" });
    await expect(source).toBeVisible();
    const href = await source.getAttribute("href");

    await mode("Manual").click();
    await expect(stage(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/mode=/);
    await expect(workflow).toContainText("Built-in");
    await expect(page.getByRole("complementary", { name: "Output" })).toBeVisible();
    await mode("Image to image").click();
    await expect(source).toHaveAttribute("href", href!);
    await expect(workflow).toContainText("Second pass");

    // Switched before the workflows are read: it moves once they are.
    await mode("Manual").click();
    await page.evaluate(() => localStorage.removeItem("moire.generate.modes"));
    await page.route("**/generate/generators", async (route) => {
      await new Promise((done) => setTimeout(done, 1500));
      await route.continue();
    });
    await page.reload();
    await mode("Image to image").click();
    await expect(workflow).toContainText("Second pass");

    // A conversation starts from text, and Manual after it.
    await mode("Conversation").click();
    await expect(workflow).toContainText("Built-in");
    await mode("Manual").click();
    await expect(stage(page)).toHaveCount(0);
  });

  test("the Workflows tab keeps those that start from an image apart, and using one opens that mode", async ({ page }) => {
    await page.goto("/models?tab=workflows");
    const mine = page.getByRole("region", { name: "In Generate" });
    const of = (name: string) => mine.getByRole("group", { name });
    await expect(of("Text to image").getByRole("link", { name: /^Built-in/ })).toBeVisible();
    await expect(of("Text to image").getByRole("link", { name: /Second pass/ })).toHaveCount(0);
    await of("Image to image").getByRole("link", { name: /Second pass/ }).click();
    await page.getByRole("link", { name: "Use in Generate" }).click();
    await expect(page.getByRole("button", { name: "Image to image", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Workflow", exact: true })).toContainText("Second pass");
    await expect(stage(page).getByRole("button", { name: "Start from an image" })).toBeVisible();

    // A text one goes back to Manual.
    await page.goto("/generate?workflow=builtin");
    await expect(page.getByRole("button", { name: "Manual", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(stage(page)).toHaveCount(0);
  });
});
