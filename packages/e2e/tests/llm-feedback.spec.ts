import { expect, test } from "@playwright/test";
import { API, LLM_PORT, imageByPath, viewerUrl } from "./helpers";

// The image view's Feedback tab against the fake LLM server
// (servers/fake_llm_server.py): of the prompted tags the tagger missed, it
// calls the first there after all and the rest not drawn, and weights the
// first absent one up.
const FAKE = `http://127.0.0.1:${LLM_PORT}`;

test.beforeEach(async ({ request }) => {
  await request.post(`${FAKE}/fake/reset`);
  const saved = await request.put(`${API}/llm/connection`, {
    data: { provider: "openai_compatible", base_url: `${FAKE}/v1`, model: "fake-vision", api_key: "" },
  });
  expect(saved.ok()).toBeTruthy();
  const status = await (await request.get(`${API}/llm/status?fresh=true`)).json();
  expect(status).toMatchObject({ ok: true, vision: true });
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE}/fake/reset`);
  await request.put(`${API}/llm/connection`, { data: { provider: "" } });
});

test("Check asks the model about the image and keeps its answer", async ({ page, request }) => {
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  const tabs = page.getByRole("tablist", { name: "Image details" });
  await tabs.getByRole("tab", { name: "Check" }).click();

  await expect(page.getByText("A plain test picture.")).toBeVisible();
  await expect(page.getByText(/of \d+ prompted tags made it in/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Missing/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Try in the prompt/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Tagger missed/ })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "AI Insights" })).toBeVisible();

  // Kept: a reload shows the same answer without asking again.
  const asked = (await (await request.get(`${FAKE}/fake/calls`)).json()).filter((c: string) => c === "feedback").length;
  await page.reload();
  await tabs.getByRole("tab", { name: "AI Insights" }).click();
  await expect(page.getByText("A plain test picture.")).toBeVisible();
  const after = (await (await request.get(`${FAKE}/fake/calls`)).json()).filter((c: string) => c === "feedback").length;
  expect(after).toBe(asked);
});

test("a failing server shows its error and Try again asks once more", async ({ page, request }) => {
  const img = await imageByPath(request, "flow");
  // Every call fails until put back: the client retries and tries each reply format.
  await request.post(`${FAKE}/fake/mode`, { data: { fail: 500, fail_count: 1000 } });
  await page.goto(viewerUrl(img._id));
  await page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: "Check" }).click();
  await expect(page.getByText(/500/)).toBeVisible({ timeout: 60_000 });

  await request.post(`${FAKE}/fake/mode`, { data: { fail_count: 0 } });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("A plain test picture.")).toBeVisible();
});

test("a text-only model gets no Feedback tab", async ({ page, request }) => {
  await request.post(`${FAKE}/fake/mode`, { data: { vision: false } });
  const status = await (await request.get(`${API}/llm/status?fresh=true`)).json();
  expect(status).toMatchObject({ ok: true, vision: false });
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  const tabs = page.getByRole("tablist", { name: "Image details" });
  await expect(tabs.getByRole("tab", { name: "Generation" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: /Check|AI Insights/ })).toHaveCount(0);
});
