import { expect, test, type Browser, type Page } from "@playwright/test";
import { API, FAKE_LLM, connectFakeLlm, conversationImageFiles, drawnImage, fakeLlmImages, giveImage, resetLlm } from "./helpers";

// Generate's conversations on two devices at once: each browser context has
// its own storage, and the server is what they share. Against the fake LLM.

test.beforeEach(async ({ request }) => { await connectFakeLlm(request); });
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

const CONVERSATION = "/generate?mode=conversation";

/** Another device, with all it ever sent, and was answered about
 * conversations (tags and batches name the same things for everyone). */
async function device(browser: Browser, setUp?: (page: Page) => Promise<void>) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const wire: { url: string; text: string }[] = [];
  page.on("request", r => { if (r.url().includes(API)) wire.push({ url: r.url(), text: r.url() + (r.postData() ?? "") }); });
  page.on("response", r => {
    if (r.url().includes(`${API}/llm/`) && /json/.test(r.headers()["content-type"] ?? "")) {
      void r.text().then(text => wire.push({ url: r.url(), text })).catch(() => { /* Gone with its page. */ });
    }
  });
  await setUp?.(page);
  await page.goto(CONVERSATION);
  return { context, page, wire };
}
const list = (page: Page) => page.getByRole("complementary", { name: "Conversation list" });
const row = (page: Page, name: string) => list(page).getByRole("button", { name, exact: true });
const prompt = (page: Page) => page.getByLabel("Prompt", { exact: true });
const history = (page: Page) => page.getByRole("region", { name: "Conversation history" });

async function say(page: Page, message: string) {
  await page.getByLabel("Message", { exact: true }).fill(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}
async function apply(page: Page) {
  const button = page.getByRole("button", { name: "Apply changes" });
  await expect(button).toBeEnabled({ timeout: 30_000 });
  await button.click();
}
async function togglePrivate(page: Page, on: boolean) {
  await page.getByRole("button", { name: /^Memory options/ }).click();
  await page.getByRole("menuitem", { name: on ? "Use private turn" : "Turn off private turn" }).click();
}

test("Two devices share a conversation: turns come in by themselves, both add, the recipe is offered, a delete reaches both", async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await device(browser), b = await device(browser);
  await say(a.page, "A smiling person in a garden");
  await apply(a.page);
  await expect(prompt(a.page)).toHaveValue(/garden.*smile/);

  // Listed on the other, and read when opened.
  await row(b.page, "Garden scene").click();
  await expect(history(b.page).getByText("A smiling person in a garden")).toBeVisible();
  await expect(history(b.page).getByText("Recipe updated")).toBeVisible();
  await expect(prompt(b.page)).toHaveValue(/garden.*smile/);

  // A turn on one shows on the other, what is typed there left alone.
  await b.page.getByLabel("Message", { exact: true }).fill("Half a thought");
  await say(a.page, "How can we improve this?");
  await expect(history(b.page).getByText("How can we improve this?")).toBeVisible({ timeout: 30_000 });
  await expect(history(b.page).getByText("Softer light would help the face read better.")).toBeVisible();
  await expect(b.page.getByLabel("Message", { exact: true })).toHaveValue("Half a thought");

  // Both at once: neither turn is lost, on either.
  await Promise.all([say(a.page, "Please keep the grain"), say(b.page, "What do we keep?")]);
  for (const { page } of [a, b]) {
    for (const text of ["Please keep the grain", "What do we keep?"]) {
      await expect(history(page).getByText(text, { exact: true })).toHaveCount(1, { timeout: 30_000 });
    }
  }

  // The recipe changed on one is offered on the other, in use too.
  await prompt(b.page).fill("garden, smile, lantern");
  await expect(a.page.getByText("Recipe changed on another device")).toBeVisible({ timeout: 30_000 });
  await expect(prompt(a.page)).not.toHaveValue(/lantern/);
  await a.page.getByRole("button", { name: "Use it" }).click();
  await expect(prompt(a.page)).toHaveValue("garden, smile, lantern");
  await expect(a.page.getByText("Recipe changed on another device")).toHaveCount(0);

  // Deleted on one, it goes from the other, the open one too.
  await list(a.page).getByRole("button", { name: "Options for Garden scene" }).click();
  await a.page.getByRole("menuitem", { name: "Delete" }).click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(row(b.page, "Garden scene")).toHaveCount(0, { timeout: 30_000 });
  await expect(history(b.page).getByText("A smiling person in a garden")).toHaveCount(0);
  await b.page.reload();
  await a.page.reload();
  for (const { page } of [a, b]) {
    await expect(list(page).getByRole("button", { name: "New conversation", exact: true }).first()).toBeVisible();
    await expect(row(page, "Garden scene")).toHaveCount(0);
  }
  await a.context.close();
  await b.context.close();
});

