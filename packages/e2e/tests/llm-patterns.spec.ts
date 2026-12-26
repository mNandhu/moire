import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, connectFakeLlm, fakeLlmCalls, resetConversations, resetLlm } from "./helpers";

// A note offered from what was said in two conversations (docs/dev/llm-memory.md,
// M6): in the chat it was said in, and in Settings. Nothing is saved without a click.
const MEMORY = `${API}/llm/memory`;
const notes = async (request: APIRequestContext) =>
  ((await (await request.get(MEMORY)).json()).items as { id: string; text: string }[]).map(m => m.text);

let made = 0;
/** A conversation as another browser would have saved it. */
async function talk(request: APIRequestContext, name: string, kind: "keep" | "avoid", said: string) {
  // A deleted conversation's key stays taken: each has its own.
  const key = `pattern-${Date.now()}-${++made}`;
  // Times are read in whole seconds: each is said after the one before.
  const id = (Math.floor(Date.now() / 1000) + made) * 2 ** 20;
  const r = await request.post(`${API}/llm/conversations/${key}`, { data: {
    rev: 0, last: Date.now(), by: "elsewhere",
    parts: { name: { name }, [`item:0:${id}`]: { list: kind, text: "film grain", said, source: "chat", turn: id } },
  } });
  expect((await r.json()).refused).toEqual([]);
}
const offer = (page: Page) => page.getByRole("group", { name: "Suggested note" });

test.beforeEach(async ({ request }) => {
  await request.delete(MEMORY);
  await connectFakeLlm(request);
});
test.afterEach(async ({ request }) => {
  await resetConversations(request);
  await request.delete(MEMORY);
  await request.put(`${MEMORY}/settings`, { data: { suggest: true, paused: false } });
  await resetLlm(request);
});

/** Says it in a new conversation of this browser, and settles the answer. */
async function say(page: Page, message: string) {
  await page.goto("/generate?mode=conversation");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click({ timeout: 30_000 });
}

for (const phone of [false, true]) {
  test(`Saying it in a second conversation offers a note on ${phone ? "phone" : "desktop"}`, async ({ page, request }) => {
    test.setTimeout(90_000);
    if (phone) await page.setViewportSize({ width: 360, height: 660 });
    await talk(request, "Rainy street", "keep", "keep that film grain");
    await say(page, "A garden, keep the grain");
    await expect(offer(page)).toBeVisible({ timeout: 30_000 });
    await expect(offer(page)).toContainText("Film grain");
    await offer(page).getByText("Said in 2 conversations").click();
    await expect(offer(page)).toContainText("keep that film grain · Rainy street");
    expect(await notes(request)).toEqual([]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-${phone ? "phone" : "desktop"}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await offer(page).getByRole("button", { name: "Edit" }).click();
    await offer(page).getByRole("textbox", { name: "Note", exact: true }).fill("Subtle film grain");
    await offer(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(/Saved to Memory/)).toBeVisible();
    await expect(offer(page)).toHaveCount(0);
    expect(await notes(request)).toEqual(["Subtle film grain"]);
    // Undone, it stays gone: looking again finds nothing new in what was said.
    await page.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect.poll(() => notes(request)).toEqual([]);
    const { items } = await (await request.post(`${MEMORY}/patterns/look`, { data: {} })).json();
    expect(items).toEqual([]);
  });
}

test("Said once, or with suggestions off, it offers nothing", async ({ page, request }) => {
  test.setTimeout(90_000);
  await say(page, "A garden, keep the grain");
  await page.waitForTimeout(4500);
  expect((await fakeLlmCalls(request)).includes("patterns")).toBe(false);
  await talk(request, "Harbour", "keep", "keep that film grain");
  await request.put(`${MEMORY}/settings`, { data: { suggest: false } });
  await say(page, "A garden again, keep the grain");
  await page.waitForTimeout(4500);
  expect((await fakeLlmCalls(request)).includes("patterns")).toBe(false);
  await expect(offer(page)).toHaveCount(0);
});

test("Settings finds a note when asked, replaces the one it goes against, and a dismissed one stays away", async ({ page, request }) => {
  test.setTimeout(90_000);
  await request.post(MEMORY, { data: { text: "Always film grain" } });
  await talk(request, "Rainy street", "avoid", "no film grain");
  await talk(request, "Harbour", "avoid", "lose the film grain");
  await page.goto("/settings?section=llm#llm-memory");
  const find = page.getByRole("button", { name: "Find in my conversations" });
  await find.click();
  await expect(offer(page)).toContainText("Replace a saved note?");
  await expect(offer(page)).toContainText("Always film grain");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings.png` });
  await offer(page).getByRole("button", { name: "Replace", exact: true }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect.poll(() => notes(request)).toEqual(["No film grain"]);

  await request.delete(MEMORY);
  await talk(request, "Lantern", "keep", "keep that film grain");
  await talk(request, "Bridge", "keep", "more film grain, always");
  await find.click();
  await offer(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(offer(page)).toHaveCount(0);
  await find.click();
  await expect(page.getByText(/Nothing you keep saying/)).toBeVisible();
  expect(await notes(request)).toEqual([]);
});
