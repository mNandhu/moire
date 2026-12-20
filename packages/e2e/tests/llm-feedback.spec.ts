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
  // What the tagger missed sits folded under the verdicts.
  await page.getByText("Tagger missed").click();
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

  // What the check found drawn (the fake: the first missed tag, a setting
  // here; framing verdicts don't count) is searchable, the tagger aside.
  const found = await (await request.get(`${API}/llm/feedback/${encodeURIComponent(img._id)}`)).json();
  const there = found.missed.find((m: { verdict: string }) => m.verdict === "tagger_missed").tag;
  const hits = await (await request.get(`${API}/images`, { params: { q: `drawn:${there}` } })).json();
  expect(hits.map((h: { _id: string }) => h._id)).toEqual([img._id]);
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

test("Remix with fixes takes the picked fixes to Generate and each output says whether they took", async ({ page, request }) => {
  test.setTimeout(120_000);
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  // Checked by the first test: the tab may already read AI Insights.
  await page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: /^(Check|AI Insights)$/ }).click();
  const remix = page.getByRole("button", { name: "Remix with 1 fix" });
  await expect(remix).toBeEnabled();
  // Unticked, there is nothing to try.
  const box = page.getByRole("checkbox", { name: /^Try / });
  await box.focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Remix with 0 fixes" })).toBeDisabled();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  await remix.click();

  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByText("Remixing an image")).toBeVisible();
  // A remix opens the assistant on Edit, and Write new stays a click away.
  await expect(page.getByRole("button", { name: "Edit prompt" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Write new" })).toBeEnabled();
  const tried = page.getByRole("list", { name: "Fixes tried" });
  await expect(tried.getByRole("listitem")).toHaveCount(1);
  await expect(tried.getByRole("listitem")).toHaveAccessibleName(/^Stronger: /);

  const run = page.getByRole("button", { name: "Queue 1 image" });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  // The output, untagged in this sandbox, can't say yet.
  const output = page.getByRole("complementary", { name: "Output" });
  await expect(output.getByRole("list", { name: "Fixes tried" })).toContainText(/Not known yet · stronger /, { timeout: 60_000 });
});

test("Use as reference opens Generate with the image attached for Write new", async ({ page, request }) => {
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  await page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: "Generation" }).click();
  await page.getByRole("button", { name: "Use as reference" }).click();

  await expect(page).toHaveURL(/\/generate/);
  await expect(page.getByRole("button", { name: "Write new" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("img", { name: "Attached image" })).toBeVisible();
  await page.getByRole("button", { name: "Remove attached image" }).click();
  await expect(page.getByRole("img", { name: "Attached image" })).toHaveCount(0);
});

test("Conversation reviews a draft, queues it manually and reopens the output for editing", async ({ page, request }) => {
  test.setTimeout(120_000);
  const settings = (await (await request.get(`${API}/llm/settings`)).json());
  try {
    await request.put(`${API}/llm/settings`, { data: { ...settings, check_generated: true, check_all: false } });
    await page.goto("/generate?mode=conversation");
    const send = page.getByRole("button", { name: "Send", exact: true });
    const message = page.getByLabel("Message", { exact: true });
    await message.fill("A smiling person in a garden");
    await send.click();
    const apply = page.getByRole("button", { name: "Apply changes" });
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await apply.click();
    const prompt = page.getByLabel("Prompt", { exact: true });
    await expect(prompt).toHaveValue(/smile/);
    await page.getByRole("button", { name: "Queue", exact: true }).click();
    await expect(page.getByText("Active image #1")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByLabel("Use image #4")).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => {
      const calls: string[] = await (await request.get(`${FAKE}/fake/calls`)).json();
      return calls.filter(c => c === "feedback").length;
    }, { timeout: 60_000 }).toBe(4);
    await page.getByLabel("Use image #2").click();
    await expect(page.getByText("A plain test picture.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Active image #2")).toBeVisible();
    await message.fill("Remove the smile");
    await send.click();
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await apply.click();
    await expect(prompt).not.toHaveValue(/smile/);
    await page.getByRole("button", { name: "Restore recipe" }).click();
    await expect(prompt).toHaveValue(/smile/);
  } finally {
    await request.put(`${API}/llm/settings`, { data: settings });
  }
});
