import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, imageByPath } from "./helpers";

const FROM = "e2e_merge_from";
const INTO = "e2e_merge_into";
// Two filler images carry FROM by hand, one INTO; nothing else reads them.
const FILLERS = ["filler/filler_117.png", "filler/filler_118.png", "filler/filler_119.png"];

async function tagByHand(request: APIRequestContext, part: string, tag: string): Promise<string> {
  const { _id } = await imageByPath(request, part);
  const res = await request.post(`${API}/tags/apply/${encodeURIComponent(_id)}`, { data: [tag] });
  expect(res.ok()).toBeTruthy();
  return _id;
}

async function makeCharacter(request: APIRequestContext, tag: string) {
  const res = await request.patch(`${API}/tags/character?${new URLSearchParams({ tag })}`, {
    data: { kind: "character" },
  });
  expect(res.ok()).toBeTruthy();
}

test.afterAll(async ({ request }) => {
  // Leave the fillers and the character list as the other specs expect them.
  for (const tag of [FROM, INTO]) await request.post(`${API}/tags/characters/unmerge`, { data: { tag } });
  for (const part of FILLERS) {
    const { _id } = await imageByPath(request, part);
    await request.post(`${API}/tags/remove/${encodeURIComponent(_id)}`, {
      data: [`manual:${FROM}`, `manual:${INTO}`],
    });
  }
  for (const tag of [FROM, INTO])
    await request.patch(`${API}/tags/character?${new URLSearchParams({ tag })}`, { data: { kind: "" } });
  // Gone from the character list before the next spec: Discover features a
  // random character and shows no banner for one without images.
  await expect
    .poll(async () => {
      const listed = await (await request.get(`${API}/tags/characters`)).json();
      return listed.filter((c: { tag: string }) => c.tag === FROM || c.tag === INTO).length;
    })
    .toBe(0);
});

test("a character merges into another from Edit character", async ({ page, request }) => {
  await tagByHand(request, FILLERS[0], FROM);
  await tagByHand(request, FILLERS[1], FROM);
  await tagByHand(request, FILLERS[2], INTO);
  await makeCharacter(request, FROM);
  await makeCharacter(request, INTO);

  await page.goto(`/characters/${FROM}`);
  await expect(page.getByText("2 images", { exact: false }).first()).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit character" });
  await dialog.getByRole("button", { name: "Merge into" }).click();
  await dialog.getByRole("option").filter({ hasText: "e2e merge into" }).click();

  const confirm = page.getByRole("dialog", { name: "Merge e2e merge from into e2e merge into?" });
  await expect(confirm.getByText(/^2 images and e2e merge from's outfits move to e2e merge into\./)).toBeVisible();
  await confirm.getByRole("button", { name: "Merge", exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/characters/${INTO}$`));
  await expect(page.getByText("Merged e2e merge from into e2e merge into")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Images · 3" })).toBeVisible();
  const listed = await (await request.get(`${API}/tags/characters`)).json();
  expect(listed.map((c: { tag: string }) => c.tag)).not.toContain(FROM);

  // Make main turns it round: the merged page becomes the main one.
  await page.getByRole("banner").getByRole("button", { name: "Edit" }).click();
  await expect(dialog.getByText("Merged into e2e merge into")).toBeVisible();
  await dialog.getByRole("listitem").filter({ hasText: "e2e merge from" }).getByRole("button", { name: "Make main" }).click();
  await expect(page).toHaveURL(new RegExp(`/characters/${FROM}$`));
  await expect(page.getByText("e2e merge from is the main page now")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Images · 3" })).toBeVisible();

  // Unmerge splits the other off again.
  await page.getByRole("banner").getByRole("button", { name: "Edit" }).click();
  await expect(dialog.getByText("Merged into e2e merge from")).toBeVisible();
  await dialog.getByRole("listitem").filter({ hasText: "e2e merge into" }).getByRole("button", { name: "Unmerge" }).click();
  await expect(page.getByText("Unmerged e2e merge into")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Unmerge" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Images · 2" })).toBeVisible();
  const after = (await (await request.get(`${API}/tags/characters`)).json()).map((c: { tag: string }) => c.tag);
  expect(after).toContain(FROM);
  expect(after).toContain(INTO);
});
