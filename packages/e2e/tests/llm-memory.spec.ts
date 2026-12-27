import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, connectFakeLlm, resetLlm, sandbox, SANDBOX_DIR } from "./helpers";

// Settings > LLM > Memory: what the user saved, and where it may go. The
// memory starts untouched (the sandbox's DB is new) and is put back after.
const MEMORY = `${API}/llm/memory`;

test.afterEach(async ({ request }) => {
  await request.delete(MEMORY);
  await request.put(`${MEMORY}/settings`, {
    data: { paused: false, text_local: true, text_hosted: false, pixels_local: true, pixels_hosted: false },
  });
  await resetLlm(request);
});

const toggle = (page: Page, name: string) => page.getByRole("switch", { name, exact: true });
const saved = (page: Page) => page.getByRole("list", { name: "Saved memories" });
const addNote = (page: Page) => page.getByRole("button", { name: "Add a note" });
const withheld = async (request: APIRequestContext) =>
  (await (await request.post(`${MEMORY}/preview`, { data: {} })).json()).withheld as string | null;

async function pick(page: Page, picker: string, option: string) {
  await page.getByRole("button", { name: picker, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

// First: it reads the sharing defaults before anything has written them.
test("Memory sharing starts off for hosted providers, and each switch and Pause are kept", async ({ page, request }) => {
  await connectFakeLlm(request);
  await page.goto("/settings?section=llm#llm-memory");
  await expect(page.getByRole("heading", { name: "Memory", exact: true })).toBeInViewport();

  const all = ["Notes: Your server", "Notes: Hosted", "Images: Your server", "Images: Hosted"];
  const shows = async (on: boolean[]) => {
    for (const [i, name] of all.entries()) await expect(toggle(page, name)).toHaveAttribute("aria-checked", String(on[i]));
  };
  await expect(toggle(page, "Pause memory")).toHaveAttribute("aria-checked", "false");
  await shows([true, false, true, false]);
  await expect(page.getByRole("group", { name: "What memory may send" }).getByText("In use")).toBeVisible();

  // Each on its own: hosted notes on and local notes off leave the images be.
  await toggle(page, "Notes: Hosted").click();
  await shows([true, true, true, false]);
  await toggle(page, "Notes: Your server").click();
  await shows([false, true, true, false]);
  await expect.poll(() => withheld(request)).toBe("sharing_off");
  await toggle(page, "Images: Hosted").click();
  await shows([false, true, true, true]);
  await toggle(page, "Images: Your server").click();
  await shows([false, true, false, true]);
  await page.reload();
  await shows([false, true, false, true]);

  await toggle(page, "Pause memory").click();
  await expect(toggle(page, "Pause memory")).toHaveAttribute("aria-checked", "true");
  // Images attached by hand still go: only what memory adds stops.
  for (const [i, name] of all.entries()) await (i < 2 ? expect(toggle(page, name)).toBeDisabled() : expect(toggle(page, name)).toBeEnabled());
  await expect.poll(() => withheld(request)).toBe("paused");
  await page.reload();
  await expect(toggle(page, "Pause memory")).toHaveAttribute("aria-checked", "true");
  await shows([false, true, false, true]);
  // Paused, Settings can still add a note.
  await addNote(page).click();
  await page.getByRole("textbox", { name: "Note", exact: true }).fill("Written while paused");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saved(page).getByText("Written while paused")).toBeVisible();
});

test("notes are added with a scope and aspect, edited, forgotten and cleared", async ({ page }) => {
  await page.goto("/settings?section=llm#llm-memory");
  await expect(addNote(page)).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
  await page.getByLabel("About saved notes").hover();
  await expect(page.getByRole("tooltip")).toContainText("Remember this:");
  await addNote(page).click();
  const note = page.getByRole("textbox", { name: "Note", exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await note.fill("Keep the grain and the empty space");
  await pick(page, "Use for", "A style");
  await expect(save).toBeDisabled();
  await page.getByLabel("Style", { exact: true }).fill("Film_Noir");
  await pick(page, "What it is about", "Texture");
  await save.click();
  await expect(note).toHaveCount(0);

  await addNote(page).click();
  await note.fill("Leave room around the subject");
  await save.click();
  const items = saved(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  const grain = items.filter({ hasText: "grain" });
  await expect(grain).toContainText("Style: film noir");
  await expect(grain.getByText("texture", { exact: true })).toBeVisible();
  await expect(grain).toContainText("Added here");
  await expect(items.filter({ hasText: "Leave room" })).toContainText("Every chat");

  await page.reload();
  await expect(items).toHaveCount(2);
  await expect(grain).toContainText("Style: film noir");

  // The row is found by its place from here: editing swaps its text for a box.
  const first = items.first();
  await expect(first).toContainText("Leave room");
  await first.getByRole("button", { name: "Edit" }).click();
  await first.getByRole("button", { name: "Use for" }).click();
  await page.getByRole("option", { name: "A checkpoint", exact: true }).click();
  await expect(first.getByRole("button", { name: "Save" })).toBeDisabled();
  await first.getByLabel("Checkpoint", { exact: true }).fill("SDXL/e2e_model.safetensors");
  await first.getByRole("textbox", { name: "Note", exact: true }).fill("Leave wide room around the subject");
  await first.getByRole("button", { name: "Save" }).click();
  const wide = items.filter({ hasText: "wide room" });
  await expect(wide).toContainText("Checkpoint: e2e_model");
  await expect(wide).toContainText("edited");
  await page.reload();
  await expect(wide).toContainText("edited");

  // Forget asks first; Cancel keeps it.
  await wide.getByRole("button", { name: "Forget" }).click();
  const one = page.getByRole("dialog", { name: "Forget this?" });
  await one.getByRole("button", { name: "Cancel" }).click();
  await expect(items).toHaveCount(2);
  await wide.getByRole("button", { name: "Forget" }).click();
  await one.getByRole("button", { name: "Forget" }).click();
  await expect(items).toHaveCount(1);
  await page.reload();
  await expect(items).toHaveCount(1);

  await page.getByRole("button", { name: "Forget all" }).click();
  await page.getByRole("dialog", { name: "Forget everything?" }).getByRole("button", { name: "Forget all" }).click();
  await expect(addNote(page)).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
  await page.reload();
  await expect(addNote(page)).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
});

test("an edit of a note that changed elsewhere is refused, not written over it", async ({ page, request }) => {
  const made = await (await request.post(MEMORY, { data: { text: "Soft light" } })).json();
  await page.goto("/settings?section=llm#llm-memory");
  const row = saved(page).getByRole("listitem").first();
  await row.getByRole("button", { name: "Edit" }).click();
  await row.getByRole("textbox", { name: "Note", exact: true }).fill("Softer light");
  await expect(await request.patch(`${MEMORY}/${made.id}`, { data: { text: "Hard light", revision: made.revision } })).toBeOK();
  // Any write here reads the list again, under the open edit.
  await toggle(page, "Pause memory").click();
  await expect(toggle(page, "Pause memory")).toHaveAttribute("aria-checked", "true");
  const conflict = page.waitForResponse((r) => r.url().endsWith(`/${made.id}`) && r.request().method() === "PATCH");
  await row.getByRole("button", { name: "Save" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(page.getByText(/This memory changed since you opened it/)).toBeVisible();
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toContainText("Hard light");
});

test("Memory lands below the header and fits a small phone", async ({ page, request }) => {
  await connectFakeLlm(request);
  await request.post(MEMORY, { data: { text: `long_${"x".repeat(200)}`, scope: "style", scope_key: "y".repeat(100), facet: "proportions" } });
  await page.setViewportSize({ width: 360, height: 660 });
  await page.goto("/settings?section=llm#llm-memory");
  const fits = async () => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const c of await page.getByRole("switch").or(saved(page).getByRole("button")).all()) {
      const box = (await c.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
  };
  await expect(saved(page)).toBeVisible();
  const heading = page.getByRole("heading", { name: "Memory", exact: true });
  await expect.poll(async () => Math.abs(((await heading.boundingBox())?.y ?? -1) - 88)).toBeLessThan(24);
  const scope = saved(page).getByText(/^Style:/);
  await expect.poll(() => scope.evaluate((e) => e.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
  await fits();
  await saved(page).getByRole("button", { name: "Edit" }).click();
  await fits();
  await saved(page).getByRole("button", { name: "Cancel" }).click();
  await addNote(page).click();
  await pick(page, "Use for", "A style");
  await fits();
});

for (const state of ["visible", "hidden", "missing"] as const) {
  test(`a ${state} visual example can be edited and forgotten`, async ({ page, request }) => {
    const dir = mkdtempSync(path.join(SANDBOX_DIR, "memory-example-"));
    const file = path.join(dir, "example.png");
    const original = readFileSync(path.join(sandbox().dir, "filler", "filler_000.png"));
    let libraryUrl: string | undefined;
    try {
      writeFileSync(file, original);
      const library = await request.post(`${API}/libraries`, { data: { path: dir, name: "Memory example" } });
      await expect(library).toBeOK();
      const { _id: libraryId } = await library.json();
      libraryUrl = `${API}/libraries/${encodeURIComponent(libraryId)}`;
      const imageId = `${libraryId}:example.png`;
      const imageUrl = `${API}/images/${encodeURIComponent(imageId)}`;
      await expect.poll(async () => (await request.get(imageUrl)).status(), { timeout: 30_000 }).toBe(200);

      const created = await request.post(`${MEMORY}/example`, {
        data: { image_id: imageId, text: "Soft edges" },
      });
      await expect(created).toBeOK();
      const { id, source } = await created.json();
      expect(source).toEqual({ kind: "image", image: imageId });
      const readExample = async () => {
        const response = await request.get(MEMORY);
        await expect(response).toBeOK();
        return (await response.json()).items.find((item: { id: string }) => item.id === id);
      };
      const { image: { thumb_url: thumbnail } } = await readExample();
      expect(thumbnail).toBeTruthy();
      if (state === "hidden") {
        await expect(await request.post(`${imageUrl}/quarantine`, { data: { quarantined: true } })).toBeOK();
      }
      if (state === "missing") {
        await expect(await request.post(`${imageUrl}/purge`, { data: { confirm: true } })).toBeOK();
        expect((await request.get(imageUrl)).status()).toBe(404);
        expect(existsSync(file)).toBe(false);
      }

      const thumbnailRequests: string[] = [];
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === new URL(thumbnail, req.url()).pathname) thumbnailRequests.push(req.url());
      });
      const row = saved(page).getByRole("listitem", { name: "Example" });
      const checkImage = async () => {
        const stored = await readExample();
        expect(stored.image_id).toBe(imageId);
        if (state === "visible") {
          expect(stored.image).toEqual({ state: "ok", thumb_url: thumbnail });
          const img = row.locator("img");
          await expect(img).toHaveAttribute("src", thumbnail);
          await expect.poll(() => img.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
        } else {
          expect(stored.image).toEqual({ state });
          await expect(row.getByLabel(state === "hidden" ? "Image hidden" : "Image gone")).toBeVisible();
          await expect(row.locator("img")).toHaveCount(0);
          expect(thumbnailRequests).toEqual([]);
        }
        return stored;
      };

      await page.goto("/settings?section=llm#llm-memory");
      await expect(row).toContainText("Soft edges");
      await checkImage();
      await row.getByRole("button", { name: "Edit" }).click();
      await row.getByRole("textbox", { name: "Why this image" }).fill("Soft edges around the subject");
      await row.getByRole("button", { name: "What it is about", exact: true }).click();
      await page.getByRole("option", { name: "Texture", exact: true }).click();
      await row.getByRole("button", { name: "Save" }).click();
      await expect(row).toContainText("edited");
      await page.reload();
      await expect(row).toContainText("Soft edges around the subject");
      await expect(row.getByText("texture", { exact: true })).toBeVisible();
      expect(await checkImage()).toMatchObject({ kind: "example", revision: 2, facet: "texture" });

      await row.getByRole("button", { name: "Forget" }).click();
      await page.getByRole("dialog", { name: "Forget this?" }).getByRole("button", { name: "Forget" }).click();
      await expect(addNote(page)).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
      await page.reload();
      await expect(addNote(page)).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
      expect(await readExample()).toBeUndefined();

      if (state === "hidden") {
        expect(thumbnailRequests).toEqual([]);
        await expect(await request.post(`${imageUrl}/quarantine`, { data: { quarantined: false } })).toBeOK();
      }
      if (state !== "missing") {
        await expect(await request.get(imageUrl)).toBeOK();
        await expect(await request.get(thumbnail)).toBeOK();
        expect(readFileSync(file)).toEqual(original);
      }
    } finally {
      if (libraryUrl) await expect(await request.delete(libraryUrl)).toBeOK();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const phone of [false, true]) {
  test(`Chat memory sharing, retry and Undo on ${phone ? "phone" : "desktop"}`, async ({ page, request }) => {
    test.setTimeout(90_000);
    if (phone) await page.setViewportSize({ width: 360, height: 660 });
    await connectFakeLlm(request);
    await page.goto("/generate?mode=conversation");
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const send = page.getByRole("button", { name: "Send", exact: true });
    await message.fill("Remember this: leave ample empty space");
    await send.click();
    await expect(page.getByText("This stays after deleting the thread.", { exact: false })).toBeVisible();

    await message.fill("A smiling person in a garden");
    await page.getByRole("button", { name: /Memory options/ }).click();
    await page.getByRole("menuitem", { name: "See what gets sent" }).click();
    const sent = page.getByRole("dialog", { name: "Sent with your message" });
    await expect(sent).toContainText("leave ample empty space");
    await page.keyboard.press("Escape");
    await expect(sent).toHaveCount(0);
    await send.click();
    await expect(page.getByText("Used memories (1)", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByText("Used memories (1)", { exact: true }).click();
    await page.getByRole("button", { name: "Retry without these memories" }).click();
    await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByText("Used memories (1)", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Memory options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Use private turn" }).click();
    await expect(page.getByRole("button", { name: "Memory options (private turn)" })).toBeVisible();
    // Said in the box, and turned off there.
    await expect(message).toHaveAttribute("placeholder", "Private message");
    await page.getByRole("button", { name: "Turn off private", exact: true }).click();
    await expect(page.getByRole("button", { name: "Memory options", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Memory options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Use private turn" }).click();
    await expect(page.getByRole("button", { name: "Turn off private", exact: true })).toBeVisible();
    await message.fill("Describe the current draft");
    await page.getByRole("button", { name: /Memory options/ }).click();
    await page.getByRole("menuitem", { name: "See what gets sent" }).click();
    await expect(sent).toContainText("None, this turn is private");
    await sent.getByRole("button", { name: "Close" }).click();
    await expect(sent).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await (await request.get(MEMORY)).json()).items.length).toBe(0);
  });
}

test("Editing an interrupted private turn preserves exclusions across reloads", async ({ page, request }) => {
  await connectFakeLlm(request);
  await page.goto("/generate?mode=conversation");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const memoryOptions = page.getByRole("button", { name: /Memory options/ });
  const asks = /\/llm\/(write|edit)$/;

  await message.fill("Remember this: leave ample empty space");
  await send.click();
  await expect(page.getByText("This stays after deleting the thread.", { exact: false })).toBeVisible();
  const { items: [{ id }] } = await (await request.get(MEMORY)).json();
  await message.fill("A smiling person in a garden");
  await send.click();
  await page.getByText("Used memories (1)", { exact: true }).click();
  await page.getByRole("button", { name: "Ignore for next turn" }).click();
  await memoryOptions.click();
  await page.getByRole("menuitem", { name: "Use private turn" }).click();

  await page.route(asks, () => { /* Leave the request in flight until reload. */ });
  await message.fill("Private synthetic draft");
  const original = page.waitForRequest(asks);
  await send.click();
  expect((await original).postDataJSON()).toMatchObject({ private: true, ignore_memories: [id] });
  await page.reload();
  await page.getByRole("group", { name: "Interrupted message" }).getByRole("button", { name: "Edit" }).click();
  await message.fill("Edited private synthetic draft");
  await page.reload();

  await expect(memoryOptions).toHaveAccessibleName("Memory options (private turn)");
  await expect(page.getByText("Skipping 1 memory on the next turn.")).toBeVisible();
  await expect(message).toHaveValue("Edited private synthetic draft");
  await page.unroute(asks);
  const resend = page.waitForRequest(asks);
  await send.click();
  expect((await resend).postDataJSON()).toMatchObject({ private: true, ignore_memories: [id], capture: false });
  await expect(memoryOptions).toHaveAccessibleName("Memory options", { timeout: 30_000 });

  await message.fill("Start a different draft");
  const next = page.waitForRequest(asks);
  await send.click();
  expect((await next).postDataJSON().conversation).not.toContain("Edited private synthetic draft");
});

test("repeating Remember this leaves the existing memory in place", async ({ page, request }) => {
  await connectFakeLlm(request);
  await page.goto("/generate?mode=conversation");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await message.fill("Remember this: use soft shadows");
  await send.click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  const { items: [saved] } = await (await request.get(MEMORY)).json();
  await message.fill("Remember this: use soft shadows");
  await send.click();
  await expect(page.getByText("Already in Memory.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  const { items } = await (await request.get(MEMORY)).json();
  expect(items.map((item: { id: string }) => item.id)).toEqual([saved.id]);
});