test("A private turn stays on its device: the other shows its place, and nothing of it is on the wire", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const a = await device(browser), b = await device(browser);
  // The first turn, private and applied: its words, its answer and the name taken from it.
  await togglePrivate(a.page, true);
  await say(a.page, "Hushhush, a smiling person in a garden");
  await apply(a.page);
  await expect(prompt(a.page)).toHaveValue(/garden.*smile/);
  // What goes on from it is as private, though the toggle is off by now.
  await say(a.page, "How can we improve this?");
  await expect(history(a.page).getByText("Softer light would help the face read better.")).toBeVisible({ timeout: 30_000 });

  await row(b.page, "Private conversation").click();
  await expect(history(b.page).getByText("2 private turns")).toBeVisible({ timeout: 30_000 });
  // The other device can add its own, which the first one gets.
  await expect(prompt(b.page)).toHaveValue("");
  await prompt(b.page).fill("harbour");
  await say(b.page, "What do we keep?");
  await expect(history(b.page).getByText("Nothing is kept yet.")).toBeVisible({ timeout: 30_000 });
  await expect(history(a.page).getByText("What do we keep?")).toBeVisible({ timeout: 30_000 });
  await expect(history(b.page).getByText("2 private turns")).toBeVisible();

  const secret = /hushhush|garden|smil|softer light|improve this/i;
  const telling = (wire: typeof a.wire, what: RegExp) => wire.filter(x => what.test(x.text)).map(x => x.url);
  // From the writer, only the model's own requests carry it, and the
  // recipe's tags are looked up for its board (read, never kept).
  const sent = a.wire.filter(x => !/\/llm\/(write|edit)/.test(x.url));
  expect(sent.some(x => x.url.includes("/llm/conversations/"))).toBe(true);
  expect(telling(sent.filter(x => !x.url.includes("/api/v1/tags/")), secret)).toEqual([]);
  expect(telling(sent, /hushhush|softer light|improve this/i)).toEqual([]);
  expect(telling(b.wire, secret)).toEqual([]);
  expect(await b.page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(secret);
  const rows = await (await request.get(`${API}/llm/conversations`)).json() as { key: string }[];
  for (const { key } of rows) expect(await (await request.get(`${API}/llm/conversations/${key}`)).text()).not.toMatch(secret);

  // Whole, still, where it was written.
  await a.page.reload();
  await expect(history(a.page).getByText("Hushhush, a smiling person in a garden")).toBeVisible();
  await expect(prompt(a.page)).toHaveValue(/garden.*smile/);
  await a.context.close();
  await b.context.close();
});

test("Two tabs keep their own unsent messages, and a private recipe taken from one stays private in the other", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const a = await device(browser);
  await say(a.page, "A smiling person in a garden");
  await apply(a.page);
  await expect(prompt(a.page)).toHaveValue(/garden.*smile/);
  // Stored a moment after the last change: only then does a new tab open on it.
  await a.page.waitForTimeout(1200);
  const tab = await a.context.newPage();
  const wire: string[] = [];
  tab.on("request", r => { if (r.url().includes("/llm/conversations")) wire.push(r.postData() ?? ""); });
  await tab.goto(CONVERSATION);
  await expect(history(tab).getByText("A smiling person in a garden")).toBeVisible();
  const box = (page: Page) => page.getByLabel("Message", { exact: true });
  await box(a.page).fill("From the first");
  await box(tab).fill("From the second");
  // Stored a moment after the last key.
  await tab.waitForTimeout(1200);
  await Promise.all([a.page.reload(), tab.reload()]);
  await expect(box(a.page)).toHaveValue("From the first");
  await expect(box(tab)).toHaveValue("From the second");

  // Someone is at this one: it asks before it takes the recipe.
  await box(tab).press("End");
  await togglePrivate(a.page, true);
  await prompt(a.page).fill("hushhush harbour");
  await expect(tab.getByText("Recipe changed on another device")).toBeVisible({ timeout: 30_000 });
  await tab.getByRole("button", { name: "Use it" }).click();
  await expect(prompt(tab)).toHaveValue("hushhush harbour");
  await tab.waitForTimeout(1500);
  expect(wire.join("\n")).not.toMatch(/hushhush/);
  for (const { key } of await (await request.get(`${API}/llm/conversations`)).json() as { key: string }[]) {
    expect(await (await request.get(`${API}/llm/conversations/${key}`)).text()).not.toMatch(/hushhush/);
  }
  await a.context.close();
});

