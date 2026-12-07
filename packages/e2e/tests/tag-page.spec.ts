import { expect, test } from "@playwright/test";
import { API, viewOpened } from "./helpers";

// A tag's page and a character's share one component: its images show in the
// gallery's grid (masonry tiles, the zoom, the pin on hover).
test("a tag's page shows its images in the gallery grid, zooms, pins a cover and opens one", async ({
  page,
  request,
}) => {
  // Read, not assumed: Generate runs from other specs can carry the tag too.
  const n: number = (await (await request.get(`${API}/images/ids?tags=any%3Asolo`)).json()).ids.length;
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
  await expect(page).toHaveURL(/[?&]character=furina_%28genshin_impact%29(&|$)/);
  await expect(page).not.toHaveURL(/[?&]tags=/);
  const remove = page.getByRole("button", { name: /^Remove furina/i });
  await expect(remove).toBeVisible();
  await expect(remove.locator("..")).toContainText("Character");
  await expect(page.locator("[data-tile-index]").first()).toBeVisible();
});
