import { expect, test, type Page } from "@playwright/test";
import { API, FAKE_LLM, connectFakeLlm, conversationImageFiles, drawnImage, fakeLlmImages, giveImage, imageByPath, resetLlm } from "./helpers";

// Images added to a message in Generate's Conversation: pasted, dropped or
// picked, from the library or not. Against the fake LLM, which keeps what it
// was shown. Two devices: llm-devices.spec.ts.

test.beforeEach(async ({ request, page }) => {
  await connectFakeLlm(request);
  await page.goto("/generate?mode=conversation");
});
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

const message = (page: Page) => page.getByLabel("Message", { exact: true });
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
const remove = (page: Page) => page.getByRole("button", { name: "Remove image" });
const history = (page: Page) => page.getByRole("region", { name: "Conversation history" });
const sent = (page: Page) => history(page).getByRole("img", { name: "Attached image", exact: true });
const shot = (page: Page, name: string) => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined;

async function pick(page: Page, name: string, buffer: Buffer, mimeType = "image/png") {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add images" }).click();
  await (await chooser).setFiles({ name, mimeType, buffer });
}

test("Several images are picked at once and go with one message", async ({ page, request }) => {
  const image = await drawnImage(page), other = await drawnImage(page, 640, 640);
  await message(page).fill("Something like these");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add images" }).click();
  await (await chooser).setFiles([{ name: "a.png", mimeType: "image/png", buffer: image }, { name: "b.png", mimeType: "image/png", buffer: other }]);
  await expect(page.getByRole("button", { name: "Remove image 2" })).toBeVisible();
  await send(page).click();
  await expect(sent(page)).toHaveCount(2);
  await expect.poll(async () => ((await (await request.get(`${FAKE_LLM}/fake/images`)).json()) as string[][]).some(x => x.length === 2)).toBe(true);
});

test("An image is added by paste, drop and the picker, shown and removable, and goes with its message", async ({ page, request }) => {
  test.setTimeout(90_000);
  const images = (await (await request.get(`${API}/images?limit=200`)).json()).items?.length;
  const image = await drawnImage(page);
  await message(page).fill("A smiling person in a garden");
  for (const how of ["paste", "drop"] as const) {
    // A file manager gives the file's path as words as well.
    await giveImage(page, how, image, how === "paste" ? { "text/plain": "/home/someone/picture.png" } : {});
    await expect(remove(page)).toBeVisible();
    await remove(page).click();
    await expect(remove(page)).toHaveCount(0);
  }
  // By what it holds, whatever it is called.
  await pick(page, "holiday.gif", image, "image/gif");
  await expect(remove(page)).toBeVisible();
  // Still there after a reload, with the words.
  await page.waitForTimeout(700);
  await page.reload();
  await expect(remove(page)).toBeVisible();
  await expect(message(page)).toHaveValue("A smiling person in a garden");
  await shot(page, "after-desktop-staged");
  await send(page).click();
  await expect(sent(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
  await shot(page, "after-desktop-sent");
  const shown = (await fakeLlmImages(request)).flat();
  expect(new Set(shown).size).toBe(1);
  expect(shown[0]).toMatch(/^data:image\/webp;base64,/);
  await expect(remove(page)).toHaveCount(0);

  // Asked again it goes again; taken back it is in the box again.
  await history(page).getByRole("button", { name: "Retry" }).last().click();
  await expect.poll(async () => (await fakeLlmImages(request)).flat().length).toBeGreaterThan(shown.length);
  await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Edit message" }).click();
  await expect(remove(page)).toBeVisible();
  await expect(sent(page)).toHaveCount(0);
  // Its turn gone, the server's copy is too; and it was never the library's.
  await expect.poll(conversationImageFiles).toEqual([]);
  expect((await (await request.get(`${API}/images?limit=200`)).json()).items?.length).toBe(images);
});

test("What can't be used says so and leaves the words alone; a model that can't see says so where the image is", async ({ page, request }) => {
  await message(page).fill("Half a thought");
  await pick(page, "notes.png", Buffer.from("not a picture"));
  await expect(page.getByText(/isn’t an image Moiré can read/)).toBeVisible();
  await expect(message(page)).toHaveValue("Half a thought");
  await giveImage(page, "drop", null, { "text/uri-list": "https://example.com/a.png", "text/html": '<img src="https://example.com/a.png">' });
  await expect(page.getByText(/only gave a link/)).toBeVisible();

  await request.post(`${FAKE_LLM}/fake/mode`, { data: { vision: false } });
  await request.get(`${API}/llm/status?fresh=true`);
  await page.waitForTimeout(700);
  await page.reload();
  await giveImage(page, "paste", await drawnImage(page));
  await expect(page.getByText(/This model can’t see images/)).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await shot(page, "after-desktop-no-vision");
  await remove(page).click();
  await expect(send(page)).toBeEnabled();
  await expect(page.getByText(/This model can’t see images/)).toHaveCount(0);
});

test("A library image dropped in is the library's own", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  await giveImage(page, "drop", await drawnImage(page), { "text/uri-list": new URL(`/image/${encodeURIComponent(_id)}`, page.url()).href });
  await expect(remove(page)).toBeVisible();
  await message(page).fill("A smiling person in a garden");
  const asked = page.waitForRequest(/\/llm\/write$/);
  await send(page).click();
  expect((await asked).postDataJSON()).toMatchObject({ attachments: [{ library: _id }] });
  await expect(sent(page)).toBeVisible();
  expect(conversationImageFiles()).toEqual([]);
});

test("A library image rejected since says so on Retry, and nothing is sent without it", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  const reject = (quarantined: boolean) => request.post(`${API}/images/${encodeURIComponent(_id)}/quarantine`, { data: { quarantined } });
  await giveImage(page, "drop", await drawnImage(page), { "text/uri-list": new URL(`/image/${encodeURIComponent(_id)}`, page.url()).href });
  await expect(remove(page)).toBeVisible();
  await message(page).fill("A smiling person in a garden");
  await send(page).click();
  await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
  const before = (await fakeLlmImages(request)).length;
  try {
    expect((await reject(true)).ok()).toBeTruthy();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByText("The attached image is no longer here. Remove it, or add it again.")).toBeVisible();
    expect(await fakeLlmImages(request)).toHaveLength(before);
    // What was answered stays.
    await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled();
  } finally {
    await reject(false);
  }
});

