import { expect, test } from "@playwright/test";
import { API, viewerUrl } from "./helpers";
import { prepareRunWorkflow } from "./runs";

// docs/dev/e2e-scenarios.md, "Generate: More seeds". On the fake ComfyUI.

type Batch = {
  _id: number;
  inputs: { count: number; positive_text: string; seeds?: { of: string } | null };
  requests: { seed: number; images: number; outputs: { image_id: string; in_library: boolean }[] }[];
};

test("More seeds of an image: four at a click, eight from the menu, the batch page starting with the original", async ({ page, request }) => {
  test.setTimeout(120_000);
  await prepareRunWorkflow(request);
  const batch = async (id: number): Promise<Batch> => (await request.get(`${API}/generate/batches/${id}`)).json();
  const kept = async (id: number) => (await batch(id)).requests.flatMap((r) => r.outputs).filter((o) => o.in_library).map((o) => o.image_id);

  const first: Batch = await (
    await request.post(`${API}/generate/batches`, { data: { base: "a quiet harbour", width: 832, height: 1216, count: 1, seed: { mode: "fixed", value: 77 } } })
  ).json();
  await expect.poll(async () => (await kept(first._id)).length, { timeout: 60_000 }).toBe(1);
  const [image] = await kept(first._id);

  await page.goto(viewerUrl(image));
  await page.getByRole("tab", { name: /^Generation/ }).click();
  const sent = () => page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/generate/more-seeds"));
  let queued = sent();
  await page.getByRole("button", { name: "More seeds", exact: true }).click();
  const more: Batch = await (await queued).json();
  expect(more.requests.reduce((n, r) => n + r.images, 0)).toBe(4);
  expect(more.requests.map((r) => r.seed)).not.toContain(77);
  expect(more.inputs.positive_text).toBe("a quiet harbour");

  // Its batch, the original first.
  await page.getByRole("button", { name: "Open batch" }).click();
  await expect(page).toHaveURL(new RegExp(`/generations/${more._id}$`));
  await expect(page.getByRole("group", { name: "Original" }).locator(`a[href="${viewerUrl(image)}"]`)).toBeVisible();
  await expect(page.locator('a[href^="/image/"]')).toHaveCount(5, { timeout: 60_000 });

  await page.goto(viewerUrl(image));
  await page.getByRole("tab", { name: /^Generation/ }).click();
  queued = sent();
  await page.getByRole("button", { name: "How many more seeds" }).click();
  await page.getByRole("menuitem", { name: "8 images" }).click();
  expect((await (await queued).json()).inputs.count).toBe(8);
});
