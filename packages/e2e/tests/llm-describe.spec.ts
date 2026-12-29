import { expect, test, type Page } from "@playwright/test";
import { API, FAKE_LLM, connectFakeLlm, fakeLlmCalls, imageByPath, resetLlm, viewerUrl } from "./helpers";

// Generate Manual's prompt assistant against the fake LLM server
// (servers/fake_llm_server.py): Write gives "garden, smile" and a
// refinement of it adds rain; an edit with "outdoors" adds snow and lake
// (the first draft) or scenery (the others), refined with "instead" it is
// frost alone; one with "frozen" adds snow and lake but the clash check
// drops lake and garden. Nothing is queued.

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

const parts = (page: Page) => ({
  prompt: page.getByLabel("Prompt", { exact: true }),
  message: page.getByRole("textbox", { name: /^(Describe|Refine the suggestion)/ }),
  send: page.getByRole("button", { name: "Send", exact: true }),
  open: page.getByRole("group", { name: "Suggestion" }),
  writeNew: page.getByRole("button", { name: "Write new" }),
  editMode: page.getByRole("button", { name: "Edit prompt" }),
});

test("The prompt assistant writes, takes parts of what it wrote and refines it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/generate");
  const { prompt, message, send, open, writeNew, editMode } = parts(page);

  // An empty prompt has nothing to edit.
  await expect(prompt).toHaveValue("");
  await expect(writeNew).toHaveAttribute("aria-pressed", "true");
  await expect(editMode).toBeDisabled();
  await message.fill("A smiling person in a garden");
  await send.click();
  await expect(open.getByText("Garden scene")).toBeVisible({ timeout: 30_000 });
  await expect(message).toHaveValue("");
  // One tag off: the refinement starts from the other.
  await open.getByRole("button", { name: "smile" }).click();
  await message.fill("make it rain");
  await send.click();
  await expect(open.getByText("Rainy scene")).toBeVisible({ timeout: 30_000 });
  await expect(open.getByRole("button", { name: "smile" })).toHaveCount(0);
  await open.getByRole("button", { name: "Use prompt" }).click();
  await expect(prompt).toHaveValue("garden, rain");
  await expect(open).toHaveCount(0);
  await expect(editMode).toHaveAttribute("aria-pressed", "true");

  // Three drafts as options; Add puts one after the prompt, without the
  // tag already there.
  await writeNew.click();
  await message.fill("A smiling person in a garden");
  await message.press("Shift+Enter");
  await expect(open.getByRole("button", { name: "Option 3" })).toBeVisible({ timeout: 30_000 });
  await open.getByRole("button", { name: "Option 2" }).click();
  await open.getByRole("button", { name: "Add", exact: true }).click();
  await expect(prompt).toHaveValue("garden, rain, smile");
});

