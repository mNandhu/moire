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

const selectedCount = (page: Page) =>
  page.getByRole("button", { name: /^\d+ selected$/ }).textContent().then((t) => Number.parseInt(t ?? "", 10));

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
  const picked = await selectedCount(page);
  expect(picked).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("button", { name: "Deselect" })).toHaveCount(picked);

  // Escape mid-drag puts the selection back.
  const a = await center(page, 0);
  await page.mouse.move(a.x + 300, a.y + 300);
  await page.mouse.down();
  await page.mouse.move(a.x, a.y, { steps: 8 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Deselect" })).toHaveCount(picked);

  // Starting on a selected tile removes.
  await drag(page, 0, 1);
  for (const i of [0, 1]) {
    await expect(page.locator(tile(i)).getByRole("button", { name: "Select", exact: true })).toBeVisible();
  }

  // A plain click still toggles one tile.
  await page.locator(tile(0)).click();
  await expect(page.locator(tile(0)).getByRole("button", { name: "Deselect" })).toBeVisible();
});
