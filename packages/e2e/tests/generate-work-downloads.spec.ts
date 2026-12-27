import { expect, test, type Page } from "@playwright/test";
import { API, COMFY_PORT, FAKE_COMFY_RUN } from "./helpers";

// Models picked on the fake CivitAI that the fake ComfyUI downloads. Runs
// after generate-run.spec.ts, which gets the built-in workflow ready.
const COMFY = `http://127.0.0.1:${COMFY_PORT}`;
const queue = (page: Page) => page.getByRole("button", { name: /^Queue \d+ image/ });

/** The Ink Wash LoRA picked on CivitAI, switched on. */
async function pickLora(page: Page) {
  await page.goto("/models/civitai/4");
  await page.getByRole("button", { name: /^Use in Generate/ }).click();
  await expect(page).toHaveURL(/\/generate/);
  // For another base model than the checkpoint's, so it starts off.
  await page.getByRole("switch", { name: "Use Ink Wash v1" }).click();
  await expect(queue(page)).toContainText("after a 50.0 MB download");
}

test.beforeEach(async ({ request }) => {
  await request.put(`${API}/civitai`, { data: { enabled: true } });
  await request.post(`${API}/sensitivity`, { data: { max_level: "general" } });
  await request.post(`${COMFY}/fake/forget`);
  await request.post(`${COMFY}/fake/run?seconds=4`);
});
test.afterEach(async ({ request }) => {
  // Its images too, or the next test's settings reach them.
  await expect.poll(async () => (await (await request.get(`${API}/generate/status`)).json()).active.length, { timeout: 20_000 }).toBe(0);
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  await request.post(`${COMFY}/fake/fail?count=0`);
  await request.put(`${API}/civitai/workflow`, { data: { graph: null } });
  await request.post(`${COMFY}/fake/forget`);
  for (const file of ["401", "Soft_ink_two", "Linked_ink"]) {
    await request.put(`${API}/generate/comfyui/names`, { data: { kind: "lora", name: `civitai_401_${file}.safetensors`, label: null } });
  }
  await request.put(`${API}/civitai/key`, { data: { key: "" } });
  await request.post(`${API}/generate/comfyui/refresh`);
  await request.post(`${API}/sensitivity`, { data: { max_level: null } });
  await request.put(`${API}/civitai`, { data: { enabled: false } });
});

test("Queue asks before a missing model is downloaded, then says how far it is", async ({ page, request }) => {
  await pickLora(page);
  await queue(page).click();
  const ask = page.getByRole("dialog", { name: "Download 1 model, 50.0 MB" });
  const name = ask.getByRole("textbox", { name: "Save Ink Wash v1 as" });
  await expect(name).toHaveValue("Ink Wash v1");
  // Nothing goes until it is agreed to, or without a name.
  await name.fill("");
  await expect(ask.getByRole("button", { name: /^Download and queue/ })).toBeDisabled();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await queue(page).click();
  await name.fill("Harbour ink");
  await name.press("Enter");
  await expect(ask).toHaveCount(0);
  const output = page.getByRole("complementary", { name: "Output" });
  const bar = output.getByRole("progressbar", { name: "Downloading Harbour ink" });
  await expect(bar).toBeVisible();
  await expect(output.getByText(/^\d+ of 50 MB$/).first()).toBeVisible();
  await expect(output.getByText("Waiting", { exact: true })).toHaveCount(4);
  // Then its images, and the LoRA is installed under the name given.
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  await expect(bar).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("switch", { name: "Use Harbour ink" })).toBeChecked();
  await expect(page.getByText("Not installed, 50.0 MB")).toHaveCount(0);
  await expect(queue(page)).not.toContainText("download");
});

