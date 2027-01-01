import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { takeParts, API, FAKE_LLM, SANDBOX_DIR, connectFakeLlm, fakeLlmCalls, resetLlm, imageByPath, sandbox, viewOpened, viewerUrl } from "./helpers";

// The image view's AI Insights tab against the fake LLM server
// (servers/fake_llm_server.py): of the prompted tags the tagger missed, it
// calls the first there after all and the rest not drawn, and weights the
// first absent one up.
const FAKE = FAKE_LLM;

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE}/fake/reset`);
  await resetLlm(request);
});

/** Opens the viewer's AI Insights tab. */
const openInsights = (page: Page) =>
  page.getByRole("tablist", { name: "Image details" }).getByRole("tab", { name: "AI Insights", exact: true }).click();

test("AI Insights opens on a button that asks the model about the image, and keeps its answer", async ({ page, request }) => {
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  const tabs = page.getByRole("tablist", { name: "Image details" });
  // Opening the tab asks nothing: only the button does.
  await openInsights(page);
  const check = page.getByRole("button", { name: "Check image" });
  await expect(check).toBeVisible();
  expect(await fakeLlmCalls(request)).not.toContain("feedback");
  await check.click();

  await expect(page.getByText("A plain test picture.")).toBeVisible();
  // The button is gone: its answer has the focus.
  await expect(page.getByRole("group", { name: "Insights", exact: true })).toBeFocused();
  await expect(page.getByText(/of \d+ prompted tags made it in/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Missing/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Try in the prompt/ })).toBeVisible();
  const locate = page.getByRole("button", { name: /^Locate / }).first();
  await expect(page.locator("[data-region=idle]:visible").first()).toBeVisible();
  const dot = await page.locator("[data-region=idle]:visible").first().boundingBox();
  if (!dot) throw new Error("Missing region marker");
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await expect(page.locator("[data-region=active]:visible")).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(page.locator("[data-region=active]:visible")).toHaveCount(0);
  await locate.focus();
  await expect(page.locator("[data-region=active]:visible").first()).toBeVisible();
  await locate.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Raise details" }).click();
  await expect(page.getByRole("group", { name: "In the image" }).locator("[data-region=active]")).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 720 });
  // What the tagger missed is open when it can be pointed at, and folds away.
  await page.getByText("Tagger missed").click();
  await expect(locate).toBeHidden();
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
  await openInsights(page);
  await page.getByRole("button", { name: "Check image" }).click();
  await expect(page.getByText("LLM: The LLM server had a problem")).toBeVisible({ timeout: 60_000 });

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

test("no AI Insights tab without an LLM, or with a text-only model", async ({ page, request }) => {
  await request.post(`${FAKE}/fake/mode`, { data: { vision: false } });
  const status = await (await request.get(`${API}/llm/status?fresh=true`)).json();
  expect(status).toMatchObject({ ok: true, vision: false });
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  const tabs = page.getByRole("tablist", { name: "Image details" });
  await expect(tabs.getByRole("tab", { name: "Generation" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "AI Insights" })).toHaveCount(0);

  await resetLlm(request);
  await page.reload();
  await expect(tabs.getByRole("tab", { name: "Generation" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "AI Insights" })).toHaveCount(0);
});

test("the details panel's tabs and actions fit on one line, nothing scrolling sideways", async ({ page, request }) => {
  const img = await imageByPath(request, "weighted/weighted.png");
  // As many tags as a long list has, so the count is three digits wide, and
  // AI-tagged, so the Tags tab has all its actions.
  await page.route(`**${API}/images/${encodeURIComponent(img._id)}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const doc = await res.json();
    await route.fulfill({ response: res, json: { ...doc, tags: [...doc.tags, "lamp", ...Array.from({ length: 120 }, (_, i) => `manual:thing_${i}`)] } });
  });
  // The default panel, its narrower drawer, and phones.
  for (const width of [1280, 1000, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(viewerUrl(img._id));
    await viewOpened(page);
    const panel = page.getByRole("region", { name: "Image details" });
    const bar = panel.getByRole("tablist", { name: "Image details" });
    for (const name of [/^Generation/, /^Tags/, /^AI Insights/]) {
      await bar.getByRole("tab", { name }).evaluate((el: HTMLElement) => el.click());
      if (name.source === "^Generation") await expect(panel.getByRole("button", { name: /^Remix/ })).toBeAttached();
      if (name.source === "^Tags") await expect(panel.getByRole("button", { name: "Re-tag with AI" })).toBeAttached();
      const got = await panel.evaluate((el) => {
        const row = el.querySelector("[role=tablist]")!.parentElement!;
        const edge = el.getBoundingClientRect().right;
        return {
          sideways: [...el.querySelectorAll("*")].filter((x) => x.scrollWidth > x.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(x).overflowX)).length,
          past: [...row.querySelectorAll("button")].filter((x) => x.getBoundingClientRect().right > edge).length,
          lines: Math.round(row.offsetHeight / 41),
        };
      });
      expect(got, `${width}px ${name.source}`).toEqual({ sideways: 0, past: 0, lines: 1 });
    }
  }
});

