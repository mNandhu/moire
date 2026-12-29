import { expect, test } from "@playwright/test";
import { API } from "./helpers";

test("New character: identity tags complete from the library's tags", async ({ page }) => {
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });

  const add = dialog.getByLabel("Add identity tag");
  await add.fill("sol");
  const option = dialog.getByRole("option").filter({ hasText: "solo" }).first();
  await expect(option).toBeVisible();
  await option.getByRole("button").click();

  await expect(dialog.getByRole("button", { name: "Remove solo" })).toBeVisible();
  await expect(add).toHaveValue("");
  // Taken now: not offered again.
  await add.fill("sol");
  await expect(dialog.getByRole("option").filter({ hasText: /^solo/ })).toHaveCount(0);

  await add.fill("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
});

test("Tag suggestions: the arrows keep the highlighted row in view", async ({ page }) => {
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });

  const add = dialog.getByLabel("Add identity tag");
  await add.fill("a");
  const options = dialog.getByRole("option");
  await expect(options.first()).toBeVisible();
  // Rows with descriptions or covers overflow the list; these short ones
  // fit, so squeeze it until only a couple show.
  await page.addStyleTag({ content: '[role="listbox"] { max-height: 4.5rem !important; }' });
  const count = await options.count();
  expect(count).toBeGreaterThan(3);
  for (let i = 1; i < count; i++) await add.press("ArrowDown");
  const selected = dialog.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toBeInViewport();
  await expect(options.first()).not.toBeInViewport();

  await add.fill("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("New character: a pasted link is taken as a picture, a private address refused", async ({ page }) => {
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });

  const tagField = dialog.getByLabel("Tag", { exact: true });
  await tagField.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, "http://10.0.0.1/a.png");
  // Sent to the tagger (and refused: a private address), not typed in.
  await expect(page.getByText("Couldn't fetch a picture from that link", { exact: false })).toBeVisible();
  await expect(tagField).toHaveValue("");
  // Kept in its own box to fix; Escape clears that, not the dialog.
  const link = dialog.getByLabel("Picture link");
  await expect(link).toHaveValue("http://10.0.0.1/a.png");
  await link.press("Escape");
  await expect(link).toHaveValue("");
  await expect(dialog).toBeVisible();
  // Typed there, Enter sends it.
  await link.fill("http://10.0.0.1/b.png");
  const sent = page.waitForRequest((r) => r.url().endsWith("/ai/tag-image-url"));
  await link.press("Enter");
  expect((await sent).postDataJSON()).toEqual({ url: "http://10.0.0.1/b.png" });
});

test("New character: a picture dropped anywhere on the panel is tagged", async ({ page }) => {
  await page.route("**/api/v1/ai/tag-image", (route) =>
    route.fulfill({ json: { character_tags: [["e2e_dropped", 0.9]], identity: ["red_hair"], outfit: ["scarf"] } }),
  );
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });
  await expect(dialog.getByRole("button", { name: "Fill tags from a picture" })).toBeVisible();

  await dialog.getByText("Default outfit", { exact: true }).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(dialog.getByLabel("Tag", { exact: true })).toHaveValue("e2e_dropped");
  await expect(dialog.getByRole("button", { name: "Remove red_hair" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove scarf" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tags from this picture, choose another" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("New character: each field says what it is for", async ({ page }) => {
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });
  for (const field of ["Tag", "Name", "Character LoRA", "Also tagged as", "Identity", "Default outfit"]) {
    await expect(dialog.getByRole("button", { name: `About ${field}:` })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "About Identity:" }).hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "twintails" })).toBeVisible();
  // Tab still goes from field to field.
  await dialog.getByLabel("Tag", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("New character: a typed identity tag is kept without Enter", async ({ page }) => {
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });

  await dialog.getByLabel("Add identity tag").fill("red hair");
  await dialog.getByLabel("Name", { exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Remove red_hair" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("Generate: a character's Edit tags dialog opens their page", async ({ page, request }) => {
  // A hand-made character (the fixture images carry the tag); 409 when made already.
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "frieren", name: "Frieren" } });
  expect([200, 409]).toContain(made.status());
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["frieren"],
    prompt: "1girl",
  });
  await page.goto("/generate");
  await page.getByRole("button", { name: "Edit tags" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("link", { name: "Open character page" }).click();
  await expect(page).toHaveURL(/\/characters\/frieren$/);
  await expect(dialog).toHaveCount(0);
});

test("Generate: a picked character that isn't one says so, not Loading for good", async ({ page, request }) => {
  // A name no character has (one saved before it changed, or since deleted).
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["nobody_(nowhere)"],
    prompt: "1girl",
  });
  await page.goto("/generate");
  const notFound = page.getByText("Not found", { exact: true });
  await expect(notFound).toBeVisible();
  // Queue settles on a reason, never Loading character. Which one depends
  // on whether ComfyUI is ready yet (a run test, an output folder), so the
  // spec holds run alone or after the others.
  const run = page.getByRole("button", {
    name: /^(Character not found|Waiting for ComfyUI|Run the test first|Set the output folder)$/,
  });
  await expect(run).toBeDisabled();
  const json = async (path: string) => (await request.get(`${API}/generate/${path}`)).json();
  const [status, generators, settings] = await Promise.all([json("status"), json("generators"), json("comfyui")]);
  const builtin = generators.find((g: { _id: string }) => g._id === "builtin");
  if (status.connected && builtin?.ready && settings.output_library_id) {
    // Nothing else in the way: the character is.
    await expect(page.getByRole("button", { name: "Character not found" })).toBeDisabled();
  }
  await expect(page.getByRole("button", { name: "Loading character" })).toHaveCount(0);

  await page.getByRole("button", { name: "Remove character" }).click();
  await expect(notFound).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Character not found" })).toHaveCount(0);
});

test("New character: another tag of theirs is offered, and merged into the new page", async ({ page, request }) => {
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "e2e_ayaka_(springbloom)" } });
  expect([200, 409]).toContain(made.status());
  await page.goto("/tags");
  await page.getByRole("button", { name: "New character" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });
  await dialog.getByLabel("Tag", { exact: true }).fill("e2e_ayaka");
  await dialog.getByRole("button", { name: "e2e ayaka (springbloom)", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Remove e2e_ayaka_(springbloom)" })).toBeVisible();
  await dialog.getByRole("button", { name: "Make character" }).click();
  await expect(dialog).toHaveCount(0);

  // One page for both, by either tag.
  const got = await (await request.get(`${API}/tags/character?${new URLSearchParams({ tag: "e2e_ayaka_(springbloom)" })}`)).json();
  expect([got.tag, got.merged]).toEqual(["e2e_ayaka", ["e2e_ayaka_(springbloom)"]]);
  await page.getByRole("button", { name: /^Edit/ }).first().click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Unmerge" })).toBeVisible();
});