test("The prompt assistant's edits: parts, refining, a prefix set meanwhile, a clash and Stop", async ({ page, request }) => {
  test.setTimeout(90_000);
  const preset = await (await request.post(`${API}/generate/presets`, { data: { name: "Assistant prefix", kind: "positive", text: "soft focus" } })).json();
  await page.goto("/generate");
  const { prompt, message, send, open, editMode } = parts(page);
  await prompt.fill("garden, smile");
  await editMode.click();

  // A prefix set while the model writes doesn't touch the edit.
  await request.post(`${FAKE_LLM}/fake/mode`, { data: { delay: 2 } });
  await message.fill("Make it outdoors");
  await send.click();
  await expect(page.getByText("Thinking…")).toBeVisible();
  await page.getByRole("button", { name: "Prefix preset", exact: true }).click();
  await page.getByRole("option", { name: /Assistant prefix/ }).click();
  await expect(open.getByRole("button", { name: "+ snow" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Prefix preset", exact: true })).toContainText("Assistant prefix");
  await request.delete(`${API}/generate/presets/${encodeURIComponent(preset._id)}`);
  await request.post(`${FAKE_LLM}/fake/reset`);
  await message.fill("frost instead");
  await send.click();
  await expect(open.getByRole("button", { name: "+ frost" })).toBeVisible({ timeout: 30_000 });
  await expect(open.getByRole("button", { name: "+ snow" })).toHaveCount(0);
  await open.getByRole("button", { name: "Dismiss" }).click();
  await expect(prompt).toHaveValue("garden, smile");

  await message.fill("Make it outdoors");
  await send.click();
  await open.getByRole("button", { name: "+ lake" }).click({ timeout: 30_000 });
  await expect(open.getByRole("button", { name: "+ lake" })).toHaveAttribute("aria-pressed", "false");
  await open.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(prompt).toHaveValue("garden, smile, snow");

  // The clash check reads the edited prompt back: the lake it adds and the
  // garden already there contradict the snow, so both go.
  await prompt.fill("garden, smile");
  await message.fill("A frozen lake");
  await send.click();
  await expect(open.getByRole("button", { name: "+ snow" })).toBeVisible({ timeout: 30_000 });
  await expect(open.getByRole("button", { name: "garden" })).toBeVisible();
  await expect(open.getByRole("button", { name: "+ lake" })).toHaveCount(0);
  expect(await fakeLlmCalls(request)).toContain("read_back");
  await open.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(prompt).toHaveValue("smile, snow");
  await expect(page.getByRole("status").filter({ hasText: "Removed" })).toContainText("garden");

  await request.post(`${FAKE_LLM}/fake/mode`, { data: { delay: 20 } });
  await message.fill("Remove the smile");
  await send.click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send).toBeEnabled();
  await expect(message).toHaveValue("Remove the smile");
  await expect(open).toHaveCount(0);
});

test("The prompt assistant folds to a line that shows what waits, and keeps everything", async ({ page, request }) => {
  await page.goto("/generate");
  const { prompt, message, send, open, editMode } = parts(page);
  await prompt.fill("garden, smile");
  await editMode.click();
  await request.post(`${FAKE_LLM}/fake/mode`, { data: { delay: 2 } });
  await message.fill("Make it outdoors");
  await send.click();
  await page.getByRole("button", { name: "Hide the prompt assistant" }).click();
  const line = page.getByRole("button", { name: /^Show the prompt assistant/ });
  await expect(line).toContainText("Working");
  await expect(line).toContainText("2 changes", { timeout: 30_000 });
  await expect(line).toHaveAccessibleName("Show the prompt assistant: 2 changes");
  await line.click();
  await message.fill("half a thought");
  await page.getByRole("button", { name: "Hide the prompt assistant" }).click();

  await page.getByRole("link", { name: "Tags", exact: true }).first().click();
  await expect(page).toHaveURL(/\/tags/);
  await page.goBack();
  await expect(line).toContainText("half a thought");
  await line.click();
  await expect(message).toBeFocused();
  await expect(message).toHaveValue("half a thought");
  await expect(open.getByRole("button", { name: "+ snow" })).toBeVisible();
});

test("The prompt assistant fits its card, with the model switch in it", async ({ page, request }) => {
  const image = (await imageByPath(request, "weighted/weighted.png"))._id;
  // An image attached: the fullest the row gets.
  await page.goto(viewerUrl(image));
  await page.getByRole("button", { name: "Use as reference" }).click();
  for (const [width, height] of [[1280, 800], [1024, 800], [390, 844], [360, 780]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("img", { name: "Attached image" })).toBeVisible();
    const { message } = parts(page);
    await expect(message).toBeVisible();
    const model = page.getByRole("button", { name: /^Model: / });
    await expect(model).toBeVisible();
    // Its provider beside it, but for a phone's width, where the model's menu has them.
    const provider = page.getByRole("button", { name: /^Provider: / });
    if (width === 1280) await expect(provider).toBeVisible();
    if (width < 400) await expect(provider).toBeHidden();
    // The model and Send on the mode's row, all inside the card and none over another. Read
    // in one frame, once the page has settled at the new width.
    const card = message.locator("xpath=ancestor::div[2]");
    await expect(async () => {
      const wrong = await card.evaluate((el) => {
        const at = (name: string) => el.querySelector(`[aria-label="${name}"], [aria-label^="${name}: "]`)!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const all = ["Prompt assistant", "Remove attached image", "Drafts", "Provider", "Model", "Send"].map((name) => ({ name, r: at(name) }))
          .filter(({ r }) => r.width > 0);
        const middle = (r: DOMRect) => r.top + r.height / 2;
        return [
          ...all.slice(3).filter(({ r }) => Math.abs(middle(all[0].r) - middle(r)) > 4).map(({ name }) => `${name} on another row`),
          ...all.filter(({ r }) => r.left < box.left || r.right > box.right).map(({ name }) => `${name} outside`),
          ...all.flatMap((a, i) => all.slice(i + 1)
            .filter((b) => a.r.right > b.r.left + 1 && b.r.right > a.r.left + 1 && a.r.bottom > b.r.top + 1 && b.r.bottom > a.r.top + 1)
            .map((b) => `${a.name} over ${b.name}`)),
        ];
      });
      expect(wrong).toEqual([]);
    }).toPass({ timeout: 5_000 });
  }
  await page.getByRole("button", { name: /^Model: / }).click();
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");

  // At its narrowest the modes are bare icons, named on hover; with room for
  // the words, no tip repeats them.
  const { editMode, writeNew, prompt } = parts(page);
  const tip = page.getByRole("tooltip");
  await page.setViewportSize({ width: 1920, height: 1000 });
  await writeNew.hover();
  await page.waitForTimeout(500);
  await expect(tip).toHaveCount(0);
  await page.setViewportSize({ width: 300, height: 780 });
  await expect(writeNew.getByText("Write")).toBeHidden();
  await writeNew.hover();
  await expect(tip).toHaveText("Write new");
  await prompt.fill("");
  await editMode.locator("xpath=..").hover();
  await expect(tip).toHaveText("The prompt is empty");
});

test("The prompt assistant weighs a tag that comes out too weak", async ({ page }) => {
  await page.goto("/generate");
  const { prompt, message, send, open, editMode } = parts(page);
  await prompt.fill("garden, fog");
  await editMode.click();
  await message.fill("The fog is barely there");
  await send.click();
  await expect(open.getByRole("button", { name: "fog 1.0 → 1.1", exact: true })).toBeVisible({ timeout: 30_000 });
  await open.getByRole("button", { name: "Apply" }).click();
  await expect(prompt).toHaveValue("garden, (fog:1.1)");
});

test("Another model picked is checked in the background: the picker stays usable, and a busy one says so", async ({ page }) => {
  const connection = async (r: { model: string }) => ({
    ...(await (await page.request.get(`${API}/llm/connection`)).json()), in_use_model: r.model,
  });
  let model = "fake-vision";
  let answer = () => {};
  await page.route(`**${API}/llm/models`, (route) => route.fulfill({ json: { models: ["fake-vision", "crowded"] } }));
  await page.route(`**${API}/llm/connection/active`, async (route) => {
    model = route.request().postDataJSON().model || "fake-vision";
    await route.fulfill({ json: await connection({ model }) });
  });
  await page.route(`**${API}/llm/status*`, async (route) => {
    if (model === "fake-vision") return route.fulfill({ json: { configured: true, ok: true, model, vision: true } });
    await new Promise<void>((done) => { answer = done; });
    await route.fulfill({ json: { configured: true, ok: false, error: "The model is overloaded right now: try again in a moment" } });
  });
  await page.goto("/generate");
  const { message, send } = parts(page);
  const picker = page.getByRole("button", { name: /^Model/ });
  await message.fill("A smiling person in a garden");
  await expect(send).toBeEnabled();
  const pick = async (name: string) => {
    await picker.click();
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  };
  await pick("crowded");
  await expect(page.getByRole("status").filter({ hasText: "Checking the model…" })).toHaveCount(1);
  await expect(send).toBeDisabled();
  await expect(picker).toBeEnabled();
  // No need to wait for it: back to the one that answers.
  await pick("fake-vision");
  await expect(send).toBeEnabled();
  answer();
  await pick("crowded");
  await expect(send).toBeDisabled();
  await expect.poll(() => { answer(); return page.getByRole("alert").filter({ hasText: "overloaded" }).count(); }).toBe(1);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
