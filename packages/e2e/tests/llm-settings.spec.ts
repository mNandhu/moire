import { expect, test } from "@playwright/test";
import { API, resetLlm } from "./helpers";

// Settings > LLM's connection form. The sandbox has no model server: the
// models list and the status probe are answered here where a spec needs a
// working one, and the saved connection is cleared after each test.
test.beforeEach(async ({ request }) => resetLlm(request));
test.afterEach(async ({ request }) => resetLlm(request));

test("a self-hosted server is saved and tested, and stays saved", async ({ page }) => {
  await page.goto("/settings?section=llm");
  await expect(page.getByText("Not set up")).toBeVisible();

  await page.getByRole("button", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI-compatible server" }).click();
  await page.getByLabel("Address", { exact: true }).fill("http://127.0.0.1:9/v1");
  // No server there to list its models: the name is typed.
  const model = page.getByRole("textbox", { name: "Model" });
  await model.fill("local-model");
  await page.getByLabel("Max output tokens").fill("4096");
  // Past the bound: the most it takes.
  const calls = page.getByLabel("Calls at once", { exact: true });
  await expect(calls).toHaveValue("1");
  await calls.fill("40");
  await calls.press("Enter");
  await expect(calls).toHaveValue("32");
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText(/^Saved\. Can't connect/)).toBeVisible();
  await expect(page.getByText("Can't connect", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Provider" })).toHaveText(/OpenAI-compatible server/);
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("http://127.0.0.1:9/v1");
  await expect(page.getByRole("textbox", { name: "Model" })).toHaveValue("local-model");
  await expect(page.getByLabel("Calls at once", { exact: true })).toHaveValue("32");
  await expect(page.getByLabel("Max output tokens")).toHaveValue("4096");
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

test("connections are kept side by side, renamed and switched, with a certificate", async ({ page }) => {
  await page.goto("/settings?section=llm");
  const address = page.getByLabel("Address", { exact: true });
  await page.getByRole("button", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI-compatible server" }).click();
  await address.fill("http://127.0.0.1:9/v1");
  await page.getByRole("textbox", { name: "Model" }).fill("home-model");
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText(/^Saved\. Can't connect/)).toBeVisible();

  await page.getByRole("button", { name: "Rename connection" }).click();
  await page.getByLabel("Connection name").fill("home");
  await page.getByLabel("Connection name").press("Enter");
  await expect(page.getByText("home", { exact: true })).toBeVisible();

  // A second one starts empty and is the one in use.
  await page.getByRole("button", { name: "New connection" }).click();
  await expect(page.getByRole("button", { name: "Provider" })).toHaveText(/Not set/);
  await page.getByRole("button", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI-compatible server" }).click();
  await address.fill("https://127.0.0.1:9/v1");
  // A server over TLS may need its own certificate trusted.
  const cert = page.getByLabel("TLS certificate (optional)");
  await cert.fill("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----");
  await page.getByRole("textbox", { name: "Model" }).fill("work-model");
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText(/^Saved\. Can't connect/)).toBeVisible();

  await page.getByRole("button", { name: "Switch connection" }).click();
  await page.getByRole("option", { name: /^home/ }).click();
  await expect(address).toHaveValue("http://127.0.0.1:9/v1");
  await expect(page.getByRole("textbox", { name: "Model" })).toHaveValue("home-model");
  await page.reload();
  await expect(page.getByText("home", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Switch connection" }).click();
  await page.getByRole("option", { name: /^Connection 2/ }).click();
  // Kept, and shown folded until opened.
  const kept = page.getByRole("button", { name: "TLS certificate (optional)" });
  await expect(kept).toHaveText(/Certificate added/);
  await kept.click();
  await expect(page.getByRole("textbox", { name: "TLS certificate (optional)" })).toHaveValue(/BEGIN CERTIFICATE/);
});
