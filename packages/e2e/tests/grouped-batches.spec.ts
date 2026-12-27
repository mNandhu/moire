import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, imageById, inBatchRow, viewOpened } from "./helpers";

// The gallery with Group batches on. Runs after generate-run.spec.ts, which
// tests the built-in workflow and sets the output folder the batches land in.

const tiles = "[data-tile-index]";
const fileName = (id: string) => id.split(/[\\/]/).pop()!;
const idOf = (page: Page, index: number) => page.locator(`[data-tile-index="${index}"]`).getAttribute("data-tile-id");
const openId = (page: Page) => decodeURIComponent(new URL(page.url()).pathname).replace(/^\/image\//, "");
const scrollTop = (page: Page) =>
  page.locator(tiles).first().evaluate((el) => el.closest(".overflow-auto")!.scrollTop);

/** Queue `count` images of one prompt and wait for them in the library. */
async function makeBatch(request: APIRequestContext, prompt: string, count: number): Promise<{ id: number; images: string[] }> {
  const res = await request.post(`${API}/generate/batches`, { data: { base: prompt, count } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { _id } = (await res.json()) as { _id: number };
  let images: string[] = [];
  await expect
    .poll(
      async () => {
        const b = await (await request.get(`${API}/generate/batches/${_id}`)).json();
        const outs = (b.requests as { outputs: { image_id: string; in_library: boolean }[] }[]).flatMap((q) => q.outputs);
        images = outs.filter((o) => o.in_library).map((o) => o.image_id);
        return images.length;
      },
      { timeout: 60_000, intervals: [500] },
    )
    .toBe(count);
  return { id: _id, images };
}

let older: { id: number; images: string[] };
let newer: { id: number; images: string[] };

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  older = await makeBatch(request, "1girl, lighthouse, grouped", 2);
  newer = await makeBatch(request, "1girl, harbor, grouped", 3);
});

/** The gallery grouped, newest batches first, as its first two tiles. */
async function openGrouped(page: Page) {
  await page.goto("/?group=1");
  await expect(page.locator('[data-tile-index="0"]').getByRole("img", { name: "3 variations in this batch" })).toBeVisible();
  await expect(page.locator('[data-tile-index="1"]').getByRole("img", { name: "2 variations in this batch" })).toBeVisible();
  expect(newer.images).toContain(await idOf(page, 0));
  expect(older.images).toContain(await idOf(page, 1));
}

test("a batch's tile opens in the whole grouped list, which the arrows walk past it", async ({ page }) => {
  await openGrouped(page);
  const heads = [await idOf(page, 0), await idOf(page, 1), await idOf(page, 2)];
  await page.locator('[data-tile-index="0"]').click();
  await viewOpened(page);
  expect(new URL(page.url()).searchParams.get("group_id")).toBeNull();
  expect(openId(page)).toBe(heads[0]);
  // The feed row has a tile per batch; the open one's images are in its own.
  const feedRow = page.getByRole("navigation", { name: "Filmstrip", exact: true });
  await expect(page.getByRole("navigation", { name: "Batch filmstrip" }).getByRole("button")).toHaveCount(3);
  await expect(feedRow.getByRole("button", { name: fileName(heads[1]!), exact: true })).toBeVisible();
  for (const next of [heads[1], heads[2]]) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => openId(page)).toBe(next);
  }
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => openId(page)).toBe(heads[1]);

  // Down into that batch, up back to its tile, and Back to the grouped view.
  const batchRow = page.getByRole("navigation", { name: "Batch filmstrip" });
  await expect(batchRow.getByRole("button")).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => new URL(page.url()).searchParams.get("group_id")).toBe(`batch:${older.id}`);
  await inBatchRow(page);
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => openId(page)).toBe(older.images.find((i) => i !== heads[1]));
  await expect(batchRow.getByRole("button", { name: fileName(openId(page)), exact: true })).toHaveAttribute("aria-current", "true");
  await expect(feedRow.getByRole("button", { name: fileName(heads[1]!), exact: true })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => openId(page)).toBe(heads[1]);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/\?group=1$/);
  expect(await idOf(page, 0)).toBe(heads[0]);
});