test("A duplicated tab leaves the original its unsent message, and never shows the one it is sending", async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await device(browser);
  const box = (page: Page) => page.getByLabel("Message", { exact: true });
  await say(a.page, "A smiling person in a garden");
  await apply(a.page);
  await box(a.page).fill("From the first");
  await a.page.waitForTimeout(1200);
  // Opened by a script: with a copy of the tab's session storage, as Duplicate gives.
  const duplicate = async () => {
    const [copy] = await Promise.all([a.context.waitForEvent("page"), a.page.evaluate(() => { window.open(location.href); })]);
    await expect(history(copy).getByText("A smiling person in a garden")).toBeVisible();
    return copy;
  };
  const copy = await duplicate();
  await box(copy).fill("From the copy");
  await copy.waitForTimeout(1200);
  await Promise.all([a.page.reload(), copy.reload()]);
  await expect(box(a.page)).toHaveValue("From the first");
  await expect(box(copy)).toHaveValue("From the copy");
  await copy.close();

  let release = () => {};
  const held = new Promise<void>(r => (release = r));
  await a.page.route(/\/llm\/edit$/, async route => { await held; await route.continue().catch(() => {}); });
  await say(a.page, "Make it outdoors");
  await a.page.waitForTimeout(1200);
  const second = await duplicate();
  // Longer than the original has to answer.
  await second.waitForTimeout(1500);
  await expect(second.getByText("Interrupted", { exact: true })).toHaveCount(0);
  await expect(second.getByText("Make it outdoors")).toHaveCount(0);
  release();
  await expect(a.page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
  await a.context.close();
});

test("A name given offline to a conversation only listed is kept until it can be saved", async ({ browser }) => {
  test.setTimeout(90_000);
  const a = await device(browser);
  await say(a.page, "A smiling person in a garden");
  await apply(a.page);
  const b = await device(browser);
  await expect(row(b.page, "Garden scene")).toBeVisible({ timeout: 30_000 });
  await b.context.route("**/llm/conversations**", r => r.abort());
  await list(b.page).getByRole("button", { name: "Options for Garden scene" }).click();
  await b.page.getByRole("menuitem", { name: "Rename" }).click();
  await b.page.getByLabel("Conversation name").fill("Garden walk");
  await b.page.getByLabel("Conversation name").press("Enter");
  await expect(row(b.page, "Garden walk")).toBeVisible();
  await b.context.unroute("**/llm/conversations**");
  await b.page.reload();
  await expect(row(b.page, "Garden walk")).toBeVisible();
  await expect(row(a.page, "Garden walk")).toBeVisible({ timeout: 30_000 });
  await a.context.close();
  await b.context.close();
});

test("Conversations from before move to the server once, private turns staying behind", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const old = [
    { id: 1, name: "Lighthouse", draft: { prompt: "lighthouse, dusk" }, text: "", locks: [], last: 3,
      turns: [{ id: 1, message: "A lighthouse at dusk", reply: "Here it is." }, { id: 2, message: "Hushhush", reply: "Between us.", private: true }] },
    { id: 2, name: "Harbour", draft: { prompt: "harbour" }, text: "", locks: [], last: 2, turns: [{ id: 1, message: "A harbour", reply: "Done." }] },
  ];
  const a = await device(browser, async page => {
    await page.goto("/");
    await page.evaluate(x => localStorage.setItem("moire.generate.conversations.v1", x), JSON.stringify(old));
  });
  await expect(history(a.page).getByText("A lighthouse at dusk")).toBeVisible();
  // The old entry goes once all of it is safe.
  await expect.poll(() => a.page.evaluate(() => localStorage.getItem("moire.generate.conversations.v1"))).toBeNull();
  const b = await device(browser);
  await row(b.page, "Harbour").click();
  await expect(history(b.page).getByText("A harbour", { exact: true })).toBeVisible();
  // Its name may be from the private turn: not said there.
  await row(b.page, "Private conversation").click();
  await expect(history(b.page).getByText("A lighthouse at dusk")).toBeVisible();
  await expect(history(b.page).getByText("Private turn", { exact: true })).toBeVisible();
  for (const x of [...a.wire, ...b.wire]) expect(x.text, x.url).not.toMatch(/hushhush|between us/i);
  await a.page.reload();
  await expect(history(a.page).getByText("Hushhush")).toBeVisible();
  await expect(row(a.page, "Harbour")).toBeVisible();
  expect(((await (await request.get(`${API}/llm/conversations`)).json()) as unknown[]).length).toBe(2);
  await a.context.close();
  await b.context.close();
});