test("Remix with fixes takes the picked fixes to Generate and each output says whether they took", async ({ page, request }) => {
  test.setTimeout(120_000);
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
  await openInsights(page);
  // Checked by the first test, unless this one runs alone.
  const check = page.getByRole("button", { name: "Check image" });
  const remixed = page.getByRole("button", { name: /^Remix with \d+ fix/ });
  await expect(check.or(remixed)).toBeVisible();
  if (await check.isVisible()) await check.click();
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
  const analyze = output.getByRole("button", { name: "Check image" }).first();
  if (await analyze.isVisible()) await analyze.click();
  await output.getByRole("button", { name: /^Locate / }).first().click({ timeout: 10_000 });
  await expect(output.locator("[data-region=active]")).toBeVisible();
});

test("Remix opens a conversation of its own when asked to, and remembers it", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const img = await imageByPath(request, "weighted/weighted.png");
  const menu = async () => {
    await page.goto(viewerUrl(img._id));
    const remix = page.getByRole("button", { name: "Remix with" });
    if (!(await remix.isVisible())) await page.getByRole("button", { name: /details/i }).first().click();
    await remix.click();
  };
  await menu();
  const into = page.getByRole("radiogroup", { name: "Open in" });
  await expect(into.getByRole("radio", { name: "Manual" })).toBeChecked();
  await into.getByRole("radio", { name: "Conversation" }).click();
  await page.getByRole("option", { name: "Built-in" }).click();
  await expect(page).toHaveURL(/\/generate\?mode=conversation/);
  await expect(page.getByText(/^Using the prompt.* of this image$/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open library image 1" })).toBeVisible();

  await menu();
  await expect(into.getByRole("radio", { name: "Conversation" })).toBeChecked();
  await into.getByRole("radio", { name: "Manual" }).click();
  await page.getByRole("option", { name: "Built-in" }).click();
  await expect(page.getByText("Remixing an image")).toBeVisible();
  await expect(page).not.toHaveURL(/mode=conversation/);
});

test("Use as reference opens Generate with the image attached for Write new", async ({ page, request }) => {
  const img = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(img._id));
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
    // The applied turn offers to render it.
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await expect(page.getByText("Active image #1")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByLabel("Select image #4")).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => {
      const calls: string[] = await (await request.get(`${FAKE}/fake/calls`)).json();
      return calls.filter(c => c === "feedback").length;
    }, { timeout: 60_000 }).toBe(4);
    await page.getByRole("button", { name: /^Locate / }).first().click();
    await expect(page.locator("[data-region=active]").first()).toBeVisible();
    const card = page.getByRole("region", { name: "AI Insights" }).first();
    await expect(card.getByText("A plain test picture.")).toBeVisible();
    await expect(card.getByText("Not drawn", { exact: true })).toBeVisible();
    await expect(card.getByText("Seen in the picture")).toBeVisible();
    // Viewing asks nothing, nor does judging one of the four; asked for the
    // comment then, the model takes a turn of its own.
    await page.getByRole("group", { name: /^Your verdict on/ }).getByRole("button", { name: "Works" }).click();
    await expect(page.getByText("1 of 4 judged")).toBeVisible();
    await page.getByRole("button", { name: "Comment now" }).click();
    const history = page.getByRole("region", { name: "Conversation history" });
    // A turn that changes the recipe reads as chat: the model's own words.
    const review = history.getByText("It came out close to the prompt. The smile could go.");
    await expect(review).toBeVisible({ timeout: 30_000 });
    await history.getByRole("button", { name: "Dismiss" }).click();
    await expect(review).toBeVisible();
    await expect(page.getByText("Suggested", { exact: true })).toBeVisible();
    await page.getByLabel("Select image #2").click();
    await expect(page.getByText("A plain test picture.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Active image #2")).toBeVisible();
    // Enlarged, the arrows go through the batch and the active image follows.
    await page.getByRole("button", { name: "Enlarge active image" }).click();
    const larger = page.getByRole("dialog", { name: "Active image, larger" });
    await expect(larger.getByText("#2", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(larger.getByText("#3", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(larger.getByText("#2", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(larger).toHaveCount(0);
    await expect(page.getByText("Active image #2")).toBeVisible();
    // The user's own edits wait as one note, logged at the next turn.
    await prompt.fill((await prompt.inputValue()) + ", hat");
    await expect(page.getByLabel("Your changes so far")).toContainText("Prompt +hat");
    // A question is answered, with nothing to apply; the message shows at once.
    await message.fill("How can we improve this?");
    await send.click();
    await expect(page.getByText("How can we improve this?", { exact: true })).toBeVisible();
    await expect(page.getByText("Softer light would help the face read better.")).toBeVisible({ timeout: 30_000 });
    await expect(apply).toHaveCount(0);
    await expect(page.getByLabel("Your changes", { exact: true })).toContainText("Prompt +hat");
    await expect(page.getByLabel("Your changes so far")).toHaveCount(0);
    // Retry asks the same again, in place of the reply it replaces.
    await page.getByRole("button", { name: "Retry" }).last().click();
    await expect(page.getByLabel("Waiting for the reply")).toBeVisible();
    await expect(page.getByText("Softer light would help the face read better.")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByLabel("Waiting for the reply")).toHaveCount(0);
    await message.fill("Remove the smile");
    await send.click();
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await apply.click();
    await expect(prompt).not.toHaveValue(/smile/);
    // Its words stay once applied.
    await expect(history.getByText("I took out the smile, as asked.").last()).toBeVisible();
    await page.getByRole("button", { name: "Use image", exact: true }).click();
    await takeParts(page, "Prompt", "Characters", "LoRAs", "Negative", "Checkpoint", "Sampling", "Size", "Seed");
    await expect(prompt).toHaveValue(/smile/);
    // The model can look in the library and show what it found.
    await message.fill("Show me my best image");
    await send.click();
    await expect(page.getByText("Here is your best one.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("list", { name: "Looked up" }).last()).toContainText("Searched your library · newest");
    // It opens over the conversation; Back comes back to it.
    await page.getByRole("link", { name: "Open library image 1" }).click();
    await expect(page).toHaveURL(/\/image\//);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/\/generate\?mode=conversation/);
    await expect(page.getByText("Here is your best one.")).toBeVisible();
    await page.getByRole("button", { name: "Use library image 1" }).click();
    await takeParts(page, "Checkpoint", "Sampling", "Size", "Seed");
    await expect(page.getByText("Using the settings and seed of this image")).toBeVisible();
    // The last message can be taken back to edit; its answer goes with it.
    await message.fill("Remove the smil");
    await send.click();
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await page.getByRole("button", { name: "Edit message" }).click();
    await expect(message).toHaveValue("Remove the smil");
    await expect(apply).toHaveCount(0);
  } finally {
    await request.put(`${API}/llm/settings`, { data: settings });
  }
});

test("Conversation comments by itself on a batch of nine, once all are judged", async ({ page, request }) => {
  test.setTimeout(180_000);
  const settings = (await (await request.get(`${API}/llm/settings`)).json());
  try {
    await request.put(`${API}/llm/settings`, { data: { ...settings, check_generated: true, check_all: false } });
    await page.goto("/generate?mode=conversation");
    await page.getByLabel("Message", { exact: true }).fill("A smiling person in a garden");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const apply = page.getByRole("button", { name: "Apply changes" });
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await apply.click();
    await page.getByRole("complementary", { name: "Generation recipe" }).getByRole("spinbutton", { name: "Images", exact: true }).fill("9");
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await expect(page.getByLabel("Select image #9")).toBeVisible({ timeout: 90_000 });
    const history = page.getByRole("region", { name: "Conversation history" });
    const review = history.getByText("It came out close to the prompt. The smile could go.");
    for (let n = 1; n <= 9; n++) {
      await page.getByLabel(`Select image #${n}`).click();
      await page.getByRole("group", { name: `Your verdict on #${n}` }).getByRole("button", { name: "Works" }).click();
      if (n < 9) await expect(page.getByText(`${n} of 9 judged`)).toBeVisible();
    }
    // Nothing asked for it.
    await expect(review).toBeVisible({ timeout: 60_000 });
    // The first is still marked as judged.
    await page.getByLabel("Select image #1", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Your verdict on #1" })).toBeVisible();
  } finally {
    await request.put(`${API}/llm/settings`, { data: settings });
  }
});

/** `png` with its A1111 `parameters` text replaced by `edit(text)`. */
function withParameters(png: Buffer, edit: (text: string) => string): Buffer {
  const out = [png.subarray(0, 8)];
  for (let at = 8; at < png.length; ) {
    const end = at + 12 + png.readUInt32BE(at);
    const type = png.subarray(at + 4, at + 8).toString("latin1");
    const data = png.subarray(at + 8, end - 4).toString("latin1");
    if (type === "tEXt" && data.startsWith("parameters\0")) {
      const body = Buffer.from("tEXt" + "parameters\0" + edit(data.slice("parameters\0".length)), "latin1");
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length - 4);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(zlib.crc32(body));
      out.push(size, body, crc);
    } else {
      out.push(png.subarray(at, end));
    }
    at = end;
  }
  return Buffer.concat(out);
}

async function promptOf(request: APIRequestContext, id: string): Promise<string> {
  const res = await request.get(`${API}/images/${encodeURIComponent(id)}`);
  return res.ok() ? ((await res.json()).gen?.prompt ?? "") : "";
}

test("a check made before the prompt changed says it is outdated, and Check now checks it again", async ({ page, request }) => {
  test.setTimeout(120_000);
  // A library of its own, removed after: the fixtures stay as other specs read them.
  const dir = path.join(SANDBOX_DIR, "e2e-outdated");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "outdated.png");
  const original = fs.readFileSync(path.join(sandbox().dir, "weighted", "weighted.png"));
  fs.writeFileSync(file, original);
  const added = await request.post(`${API}/libraries`, { data: { path: dir, name: "e2e outdated" } });
  expect(added.ok()).toBeTruthy();
  const lib: { _id: string } = await added.json();
  const id = `${lib._id}:outdated.png`;
  try {
    await expect.poll(() => promptOf(request, id), { timeout: 30_000 }).toContain("snow");
    await page.goto(viewerUrl(id));
    await openInsights(page);
    await page.getByRole("button", { name: "Check image" }).click();
    await expect(page.getByText("A plain test picture.")).toBeVisible();
    const outdated = page.getByRole("status").filter({ hasText: "Outdated check" });
    await expect(outdated).toHaveCount(0);

    // The prompt changes on disk: the check read the old one.
    fs.writeFileSync(file, withParameters(original, (text) => text.replace(", snow\n", ", snow, lake\n")));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(file, later, later);
    expect((await request.post(`${API}/libraries/${encodeURIComponent(lib._id)}/rescan`)).ok()).toBeTruthy();
    await expect.poll(() => promptOf(request, id), { timeout: 30_000 }).toContain("lake");

    await page.reload();
    await openInsights(page);
    await expect(outdated).toBeVisible();
    // Still shown meanwhile, and checked again on asking.
    await expect(page.getByText("A plain test picture.")).toBeVisible();
    const asked = (await fakeLlmCalls(request)).filter((c) => c === "feedback").length;
    await outdated.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByLabel("Checking the image")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText("A plain test picture.")).toBeVisible();
    await expect(outdated).toHaveCount(0);
    expect((await fakeLlmCalls(request)).filter((c) => c === "feedback")).toHaveLength(asked + 1);
    const fresh = await (await request.get(`${API}/llm/feedback/${encodeURIComponent(id)}`)).json();
    expect(fresh.outdated).toBeFalsy();
  } finally {
    await request.delete(`${API}/libraries/${encodeURIComponent(lib._id)}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