test("A load clears the browser's copies that nothing uses, but no fresh one and none in use", async ({ page }) => {
  await giveImage(page, "paste", await drawnImage(page));
  await expect(remove(page)).toBeVisible();
  await page.waitForTimeout(700);
  /** The copies' keys. `age`: makes the one in use old, and adds two unused old ones and a fresh one. */
  const copies = (age: boolean) => page.evaluate((age) => new Promise<string[]>((done, fail) => {
    const ask = indexedDB.open("moire.generate.conversations");
    ask.onerror = () => fail(ask.error);
    ask.onsuccess = () => {
      const tx = ask.result.transaction("pictures", "readwrite");
      const store = tx.objectStore("pictures");
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        if (!age) return;
        const [used] = keys.result.map(String);
        const thread = used.split("/")[0], old = Date.now() - 2 * 24 * 3600_000;
        const get = store.get(used);
        get.onsuccess = () => {
          store.put({ ...get.result, at: old }, used);
          store.put({ data: "", at: old }, `${thread}/${"0".repeat(32)}`);
          store.put({ data: "", at: old }, `gone/${"1".repeat(32)}`);
          store.put({ data: "", at: Date.now() }, `${thread}/${"2".repeat(32)}`);
        };
      };
      tx.oncomplete = () => { ask.result.close(); done(keys.result.map(String)); };
    };
  }), age);
  const [used] = await copies(true);
  expect(await copies(false)).toHaveLength(4);
  await page.reload();
  await expect.poll(() => copies(false)).toEqual([used, `${used.split("/")[0]}/${"2".repeat(32)}`].sort());
  await expect(page.getByRole("img", { name: "Attached image", exact: true })).toBeVisible();
});

for (const width of [320, 360, 412]) {
  test(`On a ${width} px phone an image is picked, previewed whole and sent`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await expect(page.getByRole("button", { name: "Add images" })).toBeInViewport({ ratio: 1 });
    await pick(page, "lamp.png", await drawnImage(page));
    await message(page).fill("A smiling person in a garden");
    for (const at of [remove(page), page.getByRole("img", { name: "Attached image", exact: true }), send(page), page.getByRole("button", { name: "Add images" })]) {
      await expect(at).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `after-${width}-staged`);
    await send(page).click();
    await expect(sent(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `after-${width}-sent`);
  });
}
