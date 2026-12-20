import { expect, test } from "@playwright/test";
import { API } from "./helpers";

// Settings > LLM's connection form. The sandbox has no model server: the
// models list and the status probe are answered here where a spec needs a
// working one, and the saved connection is cleared after each test.
test.afterEach(async ({ request }) => {
  await request.put(`${API}/llm/connection`, { data: { provider: "" } });
});

test("a self-hosted server is saved and tested, and stays saved", async ({ page }) => {
  await page.goto("/settings?section=llm");
  await expect(page.getByText("Not set up")).toBeVisible();

  await page.getByRole("button", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI-compatible server" }).click();
  await page.getByLabel("Address", { exact: true }).fill("http://127.0.0.1:9/v1");
  // No server there to list its models: the name is typed.
  const model = page.getByRole("textbox", { name: "Model" });
  await model.fill("local-model");
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText(/^Saved\. Can't connect/)).toBeVisible();
  await expect(page.getByText("Can't connect", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Provider" })).toHaveText(/OpenAI-compatible server/);
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("http://127.0.0.1:9/v1");
  await expect(page.getByRole("textbox", { name: "Model" })).toHaveValue("local-model");
  await expect(page.getByRole("button", { name: "Test" })).toBeEnabled();
});

test("a hosted provider lists its models and keeps the saved key", async ({ page }) => {
  const listed: { api_key: string }[] = [];
  await page.route(`**${API}/llm/models`, async (route) => {
    listed.push(route.request().postDataJSON());
    await route.fulfill({ json: { models: ["alpha", "beta"] } });
  });
  await page.route(`**${API}/llm/status*`, (route) =>
    route.fulfill({ json: { configured: true, ok: true, model: "beta", vision: true } }),
  );

  await page.goto("/settings?section=llm");
  await page.getByRole("button", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI", exact: true }).click();
  const key = page.getByLabel("API key", { exact: true });
  await key.fill("sk-test");
  await page.getByRole("button", { name: "Model" }).click();
  await page.getByRole("option", { name: "beta" }).click();

  // Said once: a hosted provider gets the images.
  await page.getByRole("button", { name: "Save and test" }).click();
  const warn = page.getByRole("dialog", { name: "Send images to OpenAI?" });
  await warn.getByRole("button", { name: "Use OpenAI" }).click();
  await expect(page.getByText("Saved. Connected to beta")).toBeVisible();
  await expect(page.getByText("Sees images")).toBeVisible();
  // The taste profile starts off for a hosted provider.
  await expect(page.getByLabel("Write prompts in my taste")).not.toBeChecked();
  // The key comes back masked; focusing and leaving it empty keeps it.
  await expect(key).not.toHaveValue("sk-test");
  await key.focus();
  await expect(key).toHaveValue("");
  await key.blur();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  expect(listed.map((l) => l.api_key)).toContain("sk-test");
});
