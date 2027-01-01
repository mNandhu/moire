import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, imageByPath, viewerUrl } from "./helpers";
import { FAKE_COMFY, prepareRunWorkflow } from "./runs";

// docs/dev/e2e-scenarios.md, "Generate: from an image". On the fake ComfyUI.

type Batch = {
  _id: number;
  inputs: { width: number; height: number; positive_text: string; start?: { of: string; denoise: number; scale?: number } | null };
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
  // A Hires is sized from the file.
  await request.post(`${FAKE_COMFY}/fake/shrink?by=1`);
});
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_COMFY}/fake/shrink?by=8`);
});

test("Hires of an image: at a click, then another way, which the next click repeats", async ({ page, request }) => {
  const image = await made(request, "a quiet pier", "illustriousXL_v01.safetensors");
  await generation(page, image);
  const hires = page.getByRole("group", { name: "Hires" });

  let queued = queuedBy(page, "/generate/hires");
  await hires.getByRole("button", { name: "Hires", exact: true }).click();
  await agree(page);
  const larger: Batch = await (await queued).json();
  expect(larger.inputs).toMatchObject({ width: 1248, height: 1824, positive_text: "a quiet pier", start: { of: image, denoise: 0.35, scale: 1.5 } });

  await hires.getByRole("button", { name: "Hires options" }).click();
  const panel = page.getByRole("dialog", { name: "Hires options" });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await panel.getByRole("button", { name: /^About Denoise/ }).hover();
  await expect(page.getByRole("tooltip")).toContainText("second sampling pass");
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await panel.getByRole("radio", { name: "2x", exact: true }).click();
  await panel.getByRole("radio", { name: "0.6" }).click();
  queued = queuedBy(page, "/generate/hires");
  await panel.getByRole("button", { name: "Queue at 1664×2432" }).click();
  await agree(page);
  expect((await (await queued).json()).inputs.start).toMatchObject({ denoise: 0.6, scale: 2 });

  await generation(page, image);
  queued = queuedBy(page, "/generate/hires");
  await hires.getByRole("button", { name: "Hires", exact: true }).click();
  await agree(page);
  expect((await (await queued).json()).inputs.start).toMatchObject({ denoise: 0.6, scale: 2 });

  // Its page starts with the one it was made from.
  await page.goto(`/generations/${larger._id}`);
  await expect(page.getByRole("group", { name: "Original" }).locator(`a[href="${viewerUrl(image)}"]`)).toBeVisible();
});

test("Hires of an image that says nothing of how it was made: a workflow is picked, and kept", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  await page.route(`**${API}/images/${encodeURIComponent(_id)}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), gen: null } });
  });
  // As the server answers for a file without generation data.
  await page.route("**/generate/hires/**", async (route) => {
    const res = await route.fetch();
    const o = await res.json();
    await route.fulfill({ response: res, json: { ...o, base: null, checkpoint: null, workflows: o.workflows.map((w: object) => ({ ...w, suits: false })) } });
  });
  await generation(page, _id);
  await expect(page.getByText("No generation data in this file.")).toBeVisible();
  const hires = page.getByRole("group", { name: "Hires" });
  await hires.getByRole("button", { name: "Hires", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Hires options" });
  const go = panel.getByRole("button", { name: /^Queue at / });
  await expect(go).toBeDisabled();
  await panel.getByRole("button", { name: "Workflow", exact: true }).click();
  await page.getByRole("option", { name: "Built-in" }).click();
  await panel.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByRole("option").first().click();
  const queued = queuedBy(page, "/generate/hires");
  await go.click();
  await agree(page);
  expect((await (await queued).json()).inputs.start).toMatchObject({ of: _id, scale: 1.5 });

  // The next one starts on that workflow.
  await generation(page, _id);
  await hires.getByRole("button", { name: "Hires options" }).click();
  await expect(panel.getByRole("button", { name: "Workflow", exact: true })).toHaveText(/Built-in/);
});

test("Hires: saying no to sending the image queues nothing", async ({ page, request }) => {
  const image = await made(request, "a quiet jetty");
  const count = async () => ((await (await request.get(`${API}/generate/batches?limit=200`)).json()) as unknown[]).length;
  await generation(page, image);
  const before = await count();
  await page.getByRole("group", { name: "Hires" }).getByRole("button", { name: "Hires", exact: true }).click();
  await page.getByRole("dialog", { name: "Send this image to ComfyUI?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await count()).toBe(before);
});

test("Image to image: from the image view to Generate, its strength set, another picked and taken off", async ({ page, request }) => {
  const image = await made(request, "a quiet cove");
  await generation(page, image);
  await page.getByRole("button", { name: "Image to image" }).click();
  await expect(page).toHaveURL(/\/generate/);
  const start = page.getByRole("group", { name: "Starting image" }).first();
  await start.getByRole("slider", { name: "Denoise", exact: true }).fill("0.7");

  await start.getByRole("button", { name: /^About Denoise/ }).hover();
  await expect(page.getByRole("tooltip")).toContainText("noised before it is sampled");
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const queued = queuedBy(page, "/generate/batches");
  await page.getByRole("button", { name: /^(Queue|Generate)/ }).first().click();
  await agree(page);
  expect((await (await queued).json()).inputs).toMatchObject({ width: 832, height: 1216, positive_text: "a quiet cove", start: { of: image, denoise: 0.7 } });

  await start.getByRole("button", { name: "Change the starting image" }).click();
  const choose = page.getByRole("dialog", { name: "Choose a starting image" });
  await choose.getByRole("button", { name: /^Start from / }).first().click();
  await expect(choose).toHaveCount(0);
  await expect(start.getByRole("slider", { name: "Denoise", exact: true })).toHaveValue("0.7");
  await start.getByRole("button", { name: "Remove the starting image" }).click();
  await expect(start.getByRole("button", { name: "Start from an image" })).toBeVisible();
});
