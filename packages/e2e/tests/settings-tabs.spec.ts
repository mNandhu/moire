import { expect, test } from "@playwright/test";

// Tabs that don't fit the row go under More, which names the open one.
test("Settings tabs past the row's width open from More", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/settings?section=tagging");
  const tabs = page.getByRole("navigation", { name: "Settings sections" });
  await expect(tabs.getByRole("button", { name: "Tagging" })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "About" })).toHaveCount(0);

  await page.getByRole("button", { name: "More settings" }).click();
  await page.getByRole("menuitem", { name: "About" }).click();
  await expect(page).toHaveURL(/section=about/);
  await expect(page.getByText(/^Version \d/)).toBeVisible();
  await expect(page.getByRole("button", { name: "More settings" })).toHaveText(/About/);
});

// Prompts holds three stores behind one Save; an old tab's link opens the
// section it moved into.
test("Settings Prompts saves its parts with one Save", async ({ page }) => {
  await page.goto("/settings?section=prompt-tags");
  await expect(page).toHaveURL(/section=prompts#prompt-tags$/);
  const tabs = page.getByRole("navigation", { name: "Settings sections" });
  await expect(tabs.getByRole("button", { name: "Prompts" })).toHaveAttribute("aria-current", "page");

  const save = page.getByRole("button", { name: "Save changes" });
  const positiveOnly = page.getByRole("checkbox", { name: /^Positive prompt only/ });
  await expect(positiveOnly).toBeVisible();
  await expect(save).toBeDisabled();
  const was = await positiveOnly.isChecked();

  // A setting and a list entry, in two stores, saved together.
  await page.getByText("Positive prompt only", { exact: true }).click();
  await page.getByLabel("Add boilerplate entries").fill("e2e_settings_probe");
  await page.getByLabel("Add boilerplate entries").press("Enter");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();

  await page.reload();
  await expect(positiveOnly).toBeChecked({ checked: !was });
  await expect(page.locator(`[aria-label="Boilerplate entries"]`).getByText("e2e_settings_probe")).toBeVisible();

  // Back as it was.
  await page.getByText("Positive prompt only", { exact: true }).click();
  await page.getByRole("button", { name: "Remove e2e_settings_probe" }).click();
  await save.click();
  await expect(save).toBeDisabled();
});
