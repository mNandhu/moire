import { expect, test } from "@playwright/test";
import { API, imageByPath, viewerUrl } from "./helpers";

const FURINA = "furina_(genshin_impact)";
const characterApi = `${API}/tags/character?${new URLSearchParams({ tag: FURINA })}`;

test("an avatar is framed in the crop dialog, and Edit character edits the name in place", async ({
  page,
  request,
}) => {
  const before = await (await request.get(characterApi)).json();
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  try {
    // The viewer's pin opens the crop dialog on this image.
    await page.goto(viewerUrl(_id));
    await page.locator(`a[href="/characters/${FURINA}"]`).hover();
    await page.getByRole("button", { name: /^(Use as|Crop) .+'s avatar$/ }).click();
    const dialog = page.getByRole("dialog", { name: /^Avatar for / });
    const crop = dialog.getByRole("group", { name: "Avatar crop" });
    await expect(crop).toBeVisible();
    const zoom = dialog.getByRole("slider", { name: "Zoom" });
    const start = Number(await zoom.inputValue());
    await crop.focus();
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(start);
    await dialog.getByRole("button", { name: "Use as avatar" }).click();
    await expect(page.getByText(/^Avatar set for /)).toBeVisible();
    await expect(dialog).toBeHidden();
    const after = await (await request.get(characterApi)).json();
    expect(after.thumb_image_id).toBe(_id);
    expect(after.focus).toHaveLength(3);

    // Edit character: the name shows as text until its pencil is pressed.
    await page.goto(`/characters/${FURINA}`);
    await page.getByRole("banner").getByRole("button", { name: "Edit" }).click();
    const edit = page.getByRole("dialog", { name: "Edit character" });
    await expect(edit.getByRole("group", { name: "Avatar crop" })).toBeVisible();
    await expect(edit.getByRole("textbox", { name: "Name" })).toHaveCount(0);
    await edit.getByRole("button", { name: "Edit name" }).click();
    const name = edit.getByRole("textbox", { name: "Name" });
    await name.fill("E2E Furina");
    await name.press("Enter");
    await expect(edit.getByText("E2E Furina")).toBeVisible();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByRole("heading", { name: "E2E Furina" }).first()).toBeVisible();
  } finally {
    // As the other specs found it: its name, and no pinned avatar or framing
    // (nothing else pins one).
    await request.delete(`${API}/tags/thumbnail/${encodeURIComponent(FURINA)}`);
    await request.patch(characterApi, {
      data: { name: before.name ?? "", focus_x: "", focus_y: "", focus_size: "" },
    });
  }
});
