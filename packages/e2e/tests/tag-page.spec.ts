import { expect, test } from "@playwright/test";
import { API, viewOpened } from "./helpers";

// A tag's page and a character's share one component: its images show in the
// gallery's grid (masonry tiles, the zoom, the pin on hover).
test("a tag's page shows its images in the gallery grid, zooms, pins a cover and opens one", async ({
  page,
  request,
}) => {
  // Read, not assumed: Generate runs from other specs can carry the tag too.
  const n: number = (await (await request.get(`${API}/images/ids?q=solo`)).json()).ids.length;
  expect(n).toBeGreaterThanOrEqual(7);

  try {
    await page.goto("/tags/solo");
    await expect(page.getByRole("heading", { name: `Images · ${n}` })).toBeVisible();
    // The grid draws only the tiles near the view, so not always all n.
    const tiles = page.locator("[data-tile-index]");
    await expect(tiles.nth(1)).toBeVisible();

    // The grid flows round the sidebar: it starts beside it, and no tile
    // runs under it.
    const side = (await page.getByRole("complementary", { name: "Details" }).boundingBox())!;
    const sideBottom = side.y + side.height;
    const boxes = await tiles.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom };
      }),
    );
    expect(boxes.some((b) => b.top < sideBottom)).toBe(true);
    for (const b of boxes) expect(b.right <= side.x || b.top >= sideBottom || b.bottom <= side.y).toBe(true);

    // The zoom ends over the first row's last tile.
    const firstTop = Math.min(...boxes.map((b) => b.top));
    const rowRight = Math.max(...boxes.filter((b) => b.top - firstTop < 1).map((b) => b.right));
    const zoom = (await page.getByRole("button", { name: "Larger thumbnails" }).boundingBox())!;
    expect(Math.abs(zoom.x + zoom.width - rowRight)).toBeLessThan(2);

    // The gallery's zoom: larger thumbnails pack fewer, wider tiles.
    const before = (await tiles.first().boundingBox())!.width;
    await page.getByRole("button", { name: "Larger thumbnails" }).click();
    await expect.poll(async () => (await tiles.first().boundingBox())!.width).toBeGreaterThan(before);

    // The pin on hover makes it the tag's cover.
    await tiles.first().hover();
    await page.getByRole("button", { name: "Use as cover" }).first().click();
    await expect(page.getByRole("button", { name: "Unpin cover" })).toBeVisible();

    await tiles.nth(1).click();
    await viewOpened(page);
  } finally {
    await request.delete(`${API}/tags/thumbnail/solo`);
  }
});

test("a character's Open in gallery fills the search with their character chip", async ({ page }) => {
  await page.goto("/characters/furina_(genshin_impact)");
  await page.getByRole("banner").getByRole("link", { name: "Open in gallery" }).click();

  // The same term a search for them picks: `character:`, not their raw tags.
  await expect(page).toHaveURL(/[?&]q=character%3Afurina_%28genshin_impact%29(&|$)/);
  const remove = page.getByRole("button", { name: /^Remove furina/i });
  await expect(remove).toBeVisible();
  await expect(remove.locator("..")).toContainText("Character");
  await expect(page.locator("[data-tile-index]").first()).toBeVisible();
});

test("a best-scored image is pinned as a tag's cover from Best of", async ({ page, request }) => {
  const { ids } = (await (await request.get(`${API}/images/ids?q=solo`)).json()) as { ids: string[] };
  const image = `${API}/images/${encodeURIComponent(ids[0])}`;
  const before = ((await (await request.get(image)).json()) as { score: number | null }).score;
  try {
    expect((await request.post(`${image}/score`, { data: { score: 5 } })).ok()).toBe(true);
    await page.goto("/tags/solo");
    const best = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Best of/ }) });
    await best.getByRole("button", { name: "Score 5" }).first().hover();
    await best.getByRole("button", { name: "Use as cover" }).first().click();
    await expect(best.getByRole("button", { name: "Unpin cover" })).toBeVisible();
  } finally {
    await request.delete(`${API}/tags/thumbnail/solo`);
    await request.post(`${image}/score`, { data: { score: before } });
  }
});

test("the Tags page offers Untagged only when it isn't the same images as Missing AI tags", async ({ page }) => {
  let noTags = 7;
  await page.route("**/api/v1/ai/coverage*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), untagged: 7, no_tags: noTags } });
  });
  await page.goto("/tags");
  await expect(page.getByText("7 images not AI-tagged")).toBeVisible();
  await expect(page.getByText("Untagged", { exact: true })).toHaveCount(0);
  noTags = 3;
  await page.reload();
  await expect(page.getByText("3 images with no AI or manual tags")).toBeVisible();
});
