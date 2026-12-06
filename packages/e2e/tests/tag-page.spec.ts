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