test("with batches in the feed row, the arrows walk a batch's images, then on past it", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("moire.imageView.batches", "feed"));
  await openGrouped(page);
  const [first, second, third] = [await idOf(page, 0), await idOf(page, 1), await idOf(page, 2)];
  await page.locator('[data-tile-index="0"]').click();
  await viewOpened(page);
  const feedRow = page.getByRole("navigation", { name: "Filmstrip", exact: true });
  for (const id of [...newer.images, ...older.images]) {
    await expect(feedRow.getByRole("button", { name: fileName(id), exact: true })).toBeVisible();
  }
  const seen = [openId(page)];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => openId(page)).not.toBe(seen[seen.length - 1]);
    seen.push(openId(page));
  }
  expect(seen[0]).toBe(first);
  expect(new Set(seen.slice(0, 3))).toEqual(new Set(newer.images));
  expect(seen[3]).toBe(second);
  expect(new Set(seen.slice(3, 5))).toEqual(new Set(older.images));
  expect(seen[5]).toBe(third);
});

test("a tile pages down opens from the loaded list, and Back returns to its place", async ({ page }) => {
  // One batch's members may be read, and pages of the feed not here yet.
  const lists: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (!/\/images(\/groups)?$/.test(url.pathname)) return;
    if (!url.searchParams.has("gen_batch") && !url.searchParams.has("group_id")) lists.push(url.pathname + url.search);
  });
  await openGrouped(page);
  const deep = page.locator('[data-tile-index="75"]');
  await page.locator(tiles).first().hover();
  await expect
    .poll(async () => {
      if (!(await deep.count())) await page.mouse.wheel(0, 1500);
      return deep.count();
    })
    .toBe(1);
  await deep.scrollIntoViewIfNeeded();
  const [id, after] = [await idOf(page, 75), await idOf(page, 76)];
  const top = await scrollTop(page);
  expect(top).toBeGreaterThan(0);
  const loaded = lists.splice(0);
  expect(loaded.length).toBeGreaterThan(0);
  await deep.click();
  await viewOpened(page);
  expect(openId(page)).toBe(id);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => openId(page)).toBe(after);
  expect(lists.filter((l) => loaded.includes(l) || !l.includes("cursor="))).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/\?group=1$/);
  await expect(page.locator('[data-tile-index="75"]')).toBeVisible();
  expect(Math.abs((await scrollTop(page)) - top)).toBeLessThan(5);
});

test("pointing at a batch's tile, 0-5 and X act on the one image it shows", async ({ page, request }) => {
  const [cover, ...rest] = await (async () => {
    await openGrouped(page);
    const head = (await idOf(page, 0))!;
    return [head, ...newer.images.filter((i) => i !== head)];
  })();
  const scoreOf = async (id: string) => (await imageById(request, id)).score ?? 0;
  const quarantined = async (id: string) =>
    !!(await (await request.get(`${API}/images/${encodeURIComponent(id)}`)).json()).quarantined;
  const tile = page.locator('[data-tile-index="0"]');
  try {
    await tile.hover();
    await page.keyboard.press("4");
    await expect.poll(() => scoreOf(cover)).toBe(4);
    for (const id of rest) expect(await scoreOf(id)).toBe(0);
    await page.keyboard.press("4");
    await expect.poll(() => scoreOf(cover)).toBe(0);

    // Resting on it cycles through the batch: the keys follow the picture.
    await expect.poll(() => tile.getAttribute("data-shown-id"), { timeout: 10_000, intervals: [50] }).not.toBe(cover);
    await page.keyboard.press("5");
    await expect.poll(async () => (await Promise.all(rest.map(scoreOf))).sort()).toEqual([0, 5]);
    expect(await scoreOf(cover)).toBe(0);

    await expect.poll(() => tile.getAttribute("data-shown-id"), { timeout: 10_000, intervals: [50] }).not.toBe(cover);
    await page.keyboard.press("x");
    await expect(tile.getByRole("img", { name: "2 variations in this batch" })).toBeVisible();
    await expect.poll(async () => (await Promise.all(rest.map(quarantined))).filter(Boolean).length).toBe(1);
    expect(await quarantined(cover)).toBe(false);

    // Down to its last image, then gone: the next batch is first. The keys
    // wait for the next image to be the one on screen.
    const nextShown = () =>
      expect
        .poll(async () => {
          const id = (await tile.getAttribute("data-shown-id"))!;
          return newer.images.includes(id) && !(await quarantined(id));
        }, { intervals: [50] })
        .toBe(true);
    await nextShown();
    await page.keyboard.press("x");
    await expect(tile.getByRole("img", { name: /variations in this batch/ })).toHaveCount(0);
    await expect(tile).toHaveAttribute("data-tile-id", new RegExp(newer.images.map(fileName).join("|")));
    await expect.poll(async () => (await Promise.all(newer.images.map(quarantined))).filter(Boolean).length).toBe(2);
    await nextShown();
    await page.keyboard.press("x");
    await expect.poll(() => idOf(page, 0).then((id) => older.images.includes(id!))).toBe(true);
    await expect.poll(async () => (await Promise.all(newer.images.map(quarantined))).filter(Boolean).length).toBe(3);
    // Ungrouped, the same images are gone and nothing else is.
    await page.getByRole("button", { name: "Group batches" }).click();
    await expect.poll(async () => older.images.includes((await idOf(page, 0))!)).toBe(true);
  } finally {
    for (const id of newer.images) {
      await request.post(`${API}/images/${encodeURIComponent(id)}/quarantine`, { data: { quarantined: false } });
      await request.post(`${API}/images/${encodeURIComponent(id)}/score`, { data: { score: 0 } });
    }
  }
});

