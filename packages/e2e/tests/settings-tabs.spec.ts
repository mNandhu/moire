import { expect, test } from "@playwright/test";

// On a phone the menu gives way to tabs; those that don't fit the row go
// under More, which names the open one.
test("Settings tabs past the row's width open from More", async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 800 });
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

// The page's own width counts, not the window's: beside an open sidebar a
// tablet has little of it.
test("Settings on a tablet keep every control on the page", async ({ page }) => {
  for (const section of ["llm", "tagging", "comfyui", "prompts"]) {
    await page.goto(`/settings?section=${section}`);
    await expect(page.locator("[data-sec]").first()).toBeVisible();
    for (const width of [768, 820, 1024, 1180]) {
      await page.setViewportSize({ width, height: 1000 });
      await expect.poll(() => page.locator("[data-sec]").evaluateAll((all) => all.flatMap((sec) => {
        const edge = sec.getBoundingClientRect().right;
        const out = [...sec.querySelectorAll("button, input, textarea")].filter((e) => e.getBoundingClientRect().width > 2 && e.getBoundingClientRect().right > edge);
        return [...(edge > window.innerWidth ? ["section"] : []), ...out.map((e) => e.getAttribute("aria-label") || e.textContent || e.tagName)];
      })), { message: `${section} at ${width}` }).toEqual([]);
    }
  }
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

// Wider, the sections are a menu; the open one lists its parts to jump to.
test("Settings menu opens a section at its top and jumps to a part", async ({ page }) => {
  await page.goto("/settings?section=tagging");
  const menu = page.getByRole("navigation", { name: "Settings sections" });
  await menu.getByRole("button", { name: "Prompts", exact: true }).click();
  await expect(page).toHaveURL(/section=prompts$/);
  await expect(page.getByRole("heading", { name: "Prompts", exact: true })).toBeInViewport();

  await menu.getByRole("button", { name: "Boilerplate" }).click();
  await expect(page).toHaveURL(/section=prompts#boilerplate$/);
  const heading = page.getByRole("heading", { name: "Boilerplate", exact: true });
  await expect(heading).toBeInViewport();
  // Clear of the sticky page header.
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(64);
});

// Unsaved on Prompts: a jump between its parts goes through; leaving asks,
// and Leave drops the edit rather than handing it to Tagging's Save.
test("Settings Prompts asks only on leaving, and Leave drops the edit", async ({ page }) => {
  await page.goto("/settings?section=prompts");
  const menu = page.getByRole("navigation", { name: "Settings sections" });
  const positiveOnly = page.getByRole("checkbox", { name: /^Positive prompt only/ });
  await expect(positiveOnly).toBeVisible();
  const was = await positiveOnly.isChecked();
  await page.getByText("Positive prompt only", { exact: true }).click();
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  await menu.getByRole("button", { name: "Boilerplate" }).click();
  await expect(page).toHaveURL(/section=prompts#boilerplate$/);
  await expect(page.getByText("Leave with unsaved changes?")).toBeHidden();

  await menu.getByRole("button", { name: "Tagging", exact: true }).click();
  await expect(page.getByText("Leave with unsaved changes?")).toBeVisible();
  await page.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/section=tagging$/);
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

  await menu.getByRole("button", { name: "Prompts", exact: true }).click();
  await expect(positiveOnly).toBeChecked({ checked: was });
});
