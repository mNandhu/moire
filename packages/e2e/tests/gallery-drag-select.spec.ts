import { expect, test, type Page } from "@playwright/test";

const tile = (i: number) => `[data-tile-index="${i}"]`;

async function center(page: Page, i: number) {
  const box = await page.locator(tile(i)).boundingBox();
  if (!box) throw new Error(`tile ${i} has no box`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, from: number, to: number) {
  const a = await center(page, from);
  const b = await center(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

/** Ids of the selected tiles on screen, sorted. */
const selectedIds = (page: Page) =>
  page
    .locator("[data-tile-id]")
    .evaluateAll((els) =>
      els
        .filter((el) => el.querySelector('button[aria-label="Deselect"]'))
        .map((el) => el.getAttribute("data-tile-id") ?? "")
        .sort(),
    );

/** Indexes of the unselected tiles on screen, in order. */
const unselectedIndexes = (page: Page) =>
  page
    .locator("[data-tile-index]")
    .evaluateAll((els) =>
      els
        .filter((el) => el.querySelector('button[aria-label="Select"]'))
        .map((el) => Number(el.getAttribute("data-tile-index")))
        .sort((a, b) => a - b),
    );

test("dragging across the gallery selects the tiles under it, and a drag from a selected tile takes them back out", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tile(1))).toBeVisible();

  // Out of selection mode: the drag turns it on with the tiles it crossed,
  // and the release doesn't open the image it ended on.
  await drag(page, 0, 1);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Done selecting" })).toBeVisible();
  for (const i of [0, 1]) {
    await expect(page.locator(tile(i)).getByRole("button", { name: "Deselect" })).toBeVisible();
  }
  const picked = await selectedIds(page);
  expect(picked.length).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("button", { name: `${picked.length} selected` })).toBeVisible();

  // Escape mid-drag puts the selection back, checked while the button is
  // still down, and the release after it changes nothing.
  const [u] = await unselectedIndexes(page);
  expect(u).toBeDefined();
  const from = await center(page, u);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 4 });
  await expect.poll(() => selectedIds(page)).not.toEqual(picked);
  await page.keyboard.press("Escape");
  await expect.poll(() => selectedIds(page)).toEqual(picked);
  await page.mouse.up();
  await expect.poll(() => selectedIds(page)).toEqual(picked);
  await expect(page.getByRole("button", { name: "Done selecting" })).toBeVisible();

  // The same on a selected tile, released on that tile: its click must not
  // take the tile back out after Escape restored it.
  const c = await center(page, 0);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 20, c.y + 20, { steps: 4 });
  await expect(page.locator(tile(0)).getByRole("button", { name: "Select", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => selectedIds(page)).toEqual(picked);

  // Starting on a selected tile removes.
  await drag(page, 0, 1);
  for (const i of [0, 1]) {
    await expect(page.locator(tile(i)).getByRole("button", { name: "Select", exact: true })).toBeVisible();
  }

  // A plain click still toggles one tile.
  await page.locator(tile(0)).click();
  await expect(page.locator(tile(0)).getByRole("button", { name: "Deselect" })).toBeVisible();
});