test("a batch's cover quarantined leaves its tile in place, and the next visit has the server's order", async ({ page, request }) => {
  await openGrouped(page);
  const cover = (await idOf(page, 0))!;
  const quarantine = (id: string, on: boolean) =>
    request.post(`${API}/images/${encodeURIComponent(id)}/quarantine`, { data: { quarantined: on } });
  try {
    await page.locator('[data-tile-index="0"]').hover();
    await page.keyboard.press("x");
    await expect(page.locator('[data-tile-index="0"]').getByRole("img", { name: "2 variations in this batch" })).toBeVisible();
    const next = (await idOf(page, 0))!;
    expect(newer.images.filter((i) => i !== cover)).toContain(next);
    // Off to another page and back: read again, though it was read just now.
    await page.getByRole("link", { name: "Discover" }).click();
    // Shown, not only in the address: until then the gallery is still open,
    // and going back reads nothing.
    await expect(page.getByRole("button", { name: "Shuffle", exact: true })).toBeVisible();
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === `${API}/images/groups`);
    await page.goBack();
    await read;
    await expect(page.locator(`[data-tile-id="${next}"]`)).toHaveCount(1);
    // Taken back, the cover is the batch's again, in its place.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator('[data-tile-index="0"]').getByRole("img", { name: "3 variations in this batch" })).toBeVisible();
    expect(await idOf(page, 0)).toBe(cover);
  } finally {
    await quarantine(cover, false);
  }
});

test("a batch the sensitivity filter hides is not called rejected", async ({ page, request }) => {
  const card = () => page.locator(`a[href="/generations/${newer.id}"]`);
  try {
    // Not AI-tagged, so of unknown level: past any maximum.
    expect((await request.post(`${API}/sensitivity`, { data: { max_level: "general" } })).ok()).toBeTruthy();
    await page.goto("/generations");
    await expect(card()).toContainText("Hidden");
    await expect(card()).toContainText("3 images");
    await expect(card()).not.toContainText(/rejected/i);
  } finally {
    await request.post(`${API}/sensitivity`, { data: { max_level: null } });
  }
  for (const id of older.images) {
    await request.post(`${API}/images/${encodeURIComponent(id)}/quarantine`, { data: { quarantined: true } });
  }
  try {
    await page.goto("/generations");
    await expect(page.locator(`a[href="/generations/${older.id}"]`)).toContainText("2 rejected");
    await expect(card()).not.toContainText(/rejected|Hidden/);
  } finally {
    for (const id of older.images) {
      await request.post(`${API}/images/${encodeURIComponent(id)}/quarantine`, { data: { quarantined: false } });
    }
  }
});