const attached = (page: Page) => history(page).getByRole("img", { name: "Attached image", exact: true });
const loaded = (page: Page) => expect.poll(() => attached(page).evaluate((i: HTMLImageElement) => i.naturalHeight), { timeout: 30_000 }).toBe(768);

test("An image from outside the library is on both devices: shown, taken back and sent again there, gone with the conversation", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const a = await device(browser), b = await device(browser);
  await giveImage(a.page, "paste", await drawnImage(a.page));
  await expect(a.page.getByLabel("Remove image")).toBeVisible();
  // Not before it is sent.
  expect(conversationImageFiles()).toEqual([]);
  await say(a.page, "A smiling person in a garden");
  await loaded(a.page);
  await row(b.page, "Garden scene").click();
  await loaded(b.page);
  await expect.poll(() => conversationImageFiles().length).toBe(1);

  // Taken back on the other device, with its image, and sent once more.
  await b.page.getByRole("button", { name: "Edit message" }).click();
  await expect(b.page.getByLabel("Remove image")).toBeVisible();
  await expect(attached(a.page)).toHaveCount(0, { timeout: 30_000 });
  expect(conversationImageFiles()).toEqual([]);
  await say(b.page, "A smiling person under a lamp");
  await expect(history(a.page).getByText("A smiling person under a lamp")).toBeVisible({ timeout: 30_000 });
  await loaded(a.page);
  const shown = (await fakeLlmImages(request)).flat();
  expect(shown.length).toBeGreaterThanOrEqual(2);
  expect(new Set(shown).size).toBe(1);
  expect(conversationImageFiles()).toHaveLength(1);

  await list(a.page).getByRole("button", { name: "Options for Garden scene" }).click();
  await a.page.getByRole("menuitem", { name: "Delete" }).click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(conversationImageFiles).toEqual([]);
  await expect(attached(b.page)).toHaveCount(0, { timeout: 30_000 });
  await a.context.close();
  await b.context.close();
});

test("A private turn's image goes to the model and nowhere else", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const a = await device(browser), b = await device(browser);
  const uploads: string[] = [];
  a.page.on("request", r => { if (/conversations\/[^/]+\/images\//.test(r.url())) uploads.push(r.url()); });
  await togglePrivate(a.page, true);
  await giveImage(a.page, "paste", await drawnImage(a.page));
  await expect(a.page.getByLabel("Remove image")).toBeVisible();
  await say(a.page, "A smiling person in a garden");
  await loaded(a.page);
  await expect(a.page.getByRole("button", { name: "Apply changes" })).toBeEnabled({ timeout: 30_000 });
  const image = (await fakeLlmImages(request)).flat()[0].split(",")[1];
  expect(image.length).toBeGreaterThan(1000);

  await row(b.page, "Private conversation").click();
  await expect(history(b.page).getByText("Private turn", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(attached(b.page)).toHaveCount(0);
  expect(uploads).toEqual([]);
  expect(conversationImageFiles()).toEqual([]);
  for (const x of b.wire) expect(x.text.includes(image) || x.text.includes("attachment"), x.url).toBe(false);
  // From the writer: made ready, then shown to the model, and that is all.
  for (const x of a.wire) if (x.text.includes(image)) expect(x.url).toMatch(/images\/prepare$|\/llm\/write$/);

  // Whole, still, where it was written.
  await a.page.reload();
  await loaded(a.page);
  await a.context.close();
  await b.context.close();
});
