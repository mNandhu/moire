import { expect, test, type Page } from "@playwright/test";
import { API } from "./helpers";

// docs/dev/e2e-scenarios.md, "Generate: Tags by part, Clear and Undo".

const START = "1girl, red hair, blue eyes";

async function openBoard(page: Page) {
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  await prompt.fill(START);
  const board = page.getByLabel("Prompt board");
  await expect(board.getByRole("button", { name: "Remove red hair" })).toBeVisible();
  return { prompt, board };
}

async function clearHair(page: Page, board: ReturnType<Page["getByLabel"]>) {
  await board.getByText("Hair", { exact: true }).hover();
  await board.getByRole("button", { name: "Clear Hair" }).click();
  await expect(page.getByText("Cleared Hair")).toBeVisible();
}

test("Undo leaves text typed since untouched", async ({ page }) => {
  const { prompt, board } = await openBoard(page);
  await clearHair(page, board);

  await prompt.press("ControlOrMeta+End");
  await prompt.pressSequentially(", smile");
  await expect(prompt).toHaveValue(/smile/);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(prompt).toHaveValue(/smile/);
  await expect(prompt).not.toHaveValue(/red hair/);
});

test("Clear takes the box's tags out, and Undo on an untouched Prompt restores it exactly", async ({ page }) => {
  const { prompt, board } = await openBoard(page);
  await clearHair(page, board);
  // Only the Hair box's tags leave.
  await expect(prompt).not.toHaveValue(/red hair/);
  await expect(prompt).toHaveValue(/1girl/);
  await expect(prompt).toHaveValue(/blue eyes/);
  await expect(board.getByRole("button", { name: "Remove red hair" })).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(prompt).toHaveValue(START);
});

test("after the toast expires there is no Undo and Clear stays", async ({ page }) => {
  await page.clock.install();
  const { prompt, board } = await openBoard(page);
  await clearHair(page, board);

  // Run the clock until the toast goes, however long it is meant to last.
  await expect
    .poll(async () => {
      await page.clock.runFor(1_000);
      return page.getByText("Cleared Hair").count();
    })
    .toBe(0);
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(prompt).not.toHaveValue(/red hair/);
});

test("Clear then Undo with a character and outfit", async ({ page, request }) => {
  // A hand-made character (the fixture images carry the tag); 409 on a retry.
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "frieren", name: "Frieren" } });
  expect([200, 409]).toContain(made.status());
  // Wearing an outfit whose earrings were already struck and with a scarf
  // added for this batch.
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["frieren"],
    prompt: "1girl, smile",
    outfits: {
      frieren: {
        id: "e2e",
        name: "Robe",
        tags: ["white_capelet", "black_pantyhose", "earrings", "scarf"],
        dropped: ["earrings"],
        added: ["scarf"],
      },
    },
  });
  await page.goto("/generate");
  const board = page.getByLabel("Prompt board");
  const worn = (tag: string) => board.getByRole("button", { name: `Remove ${tag}` });
  const struck = (tag: string) => board.getByRole("button", { name: `Bring back ${tag}` });
  await expect(worn("white capelet")).toBeVisible();
  await expect(worn("scarf")).toBeVisible();
  await expect(struck("earrings")).toBeVisible();

  await board.getByText("Attire", { exact: true }).hover();
  await board.getByRole("button", { name: "Clear Attire" }).click();
  await expect(struck("white capelet")).toBeVisible();
  await expect(struck("black pantyhose")).toBeVisible();
  await expect(board.getByText("scarf", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(worn("white capelet")).toBeVisible();
  await expect(worn("black pantyhose")).toBeVisible();
  await expect(worn("scarf")).toBeVisible();
  await expect(struck("earrings")).toBeVisible();
});

test("a part keeps a character's and a LoRA's tags apart from the Prompt's, and says who else sends one", async ({ page, request }) => {
  const made = await request.post(`${API}/tags/characters`, { data: { tag: "frieren", name: "Frieren" } });
  expect([200, 409]).toContain(made.status());
  await page.addInitScript((draft) => localStorage.setItem("moire.generate.draft", JSON.stringify(draft)), {
    characters: ["frieren"],
    prompt: "1girl, smile, gloves, (white capelet:1.1), short hair, shiny hair, (flat color:1.1), (e2e_word:1.1)",
    outfits: { frieren: { id: "e2e", name: "Robe", tags: ["white_capelet", "black_pantyhose", "earrings", "scarf", "long_sleeves", "brown_belt", "striped_shirt"], dropped: ["earrings"] } },
    loras: [{ name: "flat_color_xl.safetensors", strength: 0.8, preset: { id: "e2e", text: "flat color, e2e_word" } }],
  });
  await page.goto("/generate");
  const board = page.getByLabel("Prompt board");
  const hers = board.getByRole("group", { name: "From Frieren" }).filter({ hasText: "scarf" });
  await expect(hers.getByRole("button", { name: "Remove white capelet" })).toBeVisible();
  await expect(hers.getByText("gloves")).toHaveCount(0);
  await expect(board.getByText("Prompt", { exact: true }).first()).toBeVisible();

  // Hovered, the Prompt's own chip says who else sends it, wherever it is.
  await board.getByRole("button", { name: "Remove e2e_word" }).hover();
  await expect(page.getByRole("tooltip")).toContainText(/also in LoRAs/i);
  await page.mouse.move(0, 0);
  await board.scrollIntoViewIfNeeded();
  await board.screenshot({ path: test.info().outputPath("board.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  if (!(await hers.isVisible())) await board.getByRole("button", { name: /Tags by part/ }).click();
  await expect(hers).toBeVisible();
  await board.screenshot({ path: test.info().outputPath("board-phone.png") });
  await page.setViewportSize({ width: 1280, height: 720 });

  // Clean up takes those out of the Prompt, and says where each one still is;
  // one struck from the character is the Prompt's alone.
  await hers.getByRole("button", { name: "Remove white capelet" }).click();
  const clean = page.getByRole("button", { name: "Clean up" });
  await clean.hover();
  await expect(page.getByRole("tooltip").getByRole("listitem")).toHaveText(["(flat color:1.1)also in LoRAs", "(e2e_word:1.1)also in LoRAs"]);
  await page.screenshot({ path: test.info().outputPath("clean.png") });
  await clean.click();
  await expect(page.getByLabel("Prompt", { exact: true })).toHaveValue("1girl, smile, gloves, (white capelet:1.1), short hair, shiny hair");
  await expect(clean).toHaveCount(0);
});
