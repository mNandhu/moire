import { expect, test } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";
import { added, answerRuns, experiment, makeImages, step, type FakeRun, type RunState } from "./runs";

// Experiments, with the run's routes answered here (runs.ts) and real images
// from the fake ComfyUI. Needs Generate set up (generate-run.spec.ts first).

test.beforeEach(async ({ request }) => { await connectFakeLlm(request); });
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

test("an experiment from its panel to its end: approved, judged, another best, kept through a reload, and used", async ({ page, request }) => {
  test.setTimeout(180_000);
  const state: RunState = { run: null, sent: [], plan: { available: false, why: "This workflow makes several images at once" } };
  await answerRuns(page, state);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/generate?mode=conversation");
  await page.getByLabel("Prompt", { exact: true }).fill("street at night, fog, lanterns");
  const message = page.getByLabel("Message", { exact: true });
  const open = page.getByRole("button", { name: "Experiment", exact: true });
  await expect(page.getByText("May change")).toHaveCount(0);

  // Why it can't start, on the button: no goal, then what the plan says.
  await open.click();
  const panel = page.getByRole("dialog", { name: "Experiment" });
  const start = panel.getByRole("button", { name: /^Run up to/ });
  await expect(start).toHaveText("Run up to 8 images");
  await start.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Say what to go for in the message box");
  await message.fill("More fog");
  await start.hover();
  await expect(page.getByRole("tooltip")).toHaveText("This workflow makes several images at once");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  state.plan = {};

  await open.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("button", { name: "Prompt", exact: true })).toBeFocused();
  await expect(panel.getByRole("radio", { name: "Supervised" })).toBeChecked();
  await panel.getByRole("button", { name: "Fewer Images" }).click();
  await expect(start).toHaveText("Run up to 7 images");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(state.sent).toEqual([]);
  await open.click();
  await expect(start).not.toHaveAttribute("aria-disabled", "true");

  const made = await makeImages(request, state.body!, 4);
  const first = [step(0, made[0], []), step(1, made[1], [added("heavy_fog")], { reading: { by: "model", verdict: "closer", remark: "The far end is gone." } })];
  let base: Partial<FakeRun> = {};
  const now = (over: Partial<FakeRun> & { steps: FakeRun["steps"] }) => experiment({ ...base, ...over });
  const change = [added("low_visibility")];
  state.begin = b => {
    base = { id: b.id as string, thread: b.thread as string, goal: b.goal as string };
    return now({ state: "waiting", reason: "approve", best: 1, steps: [...first, step(2, null, change, { state: "proposed" })],
      held: { n: 2, change, positive: "street at night, fog, heavy fog, low visibility, lanterns", negative: "" } });
  };
  state.on = (action, body, run) => {
    if (action === "steps/2/approve") return now({ best: 1, steps: [...first, step(2, null, change, { elapsed: 2 })] });
    if (action === "verdict") return now({ state: "running", best: 2, steps: [...first, step(2, made[2], change, { reading: { by: "user", verdict: body.verdict, remark: "" } })] });
    if (action === "best") return { ...run, best: body.step };
    if (action === "mode") return { ...run, mode: body.mode };
    if (action === "pause") return { ...run, state: "paused", reason: "user" };
    return run;
  };
  await start.dblclick();
  await expect(panel).toHaveCount(0);
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].body).toMatchObject({ kind: "experiment", goal: "More fog", mode: "supervised", allowed: ["prompt", "weights"], max_images: 8, max_seconds: 600, private: false });
  await expect(message).toHaveValue("");
  const card = page.getByRole("region", { name: "Experiment", exact: true });
  await expect(card.getByRole("heading", { name: "More fog" })).toBeVisible();

  // Held: the whole prompt, what comes in marked. Approved by keys, and focus stays in the card.
  await expect(card.locator("ins")).toHaveText("low visibility");
  const second = card.getByRole("button", { name: "Open #2 larger" });
  const box = await second.boundingBox();
  await card.getByRole("button", { name: "Approve" }).focus();
  await page.keyboard.press("Enter");
  await expect(card.getByText("Making")).toBeVisible();
  await expect.poll(() => card.evaluate(el => el.contains(document.activeElement))).toBe(true);
  expect(await second.boundingBox()).toEqual(box);
  // Where the third is: while it is made, asked about and judged.
  const third = card.getByRole("list", { name: "Images" }).getByRole("listitem").nth(2);
  const place = async () => { const [l, t] = [(await card.boundingBox())!, (await third.locator("> :first-child").boundingBox())!]; return [t.x - l.x, t.width, t.height].map(Math.round); };
  const making = await place();

  // It couldn't tell: the two at one size, and the user's word.
  state.run = now({ state: "waiting", reason: "unsure", best: 1, asking: { step: 2, against: 1 }, steps: [...first, step(2, made[2], change, { reading: { by: "model", verdict: "unsure", remark: "" } })] });
  const best = card.getByRole("button", { name: "Open the best one larger" }), fresh = card.getByRole("button", { name: "Open the new one larger" });
  await expect(fresh).toBeVisible();
  expect(await place()).toEqual(making);
  const [a, b] = [(await best.boundingBox())!, (await fresh.boundingBox())!];
  expect([a.width, a.height, a.y]).toEqual([b.width, b.height, b.y]);
  await fresh.click();
  const pair = page.getByRole("dialog", { name: "Best and new, larger" });
  await pair.getByRole("button", { name: "Flip (Space)" }).click();
  await expect(pair.getByRole("button", { name: "Show New" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Closer", exact: true }).click();
  await expect(card.getByText("Best", { exact: true })).toBeVisible();
  expect(state.sent.at(-1)).toMatchObject({ body: { step: 2, verdict: "closer" } });
  await expect(fresh).toHaveCount(0);
  expect(await place()).toEqual(making);

  // Another made the best, from its larger view; the mode changed meanwhile.
  await card.getByRole("button", { name: "Open #2 larger" }).click();
  const larger = page.getByRole("dialog", { name: "#2, larger" });
  await expect(larger.getByText("The model says closer.")).toBeVisible();
  await expect(larger).toContainText("The far end is gone.");
  await larger.getByRole("button", { name: "Make this the best" }).click();
  await expect(larger.getByText("Best", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Mode: Supervised" }).click();
  await page.getByRole("menuitem", { name: "Auto" }).click();
  await expect(card.getByRole("button", { name: "Mode: Auto" })).toBeVisible();

  // The end, the same after a reload: only the run's id is the thread's.
  state.run = now({ state: "ended", reason: "finished", best: 2, mode: "auto", ended_at: 9, steps: [...first, step(2, made[2], change), step(3, null, [added("mist")], { state: "failed", error: "out of memory" })],
    summary: { baseline: 0, candidate: 2, changes: [added("heavy_fog"), ...change], images: 4, seconds: 95, unsure: 1 } });
  await expect(card.getByText(/^4 images in .*, couldn't tell on 1$/)).toBeVisible();
  await page.reload();
  await expect(card.getByText("+heavy fog, +low visibility")).toBeVisible();
  // Nothing of it was taken for a new batch to comment on.
  await expect(page.getByText(/Your verdict on/)).toHaveCount(0);
  await card.getByRole("button", { name: "Use recipe" }).click();
  await expect(page.getByText("Using the prompt, settings and seed of #3")).toBeVisible();
  await card.getByRole("button", { name: "Continue from this" }).click();
  await expect(page.getByText("Continuing from #3")).toBeVisible();
});

test("the tiles follow the images' shape and the card's own width", async ({ page, request }) => {
  test.setTimeout(120_000);
  const state: RunState = { run: null, sent: [] };
  await answerRuns(page, state);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/generate?mode=conversation");
  await page.getByLabel("Prompt", { exact: true }).fill("street at night, fog");
  await page.getByLabel("Message", { exact: true }).fill("More fog");
  await page.getByRole("button", { name: "Experiment", exact: true }).click();
  await expect.poll(() => state.body).toBeTruthy();
  const made = await makeImages(request, state.body!, 3);
  let id = "", size = [832, 1216];
  const draw = () => experiment({ id, goal: "More fog", best: 1, state: "paused", reason: "user", steps: made.map((m, i) => step(i, { ...m, width: size[0], height: size[1] }, i ? [added(`fog_${i}`)] : [])) });
  state.begin = b => { id = b.id as string; return draw(); };
  await page.getByRole("button", { name: /^Run up to/ }).click();
  const list = page.getByRole("region", { name: "Experiment", exact: true }).getByRole("list", { name: "Images" });
  for (const [shape, wide, compact] of [[[832, 1216], 4, 2], [[1024, 1024], 3, 2], [[1216, 832], 2, 1]] as const) {
    size = [...shape];
    state.run = draw();
    for (const [width, columns] of [[1400, wide], [900, compact], [390, compact]] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.reload();
      await expect(list.getByRole("listitem")).toHaveCount(3);
      expect(await list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length), `${shape} at ${width}`).toBe(columns);
      const tile = (await list.getByRole("button").first().boundingBox())!;
      expect(tile.width / tile.height).toBeCloseTo(shape[0] / shape[1], 1);
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  }
});