test("a model is downloaded from its page alone, and says there how far it is", async ({ page, request }) => {
  await page.goto("/models/civitai/4");
  const download = page.getByRole("button", { name: /^Download 50\.0 MB/ });
  const ask = page.getByRole("dialog", { name: "Download 1 model, 50.0 MB" });
  const bar = page.getByRole("progressbar", { name: "Downloading Soft ink two" });
  const start = async () => {
    await download.click();
    await ask.getByRole("textbox").fill("Soft ink two");
    await ask.getByRole("button", { name: "Download", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await expect(bar).toBeVisible();
  };
  await start();
  // Changed one's mind.
  await page.getByRole("button", { name: "Cancel download" }).click();
  await expect(bar).toHaveCount(0);
  await expect(download).toBeVisible();
  await expect.poll(async () => (await (await request.get(`${API}/generate/downloads`)).json()).length).toBe(0);
  await start();
  await expect(page.getByRole("complementary", { name: "Details" }).getByText(/^\d+ of 50 MB$/)).toBeVisible({ timeout: 10_000 });
  // Still told after a look elsewhere; then it is installed, with no batch made.
  await page.reload();
  await expect(bar).toBeVisible();
  await expect(page.getByRole("tab", { name: "v1 Installed" })).toBeVisible({ timeout: 15_000 });
  await expect(download).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use in Generate" })).toBeVisible();
});

test("a ComfyUI without a checkpoint asks before the test run too", async ({ page }) => {
  await page.route("**/api/v1/generate/comfyui/models", async (route) => {
    const said = await (await route.fetch()).json();
    await route.fulfill({ json: { ...said, checkpoints: [] } });
  });
  await page.route("**/api/v1/generate/comfyui/refresh", async (route) => {
    const said = await (await route.fetch()).json();
    await route.fulfill({ json: { ...said, checkpoints: [] } });
  });
  await page.route("**/api/v1/generate/generators", async (route) => {
    const said = (await (await route.fetch()).json()) as { _id: string }[];
    await route.fulfill({ json: said.map((g) => (g._id === "builtin" ? { ...g, ready: false, test: null } : g)) });
  });
  let sent: unknown;
  await page.route("**/api/v1/generate/generators/builtin/test", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { batch_id: 0 } });
  });
  await page.goto("/models/civitai/1");
  await page.getByRole("button", { name: /^Use in Generate/ }).click();
  await page.getByRole("button", { name: "Test run", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Download 1 model, 50.0 MB" });
  await ask.getByRole("textbox").fill("Lamp");
  await ask.getByRole("button", { name: "Download and run the test" }).click();
  await expect(ask).toHaveCount(0);
  expect(sent).toMatchObject({ checkpoint: expect.stringMatching(/^civitai_/), downloads: [{ kind: "checkpoint", save_as: "Lamp" }] });
});

test("a download that fails says why on the batch, and a retry asks for it again", async ({ page, request }) => {
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  await request.post(`${COMFY}/fake/fail?count=1`);
  await pickLora(page);
  await queue(page).click();
  await page.getByRole("button", { name: /^Download and queue/ }).click();
  const output = page.getByRole("complementary", { name: "Output" });
  await expect(output.getByText("No CivitAI API key").first()).toBeVisible({ timeout: 15_000 });
  await output.getByRole("link", { name: "Batch page" }).first().click();
  await page.getByRole("button", { name: /^Retry failed/ }).click();
  await expect(page.getByText("No CivitAI API key")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Queue again" })).toBeVisible();
  await expect.poll(async () => (await (await request.get(`${API}/generate/comfyui/models`)).json()).loras, { timeout: 15_000 }).toContain("civitai_401_401.safetensors");
});

test("the user's own download workflow saves the file under the name given", async ({ page, request }) => {
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  await page.goto("/settings?section=civitai");
  const row = page.getByLabel("Download workflow file");
  const file = (graph: unknown) => ({ name: "fetch.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(graph)) });
  await row.setInputFiles(file({ "1": { class_type: "FetchModel", inputs: { file: "x" } } }));
  await expect(page.getByText(/Nothing in it says which model/)).toBeVisible();
  await row.setInputFiles(file({ "1": { class_type: "FetchModel", inputs: { id: "{version_id}", file: "{file_name}" } } }));
  await expect(page.getByText("fetch.json")).toBeVisible();
  await pickLora(page);
  await queue(page).click();
  const name = page.getByRole("textbox", { name: "Save Ink Wash v1 as" });
  await name.fill("Soft ink, two");
  await name.press("Enter");
  // The draft follows the file to its name.
  await expect(page.getByRole("switch", { name: "Use Soft ink, two" })).toBeChecked();
  await expect.poll(async () => (await (await request.get(`${API}/generate/comfyui/models`)).json()).loras, { timeout: 15_000 }).toContain("civitai_401_Soft_ink_two.safetensors");
  await page.goto("/settings?section=civitai");
  await page.getByRole("button", { name: "Use built-in" }).click();
  await expect(page.getByText("Built-in", { exact: true })).toBeVisible();
});

test("the API key gets the file's link, and stays in Moiré", async ({ page, request }) => {
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  await request.put(`${API}/civitai/workflow`, { data: { name: "link.json", graph: { "1": { class_type: "FetchModel", inputs: { link: "{link}", file: "{file_name}" } } } } });
  await pickLora(page);
  await queue(page).click();
  await page.getByRole("textbox", { name: "Save Ink Wash v1 as" }).fill("Linked ink");
  await page.getByRole("button", { name: /^Download and queue/ }).click();
  const output = page.getByRole("complementary", { name: "Output" });
  await expect(output.getByText(/wants an API key for this model/).first()).toBeVisible({ timeout: 15_000 });

  await page.goto("/settings?section=comfyui#civitai");
  const key = page.getByLabel("CivitAI API key");
  await key.fill("lamp-key");
  await key.press("Enter");
  await expect(key).toHaveValue("");
  await expect(key).toHaveAttribute("placeholder", "Saved");
  expect(await (await request.get(`${API}/civitai`)).text()).not.toContain("lamp-key");
  await page.goto("/generate");
  await page.getByRole("complementary", { name: "Output" }).getByRole("link", { name: "Batch page" }).first().click();
  await page.getByRole("button", { name: /^Retry failed/ }).click();
  await expect.poll(async () => (await (await request.get(`${API}/generate/comfyui/models`)).json()).loras, { timeout: 15_000 }).toContain("civitai_401_Linked_ink.safetensors");

  await page.goto("/settings?section=comfyui#civitai");
  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  await expect(key).toHaveAttribute("placeholder", "Not set");
});

test("with a rename workflow, renaming a model renames its file", async ({ page, request }) => {
  await request.post(`${COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
  const heading = (name: string) => page.getByRole("heading", { name, level: 1 });
  const rename = async (to: string) => {
    await page.getByRole("button", { name: "Rename model" }).click();
    await page.getByRole("textbox", { name: "Model name" }).fill(to);
    await page.getByRole("textbox", { name: "Model name" }).press("Enter");
  };
  const loras = async () => (await (await request.get(`${API}/generate/comfyui/models`)).json()).loras;
  try {
    await page.goto("/settings?section=comfyui");
    const graph = { "1": { class_type: "RenameModel", inputs: { old: "{old_name}", new: "{new_name}", folder: "{folder}" } } };
    await page.getByLabel("Rename workflow file").setInputFiles({ name: "rename.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(graph)) });
    await expect(page.getByText("rename.json")).toBeVisible();

    // One that fails keeps the file, says why, and can be tried again.
    await request.post(`${COMFY}/fake/fail?count=1`);
    await page.goto("/models/loras/ink_wash");
    await rename("Harbour brush");
    await expect(heading("Harbour brush")).toBeVisible();
    await expect(page.getByRole("alert").getByText(/^Its file wasn't renamed: /)).toBeVisible({ timeout: 15_000 });
    expect(await loras()).toContain("ink_wash.safetensors");
    await page.getByRole("button", { name: "Try again" }).click();
    // The page goes along to its new address.
    await expect(page).toHaveURL(/\/models\/loras\/Harbour_brush$/, { timeout: 15_000 });
    await expect(heading("Harbour brush")).toBeVisible();
    await expect(page.getByText("Not installed")).toHaveCount(0);
    expect(await loras()).toContain("Harbour_brush.safetensors");
  } finally {
    // Back as the other tests know it.
    await request.put(`${API}/generate/comfyui/names`, { data: { kind: "lora", name: "Harbour_brush", label: "ink_wash" } });
    await expect.poll(loras, { timeout: 15_000 }).toContain("ink_wash.safetensors");
    await request.put(`${API}/generate/comfyui/names`, { data: { kind: "lora", name: "ink_wash", label: null } });
    await request.put(`${API}/generate/comfyui/rename-workflow`, { data: { graph: null } });
  }
});
