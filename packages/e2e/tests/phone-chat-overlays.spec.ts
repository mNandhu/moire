import { expect, test, type Locator, type Page } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, resetLlm } from "./helpers";

test.beforeEach(async ({ request }) => { await connectFakeLlm(request); });
test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

const box = async (l: Locator) => (await l.boundingBox())!;

/** How far the open menu has moved away from where its trigger now is. */
async function gap(trigger: Locator, menu: Locator) {
  return (await box(menu)).y - (await box(trigger)).y;
}

async function inside(page: Page, l: Locator) {
  const b = await box(l);
  const { width, height } = page.viewportSize()!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(width);
  expect(b.y + b.height).toBeLessThanOrEqual(height);
}

test("phone chat: a short finished toast, output controls in line, menus that stay by their trigger", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 360, height: 660 });
  await page.goto("/generate?mode=conversation");
  const history = page.getByRole("region", { name: "Conversation history" });
  await page.getByLabel("Message", { exact: true }).fill("A smiling person in a garden");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const apply = page.getByRole("button", { name: "Apply changes" });
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  await apply.click();
  await page.getByRole("button", { name: "Recipe", exact: true }).click();
  await page.getByRole("complementary", { name: "Generation recipe" }).getByRole("spinbutton", { name: "Images", exact: true }).fill("2");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();

  const toast = page.getByRole("status", { name: "Generation complete" });
  await expect(toast).toContainText("2 images", { timeout: 90_000 });
  expect((await box(toast)).height).toBeLessThanOrEqual(42);
  await expect(toast.getByRole("button", { name: "Dismiss" })).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 6_000 });

  const review = page.getByRole("button", { name: "Review this one" }).first();
  const use = page.getByRole("button", { name: "Use image" }).first();
  const build = page.getByRole("button", { name: "Build from this" }).first();
  const choose = page.getByRole("group", { name: "Your verdict on #1" });
  const verdict = page.getByRole("button", { name: "Your verdict on #1" });
  for (const size of [{ width: 320, height: 640 }, { width: 360, height: 660 }, { width: 412, height: 915 }]) {
    await page.setViewportSize(size);
    const [r, u, b, dims] = await Promise.all([review, use, build, page.getByText(/^\d+ × \d+$/).first()].map(box));
    expect(r.height).toBeGreaterThanOrEqual(32);
    // Wrapped under the number (the narrowest phone), it starts where the column's other controls do.
    if (size.width === 320) expect(r.y).toBeGreaterThanOrEqual(dims.y + dims.height - 4);
    if (r.y >= dims.y + dims.height - 4) expect(Math.abs(r.x - b.x)).toBeLessThanOrEqual(1);
    // Use image: on its line, centred on it; else under it, in the same column.
    if (Math.abs(u.y + u.height / 2 - (r.y + r.height / 2)) > 2) {
      expect(u.y).toBeGreaterThanOrEqual(r.y + r.height - 2);
      expect(Math.abs(u.x - b.x)).toBeLessThanOrEqual(2);
    }
  }

  await page.setViewportSize({ width: 360, height: 660 });
  // Room to scroll either way: two outputs may not fill the log.
  await history.evaluate(el => {
    const inner = el.firstElementChild as HTMLElement;
    inner.style.paddingTop = "600px";
    inner.style.paddingBottom = "900px";
    el.scrollTop = el.scrollHeight;
  });
  // Then up from the end, as a hand would: one never scrolled up from its
  // end still follows it there.
  await page.waitForTimeout(100);
  await history.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 900; });
  const scrollBy = (dy: number) => history.evaluate((el, d) => { el.scrollTop += d; }, dy);

  await choose.getByRole("button", { name: "Something's off" }).click();
  // Opened low on the screen (where the header and composer, folded away
  // by the scroll up, have left it).
  await page.waitForTimeout(300);
  await scrollBy((await box(verdict)).y - 470);
  await verdict.click();
  const menu = page.getByRole("menu");
  await inside(page, page.getByRole("menuitem", { name: "Clear verdict" }));
  // Low on the screen it may be nudged over its trigger; scrolled up to the
  // middle it hangs just below again, and follows.
  await scrollBy(120);
  const trigger = await box(verdict);
  await expect.poll(() => gap(verdict, menu)).toBeCloseTo(trigger.height + 4, 0);
  await scrollBy(60);
  await expect.poll(() => gap(verdict, menu)).toBeCloseTo(trigger.height + 4, 0);
  // Its trigger scrolled out of sight: gone, not left floating.
  await scrollBy(350);
  await expect(menu).toHaveCount(0);

  const about = page.getByRole("button", { name: "About" });
  await scrollBy((await box(about)).y - 300);
  await about.click();
  const list = page.getByRole("listbox", { name: "About" });
  const popup = list.locator("..");
  const offset = await gap(about, popup);
  await scrollBy(50);
  await expect.poll(() => gap(about, popup)).toBeCloseTo(offset, 0);
  await page.getByRole("option", { name: "Light" }).click();
  await expect(about).toHaveText(/Light/);
  await about.click();
  await scrollBy(350);
  await expect(list).toHaveCount(0);

  await scrollBy((await box(verdict)).y - 300);
  await verdict.click();
  await page.getByRole("menuitem", { name: "Clear verdict" }).click();
  await expect(choose).toBeVisible();

  // A real history long enough to scroll, at its end: it holds still, so
  // does a menu opened there, and a small scroll up doesn't set it rocking.
  await history.evaluate(el => { Object.assign((el.firstElementChild as HTMLElement).style, { paddingTop: "", paddingBottom: "" }); });
  const queue = page.getByRole("button", { name: "Queue", exact: true });
  for (const last of [4, 6]) {
    await queue.click();
    await expect(page.getByLabel(`Select image #${last}`)).toBeVisible({ timeout: 60_000 });
  }
  const frames = (l: Locator) => l.evaluate(el => new Promise<number>(done => {
    const seen = new Set<string>();
    let n = 0;
    const tick = () => {
      const h = document.querySelector('[aria-label="Conversation history"]')!;
      seen.add(`${Math.round(el.getBoundingClientRect().y)}/${h.clientHeight}/${Math.round(h.scrollTop)}`);
      if (++n < 30) requestAnimationFrame(tick); else done(seen.size);
    };
    tick();
  }));
  for (const up of [0, 30]) {
    await history.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(500);
    await history.evaluate((el, d) => { el.scrollTop -= d; }, up);
    await page.waitForTimeout(500);
    expect(await frames(history)).toBe(1);
  }
  await history.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.getByRole("group", { name: "Your verdict on #5" }).getByRole("button", { name: "Works" }).click();
  const newest = page.getByRole("button", { name: "Your verdict on #5" });
  await newest.click();
  await page.waitForTimeout(500);
  expect(await frames(page.getByRole("menu"))).toBe(1);
});
